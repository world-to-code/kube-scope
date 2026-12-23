package live

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/judge"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	nodeShellContainer = "shell"
	nodeShellLabel     = "kubescope.io/node-shell"
	nodeShellExpires   = "kubescope.io/expires"
	nodeShellRootLimit = 30 * time.Minute // 최고 관리자는 요청이 없으니 이만큼만 연다
	nodeShellStart     = 20 * time.Second // Pod 가 뜰 때까지. live 의 응답 제한(30초) 안에 끝낸다
)

// digestImage 는 digest 로 고정한 이미지다. 태그만 적으면 켜지 않는다.
var digestImage = regexp.MustCompile(`^[a-z0-9./_:-]+@sha256:[0-9a-f]{64}$`)

// NodeShellConfig 는 긴급 노드 셸의 설정이다.
type NodeShellConfig struct {
	Image     string // nsenter 가 든 이미지, digest 로 고정
	Namespace string // 전용 네임스페이스. 관리기는 이곳에 누구의 역할도 연결하지 않는다
}

// Valid 는 켤 수 있는 설정인지다.
func (c NodeShellConfig) Valid() bool {
	return digestImage.MatchString(c.Image) && len(validation.IsDNS1123Label(c.Namespace)) == 0
}

// NodeShellKube 는 전용 네임스페이스의 Pod 를 다룬다. 사용자 신원이 아니라 그 네임스페이스의 opener 서비스 계정으로 한다.
type NodeShellKube interface {
	Create(ctx context.Context, pod *corev1.Pod) (*corev1.Pod, error)
	Get(ctx context.Context, name string) (*corev1.Pod, error)
	List(ctx context.Context) ([]corev1.Pod, error)
	Delete(ctx context.Context, name, uid string) error
	Exec(ctx context.Context, name string, t Terminal) error
}

type openerKube struct {
	cfg       *rest.Config
	cs        *kubernetes.Clientset
	namespace string
	selector  string // 목록에서 볼 Pod 의 레이블
}

// OpenerNodeShell 은 namespace 의 서비스 계정 opener 를 대신해 Pod 를 다룬다.
func OpenerNodeShell(base *rest.Config, namespace string) (NodeShellKube, error) {
	cfg, err := configFor(base, "system:serviceaccount:"+namespace+":opener")
	if err != nil {
		return nil, err
	}
	cfg.Timeout = 0 // exec 는 오래 열어 둔다. 요청마다 ctx 로 끝낸다
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return nil, err
	}
	return openerKube{cfg: cfg, cs: cs, namespace: namespace, selector: nodeShellLabel}, nil
}

func (k openerKube) Create(ctx context.Context, pod *corev1.Pod) (*corev1.Pod, error) {
	return k.cs.CoreV1().Pods(k.namespace).Create(ctx, pod, metav1.CreateOptions{})
}

func (k openerKube) Get(ctx context.Context, name string) (*corev1.Pod, error) {
	return k.cs.CoreV1().Pods(k.namespace).Get(ctx, name, metav1.GetOptions{})
}

func (k openerKube) List(ctx context.Context) ([]corev1.Pod, error) {
	out, err := k.cs.CoreV1().Pods(k.namespace).List(ctx, metav1.ListOptions{LabelSelector: k.selector})
	if err != nil {
		return nil, err
	}
	return out.Items, nil
}

func (k openerKube) Delete(ctx context.Context, name, uid string) error {
	zero := int64(0)
	u := types.UID(uid)
	return k.cs.CoreV1().Pods(k.namespace).Delete(ctx, name, metav1.DeleteOptions{GracePeriodSeconds: &zero, Preconditions: &metav1.Preconditions{UID: &u}})
}

func (k openerKube) Exec(ctx context.Context, name string, t Terminal) error {
	req := k.cs.CoreV1().RESTClient().Post().Resource("pods").Namespace(k.namespace).Name(name).SubResource("exec").
		VersionedParams(&corev1.PodExecOptions{Container: nodeShellContainer, Command: nodeShellCommand, Stdin: true, Stdout: true, TTY: true}, scheme.ParameterCodec)
	ex, err := remotecommand.NewSPDYExecutor(k.cfg, http.MethodPost, req.URL())
	if err != nil {
		return err
	}
	return ex.StreamWithContext(ctx, remotecommand.StreamOptions{Stdin: t.In, Stdout: t.Out, Tty: true, TerminalSizeQueue: t.Sizes})
}

// nodeShellCommand 는 노드의 1번 프로세스 이름공간으로 들어가 셸을 연다. 화면에서 정하지 못한다.
var nodeShellCommand = append([]string{"nsenter", "-t", "1", "-m", "-u", "-i", "-n", "-p", "--"}, shell...)

type nodeShell struct {
	cfg  NodeShellConfig
	kube NodeShellKube
}

// WithNodeShell 은 긴급 노드 셸을 켠다. 설정이 맞지 않으면 켜지 않는다.
func (s *Server) WithNodeShell(cfg NodeShellConfig, kube NodeShellKube) *Server {
	if cfg.Valid() && kube != nil {
		s.nodeShell = &nodeShell{cfg: cfg, kube: kube}
	}
	return s
}

// shellPod 은 노드 하나에 고정한 셸 Pod 이다. 만료되면 쿠버네티스가 끝낸다 (activeDeadlineSeconds).
func shellPod(cfg NodeShellConfig, node, user string, expires, now time.Time) *corev1.Pod {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	seconds := int64(expires.Sub(now).Seconds()) + 60
	yes, no, zero := true, false, int64(0)
	return &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name: "node-shell-" + hex.EncodeToString(b), Namespace: cfg.Namespace,
			Labels:      map[string]string{nodeShellLabel: "true", "app.kubernetes.io/name": "kubescope-node-shell", "app.kubernetes.io/part-of": "kubescope"},
			Annotations: map[string]string{nodeShellExpires: expires.UTC().Format(time.RFC3339), "kubescope.io/user": user},
		},
		Spec: corev1.PodSpec{
			NodeName: node, HostPID: true, RestartPolicy: corev1.RestartPolicyNever,
			ActiveDeadlineSeconds: &seconds, TerminationGracePeriodSeconds: &zero,
			AutomountServiceAccountToken: &no, EnableServiceLinks: &no,
			Tolerations: []corev1.Toleration{{Operator: corev1.TolerationOpExists}},
			Containers: []corev1.Container{{
				Name: nodeShellContainer, Image: cfg.Image, ImagePullPolicy: corev1.PullIfNotPresent,
				Command:         []string{"sleep", strconv.FormatInt(seconds, 10)},
				SecurityContext: &corev1.SecurityContext{Privileged: &yes},
				Resources: corev1.ResourceRequirements{Requests: corev1.ResourceList{
					corev1.ResourceCPU: resource.MustParse("10m"), corev1.ResourceMemory: resource.MustParse("16Mi")}},
			}},
		},
	}
}

type nodeShellInput struct {
	Name string `json:"name"`
}

type nodeShellOutput struct {
	Namespace string    `json:"namespace"`
	Pod       string    `json:"pod"`
	UID       string    `json:"uid"`
	Container string    `json:"container"`
	Expires   time.Time `json:"expires"`
}

// openNodeShell 은 노드에 셸 Pod 를 띄운다. 셸은 화면이 그 Pod 의 터미널(WebSocket)로 연다.
// 승인으로 생긴 권한 하나로 한 번만 열고, 그 권한이 끝나는 때 셸도 끝난다.
func (s *Server) openNodeShell(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), nodeShellStart+7*time.Second)
	defer cancel()
	session, ok := auth.UserFrom(ctx)
	if !ok {
		fail(w, http.StatusUnauthorized, "unauthenticated", "로그인이 필요합니다")
		return
	}
	who, err := s.store.ActorFor(ctx, session.Issuer, session.Subject)
	if errors.Is(err, store.ErrNotFound) {
		fail(w, http.StatusForbidden, "not_registered", "KubeScope 사용자로 등록되지 않은 계정입니다")
		return
	}
	if err != nil {
		s.internal(w, "사용자 확인", err)
		return
	}
	var in nodeShellInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || len(validation.IsDNS1123Subdomain(in.Name)) > 0 {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않습니다")
		return
	}
	record := func(phase, reason, pod string) error {
		actx, cancel := context.WithTimeout(context.WithoutCancel(ctx), recheckLimit)
		defer cancel()
		return s.store.AuditNodeShell(actx, who, in.Name, "", pod, phase, reason)
	}
	deny := func(reason string, status int, code, msg string) {
		if err := record(store.ChangeDenied, reason, ""); err != nil {
			s.internal(w, "감사 기록", err)
			return
		}
		fail(w, status, code, msg)
	}
	st, err := s.store.LoadAccess(ctx)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	node := access.Scope{Resource: "nodes", Name: in.Name}
	if !st.Can(who.ID, access.NodeShell, node) {
		if st.Can(who.ID, access.ResourceView, node) {
			deny("forbidden", http.StatusForbidden, "forbidden", "승인된 노드 셸 요청이 없습니다. 권한 요청에서 이 노드의 긴급 노드 셸을 요청하세요")
		} else {
			deny("not_found", http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		}
		return
	}

	// 승인 하나에 한 번. 만료가 가까운 승인부터 쓴다. 최고 관리자는 승인 없이 30분.
	now := s.now()
	var shellID string
	expires := now.Add(nodeShellRootLimit)
	if st.Root(who.ID) {
		shellID, err = s.store.OpenNodeShell(ctx, who.ID, in.Name, "", expires)
	} else {
		grants := slices.DeleteFunc(st.Explain(who.ID, access.NodeShell, node), func(g access.Grant) bool {
			return g.Permission != access.NodeShell || g.Expires.IsZero() || g.User != who.ID
		})
		slices.SortFunc(grants, func(a, b access.Grant) int { return a.Expires.Compare(b.Expires) })
		err = store.ErrUsed
		for _, g := range grants {
			if shellID, err = s.store.OpenNodeShell(ctx, who.ID, in.Name, g.ID, g.Expires); !errors.Is(err, store.ErrUsed) {
				expires = g.Expires
				break
			}
		}
	}
	if errors.Is(err, store.ErrUsed) {
		deny("used", http.StatusConflict, "used", "이 승인으로 이미 노드 셸을 열었습니다. 다시 요청하세요")
		return
	}
	if err != nil {
		s.internal(w, "노드 셸 기록", err)
		return
	}
	closeShell := func() {
		cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), recheckLimit)
		defer cancel()
		if err := s.store.CloseNodeShell(cctx, shellID); err != nil {
			s.log.Error("노드 셸을 닫았다고 적지 못했다", "error", err)
		}
	}
	if err := record(store.ChangeStarted, "", ""); err != nil {
		closeShell()
		s.internal(w, "감사 기록", err)
		return
	}

	pod, err := s.nodeShell.kube.Create(ctx, shellPod(s.nodeShell.cfg, in.Name, who.ID, expires, now))
	if err == nil {
		err = s.waitShellPod(ctx, pod.Name)
	}
	if err != nil {
		if pod != nil {
			s.removeShellPod(pod.Name, string(pod.UID))
		}
		closeShell()
		reason, status, code, msg := "unavailable", http.StatusBadGateway, "kubernetes_unavailable", "노드 셸 Pod 를 띄우지 못했습니다"
		if errors.Is(err, errShellPodStuck) {
			reason, status, code, msg = "not_started", http.StatusConflict, "not_started", "노드 셸 Pod 가 20초 안에 뜨지 않았습니다. 노드가 준비되지 않았거나 이미지를 받지 못했습니다"
		} else if _, c, _ := changeError(err); c == "policy_denied" || c == "kubernetes_forbidden" {
			reason, status, code, msg = c, http.StatusForbidden, c, "노드 셸 Pod 를 "+blockedBy(err)+" 이 막았습니다. 관리자가 노드 셸 배포 파일을 적용했는지 확인하세요"
			s.log.Warn("노드 셸 Pod 를 막음", "error", err)
		} else {
			s.log.Error("노드 셸 Pod 실패", "error", err)
		}
		_ = record(store.ChangeFailed, reason, "")
		fail(w, status, code, msg)
		return
	}
	if err := s.store.SetNodeShellPod(ctx, shellID, pod.Name, string(pod.UID)); err != nil {
		s.removeShellPod(pod.Name, string(pod.UID))
		closeShell()
		s.internal(w, "노드 셸 기록", err)
		return
	}
	reply(w, http.StatusOK, nodeShellOutput{Namespace: s.nodeShell.cfg.Namespace, Pod: pod.Name, UID: string(pod.UID), Container: nodeShellContainer, Expires: expires.UTC()})
}

var errShellPodStuck = errors.New("노드 셸 Pod 가 뜨지 않았다")

// waitShellPod 은 Pod 가 Running 이 될 때까지 기다린다.
func (s *Server) waitShellPod(ctx context.Context, name string) error {
	wctx, cancel := context.WithTimeout(ctx, nodeShellStart)
	defer cancel()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		pod, err := s.nodeShell.kube.Get(wctx, name)
		if err != nil && wctx.Err() == nil {
			return err
		}
		if err == nil {
			switch pod.Status.Phase {
			case corev1.PodRunning:
				return nil
			case corev1.PodFailed, corev1.PodSucceeded:
				return errShellPodStuck
			}
		}
		select {
		case <-wctx.Done():
			return errShellPodStuck
		case <-tick.C:
		}
	}
}

// removeShellPod 은 셸 Pod 를 지운다. 요청이 끝났어도 지운다.
func (s *Server) removeShellPod(name, uid string) {
	ctx, cancel := context.WithTimeout(context.Background(), recheckLimit)
	defer cancel()
	if err := s.nodeShell.kube.Delete(ctx, name, uid); err != nil {
		s.log.Error("노드 셸 Pod 를 지우지 못했다. 만료되면 쿠버네티스가 끝낸다", "pod", name, "error", err)
	}
}

// nodeShellTarget 은 노드 셸 Pod 의 터미널이다. 그 셸을 연 사람만, 만료 전에, 연 Pod 그대로일 때 연다.
// 끝나면 Pod 를 지우고 셸을 닫는다: 다시 열려면 다시 요청한다.
func (s *Server) nodeShellTarget(setup context.Context, r *http.Request, who store.Actor, in execInput, termID string, end func(string)) (termTarget, bool) {
	shell, err := s.store.OpenNodeShellByPod(setup, in.Name)
	node := shell.Node
	record := func(phase, reason string) error {
		actx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), recheckLimit)
		defer cancel()
		err := s.store.AuditNodeShell(actx, who, node, termID, in.Name, phase, reason)
		if err != nil {
			s.log.Error("감사 기록 실패", "error", err)
		}
		return err
	}
	if errors.Is(err, store.ErrNotFound) || err == nil && (shell.User != who.ID || shell.PodUID != in.UID || in.Container != nodeShellContainer) {
		end("not_found") // 남의 셸이나 닫힌 셸은 있는지도 알리지 않는다
		return termTarget{}, false
	}
	if err != nil {
		s.log.Error("노드 셸 조회 실패", "error", err)
		end("unavailable")
		return termTarget{}, false
	}
	scope := access.Scope{Resource: "nodes", Name: node}
	still := func(ctx context.Context) error {
		if err := s.stillAllowed(ctx, who.ID, scope, "", access.NodeShell); err != nil {
			return err
		}
		now, err := s.store.OpenNodeShellByPod(ctx, in.Name)
		if errors.Is(err, store.ErrNotFound) || err == nil && now.ID != shell.ID {
			return errAccessLost
		}
		return err
	}
	if err := still(setup); err != nil {
		reason, denied := s.execReason(err)
		if denied && record(store.ChangeDenied, reason) != nil {
			reason = "unavailable"
		}
		end(reason)
		return termTarget{}, false
	}
	max := shell.Expires.Sub(s.now())
	if max <= 0 {
		end("timeout")
		return termTarget{}, false
	}
	return termTarget{
		recheck: still,
		run:     func(ctx context.Context, t Terminal) error { return s.nodeShell.kube.Exec(ctx, in.Name, t) },
		record:  record,
		command: func(ctx context.Context, l CommandLine) error {
			return s.store.AuditNodeCommand(ctx, who, node, termID, l.Text, l.Approx, l.Cancelled)
		},
		flag: func(ctx context.Context, line string, res judge.Result) error {
			return s.store.AuditTerminalFlag(ctx, who, store.TerminalFlag{Name: node, Container: "node", Session: termID,
				Level: res.Level, Score: res.Score, Command: line, Reasons: judgeReasons(res)})
		},
		max: max,
		done: func() {
			s.removeShellPod(in.Name, in.UID)
			ctx, cancel := context.WithTimeout(context.Background(), recheckLimit)
			defer cancel()
			if err := s.store.CloseNodeShell(ctx, shell.ID); err != nil {
				s.log.Error("노드 셸을 닫았다고 적지 못했다", "error", err)
			}
		},
	}, true
}

// CleanNodeShells 는 만료가 지났거나 닫힌 셸의 Pod 를 지운다. live 가 멈춰도 activeDeadlineSeconds 로 끝나지만, 남은 Pod 를 치운다.
func (s *Server) CleanNodeShells(ctx context.Context, every time.Duration) {
	if s.nodeShell == nil {
		return
	}
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		s.cleanNodeShells(ctx)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (s *Server) cleanNodeShells(ctx context.Context) {
	lctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	pods, err := s.nodeShell.kube.List(lctx)
	if err != nil {
		s.log.Error("노드 셸 Pod 목록 실패", "error", err)
		return
	}
	now := s.now()
	for _, p := range pods {
		expires, err := time.Parse(time.RFC3339, p.Annotations[nodeShellExpires])
		stale := err != nil || !now.Before(expires)
		if !stale && now.Sub(p.CreationTimestamp.Time) > 2*nodeShellStart {
			// 띄우는 중이 아닌데 열린 셸이 없으면 남은 것이다
			open, err := s.store.OpenNodeShellByPod(lctx, p.Name)
			stale = errors.Is(err, store.ErrNotFound) || err == nil && open.PodUID != string(p.UID)
		}
		if stale && p.DeletionTimestamp == nil {
			s.log.Info("남은 노드 셸 Pod 를 지운다", "pod", p.Name)
			s.removeShellPod(p.Name, string(p.UID))
		}
	}
}
