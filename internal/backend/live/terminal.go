package live

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/remotecommand"
	"sigs.k8s.io/yaml"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/judge"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// kubectl 터미널: 사람마다 하나인 작업 Pod 에서 셸을 연다. Pod 에는 쿠버네티스 토큰이 없고,
// kubectl 은 세션 키로 live 의 프록시(terminal_proxy.go)를 부른다. 프록시가 그 사람의 신원으로 대신 보낸다.

const (
	terminalContainer = "shell"
	terminalLabel     = "kubescope.io/terminal"
	terminalUserLabel = "kubescope.io/user-hash"
	terminalUserNote  = "kubescope.io/user"
	terminalLife      = 8 * time.Hour    // 작업 Pod 의 가장 긴 수명 (activeDeadlineSeconds)
	terminalIdle      = 30 * time.Minute // 세션 없이 이만큼 지나면 지운다
	terminalMinLeft   = 30 * time.Minute // 이보다 적게 남은 Pod 에는 새 세션을 열지 않고 새로 띄운다
	terminalStart     = 25 * time.Second // Pod 가 뜰 때까지 (이미지를 처음 받는 시간 포함)
	terminalHome      = "/home/kube"
)

// TerminalConfig 는 kubectl 터미널의 설정이다.
type TerminalConfig struct {
	Image     string // kubectl 과 셸이 든 이미지, digest 로 고정
	Namespace string // 작업 Pod 를 두는 네임스페이스. 관리기는 이곳에 누구의 역할도 연결하지 않는다
	ProxyURL  string // 작업 Pod 에서 본 live 프록시 주소 (https://live.kubescope.svc:8443)
}

// Valid 는 켤 수 있는 설정인지다.
func (c TerminalConfig) Valid() bool {
	u, err := url.Parse(c.ProxyURL)
	return digestImage.MatchString(c.Image) && len(validation.IsDNS1123Label(c.Namespace)) == 0 &&
		err == nil && u.Scheme == "https" && u.Hostname() != "" && u.Path == ""
}

// TerminalKube 는 작업 Pod 를 다룬다. live 는 그 네임스페이스의 opener 를 대신한다.
type TerminalKube interface {
	Create(ctx context.Context, pod *corev1.Pod) (*corev1.Pod, error)
	List(ctx context.Context) ([]corev1.Pod, error)
	Get(ctx context.Context, name string) (*corev1.Pod, error)
	Delete(ctx context.Context, name, uid string) error
	Run(ctx context.Context, name string, command []string, t Terminal, tty bool) error
}

// OpenerTerminal 은 namespace 의 서비스 계정 opener 를 대신해 작업 Pod 를 다룬다.
func OpenerTerminal(base *rest.Config, namespace string) (TerminalKube, error) {
	k, err := OpenerNodeShell(base, namespace)
	if err != nil {
		return nil, err
	}
	o, _ := k.(openerKube)
	o.selector = terminalLabel
	return o, nil
}

func (k openerKube) Run(ctx context.Context, name string, command []string, t Terminal, tty bool) error {
	req := k.cs.CoreV1().RESTClient().Post().Resource("pods").Namespace(k.namespace).Name(name).SubResource("exec").
		VersionedParams(&corev1.PodExecOptions{Container: terminalContainer, Command: command, Stdin: t.In != nil, Stdout: true, Stderr: !tty, TTY: tty}, scheme.ParameterCodec)
	ex, err := remotecommand.NewSPDYExecutor(k.cfg, http.MethodPost, req.URL())
	if err != nil {
		return err
	}
	opts := remotecommand.StreamOptions{Stdin: t.In, Stdout: t.Out, Tty: tty, TerminalSizeQueue: t.Sizes}
	if !tty {
		opts.Stderr = t.Out
	}
	return ex.StreamWithContext(ctx, opts)
}

type kubectlTerminal struct {
	cfg   TerminalConfig
	kube  TerminalKube
	proxy *TerminalProxy
	mu    sync.Mutex
	open  map[string]int       // Pod 이름 → 열린 세션 수
	used  map[string]time.Time // Pod 이름 → 마지막으로 세션이 끝난 때 (처음 본 때)
}

// WithTerminal 은 kubectl 터미널을 켠다. 설정이 맞지 않거나 Pod 터미널이 꺼져 있으면 켜지 않는다.
func (s *Server) WithTerminal(cfg TerminalConfig, kube TerminalKube, proxy *TerminalProxy) *Server {
	if cfg.Valid() && kube != nil && proxy != nil {
		s.kubectl = &kubectlTerminal{cfg: cfg, kube: kube, proxy: proxy, open: map[string]int{}, used: map[string]time.Time{}}
	}
	return s
}

func userHash(id string) string {
	h := sha256.Sum256([]byte(id))
	return hex.EncodeToString(h[:8])
}

// terminalPod 은 사람 하나의 작업 Pod 다. 토큰 없이, 루트 파일시스템을 읽기 전용으로, 홈은 메모리에 둔다.
func terminalPod(cfg TerminalConfig, user string, now time.Time) *corev1.Pod {
	b := make([]byte, 3)
	_, _ = rand.Read(b)
	seconds := int64(terminalLife.Seconds())
	yes, no, zero, uid := true, false, int64(0), int64(1000)
	home, tmp := resource.MustParse("128Mi"), resource.MustParse("64Mi")
	return &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name: "kubectl-" + userHash(user) + "-" + hex.EncodeToString(b), Namespace: cfg.Namespace,
			Labels: map[string]string{terminalLabel: "true", terminalUserLabel: userHash(user),
				"app.kubernetes.io/name": "kubescope-terminal", "app.kubernetes.io/part-of": "kubescope"},
			Annotations: map[string]string{terminalUserNote: user, nodeShellExpires: now.Add(terminalLife).UTC().Format(time.RFC3339)},
		},
		Spec: corev1.PodSpec{
			RestartPolicy: corev1.RestartPolicyNever, ActiveDeadlineSeconds: &seconds, TerminationGracePeriodSeconds: &zero,
			AutomountServiceAccountToken: &no, EnableServiceLinks: &no,
			SecurityContext: &corev1.PodSecurityContext{RunAsNonRoot: &yes, RunAsUser: &uid, RunAsGroup: &uid, FSGroup: &uid,
				SeccompProfile: &corev1.SeccompProfile{Type: corev1.SeccompProfileTypeRuntimeDefault}},
			Containers: []corev1.Container{{
				Name: terminalContainer, Image: cfg.Image, ImagePullPolicy: corev1.PullIfNotPresent,
				Command:    []string{"sleep", strconv.FormatInt(seconds, 10)},
				WorkingDir: terminalHome,
				Env:        []corev1.EnvVar{{Name: "HOME", Value: terminalHome}, {Name: "TERM", Value: "xterm-256color"}},
				SecurityContext: &corev1.SecurityContext{AllowPrivilegeEscalation: &no, ReadOnlyRootFilesystem: &yes, RunAsNonRoot: &yes,
					Capabilities: &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}}},
				Resources: corev1.ResourceRequirements{
					Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("20m"), corev1.ResourceMemory: resource.MustParse("64Mi")},
					Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("512Mi")},
				},
				VolumeMounts: []corev1.VolumeMount{{Name: "home", MountPath: terminalHome}, {Name: "tmp", MountPath: "/tmp"}},
			}},
			Volumes: []corev1.Volume{
				{Name: "home", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{Medium: corev1.StorageMediumMemory, SizeLimit: &home}}},
				{Name: "tmp", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{Medium: corev1.StorageMediumMemory, SizeLimit: &tmp}}},
			},
		},
	}
}

func podExpires(p *corev1.Pod) time.Time {
	t, err := time.Parse(time.RFC3339, p.Annotations[nodeShellExpires])
	if err != nil {
		return time.Time{}
	}
	return t
}

// usable 은 새 세션을 열 수 있는 작업 Pod 인지다.
func usable(p *corev1.Pod, user string, now time.Time) bool {
	return p.Annotations[terminalUserNote] == user && p.DeletionTimestamp == nil && p.Status.Phase == corev1.PodRunning &&
		podExpires(p).Sub(now) > terminalMinLeft
}

type terminalOutput struct {
	Namespace string    `json:"namespace"`
	Pod       string    `json:"pod"`
	UID       string    `json:"uid"`
	Container string    `json:"container"`
	Expires   time.Time `json:"expires"`
}

// canTerminal 은 kubectl 터미널을 한 네임스페이스에서라도 쓸 수 있는지다.
func canTerminal(st *access.State, user string) bool {
	return st.MaySee(user, access.TerminalKubectl, "", "", "namespaces")
}

// openTerminal 은 그 사람의 작업 Pod 를 찾거나 띄운다. 셸은 화면이 그 Pod 의 터미널(WebSocket)로 연다.
func (s *Server) openTerminal(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), terminalStart+5*time.Second)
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
	st, err := s.store.LoadAccess(ctx)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	if !canTerminal(st, who.ID) {
		if err := s.store.AuditTerminalSession(ctx, who, "", "", store.ChangeDenied, "forbidden"); err != nil {
			s.internal(w, "감사 기록", err)
			return
		}
		fail(w, http.StatusForbidden, "forbidden", "kubectl 터미널 권한이 없습니다. 관리자에게 terminal.kubectl 을 네임스페이스로 받으세요")
		return
	}
	pod, err := s.terminalPodFor(ctx, who.ID)
	if err != nil {
		reason, status, code, msg := "unavailable", http.StatusBadGateway, "kubernetes_unavailable", "작업 Pod 를 띄우지 못했습니다"
		if errors.Is(err, errShellPodStuck) {
			status, code, msg = http.StatusConflict, "not_started", "작업 Pod 가 제때 뜨지 않았습니다. 이미지를 받는 중이면 잠시 뒤 다시 여세요"
		} else if _, c, _ := changeError(err); c == "policy_denied" || c == "kubernetes_forbidden" {
			reason, status, code, msg = c, http.StatusForbidden, c, "작업 Pod 를 "+blockedBy(err)+" 이 막았습니다. 관리자가 터미널 배포 파일을 적용했는지 확인하세요"
			s.log.Warn("작업 Pod 를 막음", "error", err)
		} else {
			s.log.Error("작업 Pod 실패", "error", err)
		}
		_ = s.store.AuditTerminalSession(context.WithoutCancel(ctx), who, "", "", store.ChangeFailed, reason)
		fail(w, status, code, msg)
		return
	}
	reply(w, http.StatusOK, terminalOutput{Namespace: s.kubectl.cfg.Namespace, Pod: pod.Name, UID: string(pod.UID), Container: terminalContainer, Expires: podExpires(pod).UTC()})
}

// terminalPodFor 는 쓸 수 있는 작업 Pod 를 준다. 없으면 띄우고, 쓸 수 없는 그 사람의 Pod 는 지운다.
func (s *Server) terminalPodFor(ctx context.Context, user string) (*corev1.Pod, error) {
	k := s.kubectl
	pods, err := k.kube.List(ctx)
	if err != nil {
		return nil, err
	}
	now := s.now()
	var found *corev1.Pod
	for i := range pods {
		p := &pods[i]
		if p.Labels[terminalUserLabel] != userHash(user) {
			continue
		}
		if found == nil && usable(p, user, now) {
			found = p
			continue
		}
		if k.sessions(p.Name) == 0 && p.DeletionTimestamp == nil {
			s.removeTerminalPod(p.Name, string(p.UID))
		}
	}
	if found != nil {
		return found, nil
	}
	pod, err := k.kube.Create(ctx, terminalPod(k.cfg, user, now))
	if err != nil {
		return nil, err
	}
	if err := waitRunning(ctx, terminalStart, func(c context.Context) (*corev1.Pod, error) { return k.kube.Get(c, pod.Name) }); err != nil {
		s.removeTerminalPod(pod.Name, string(pod.UID))
		return nil, err
	}
	k.touch(pod.Name)
	return pod, nil
}

// waitRunning 은 Pod 가 Running 이 될 때까지 기다린다.
func waitRunning(ctx context.Context, limit time.Duration, get func(context.Context) (*corev1.Pod, error)) error {
	wctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		p, err := get(wctx)
		if err == nil && p.Status.Phase == corev1.PodRunning {
			return nil
		}
		if err == nil && (p.Status.Phase == corev1.PodFailed || p.Status.Phase == corev1.PodSucceeded) {
			return errShellPodStuck
		}
		select {
		case <-wctx.Done():
			if err != nil && ctx.Err() == nil && !errors.Is(err, context.DeadlineExceeded) {
				return err
			}
			return errShellPodStuck
		case <-tick.C:
		}
	}
}

func (s *Server) removeTerminalPod(name, uid string) {
	ctx, cancel := context.WithTimeout(context.Background(), recheckLimit)
	defer cancel()
	if err := s.kubectl.kube.Delete(ctx, name, uid); err != nil && !isStatus(err) {
		s.log.Error("작업 Pod 를 지우지 못했다", "pod", name, "error", err)
	}
	s.kubectl.forget(name)
}

func (k *kubectlTerminal) sessions(pod string) int {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.open[pod]
}

func (k *kubectlTerminal) touch(pod string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.used[pod] = time.Now()
}

func (k *kubectlTerminal) forget(pod string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	delete(k.used, pod)
}

func (k *kubectlTerminal) begin(pod string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.open[pod]++
	k.used[pod] = time.Now()
}

func (k *kubectlTerminal) end(pod string) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.open[pod]--; k.open[pod] <= 0 {
		delete(k.open, pod)
	}
	k.used[pod] = time.Now()
}

// idle 은 세션이 없는 채로 오래된 Pod 인지다. 처음 보는 Pod(live 가 다시 시작했다)는 지금부터 센다.
func (k *kubectlTerminal) idle(pod string, now time.Time) bool {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.open[pod] > 0 {
		return false
	}
	last, ok := k.used[pod]
	if !ok {
		k.used[pod] = now
		return false
	}
	return now.Sub(last) >= terminalIdle
}

// CleanTerminals 는 세션 없이 30분 지난 작업 Pod 와 수명이 다한 Pod 를 지운다.
func (s *Server) CleanTerminals(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			s.cleanTerminals(ctx)
		}
	}
}

func (s *Server) cleanTerminals(ctx context.Context) {
	lctx, cancel := context.WithTimeout(ctx, recheckLimit)
	defer cancel()
	pods, err := s.kubectl.kube.List(lctx)
	if err != nil {
		s.log.Error("작업 Pod 목록 실패", "error", err)
		return
	}
	now := s.now()
	for _, p := range pods {
		done := p.Status.Phase == corev1.PodFailed || p.Status.Phase == corev1.PodSucceeded || !podExpires(&p).After(now)
		if p.DeletionTimestamp == nil && (done && s.kubectl.sessions(p.Name) == 0 || s.kubectl.idle(p.Name, now)) {
			s.removeTerminalPod(p.Name, string(p.UID))
		}
	}
}

// terminalShell 은 그 세션의 kubeconfig 로 셸을 연다. 셸은 화면에서 정하지 못한다.
func terminalShell(termID string) []string {
	return []string{"sh", "-c", `export KUBECONFIG="$HOME/.kube/$1"; if command -v bash >/dev/null 2>&1; then exec bash --rcfile "$HOME/.kubescope.bashrc" -i; fi; exec sh -i`, "kubescope", termID}
}

// terminalWrite 는 표준 입력으로 받은 kubeconfig 를 그 세션의 파일로 쓰고, 셸 설정을 둔다.
func terminalWrite(termID string) []string {
	return []string{"sh", "-c", `umask 077 && mkdir -p "$HOME/.kube" && cat > "$HOME/.kube/$1" && cat > "$HOME/.kubescope.bashrc" <<'EOF'
[ -f /etc/bash/bashrc ] && . /etc/bash/bashrc
PS1='\[\e[36m\]kubectl\[\e[0m\]:\w\$ '
alias k=kubectl
if command -v kubectl >/dev/null 2>&1; then source <(kubectl completion bash 2>/dev/null); complete -o default -F __start_kubectl k; fi
echo "KubeScope kubectl 터미널. 당신의 쿠버네티스 신원으로 실행하고, 친 줄과 바꾸는 요청은 감사 기록에 남습니다."
EOF`, "kubescope", termID}
}

func terminalRemove(termID string) []string {
	return []string{"sh", "-c", `rm -f "$HOME/.kube/$1"`, "kubescope", termID}
}

// kubeconfig 는 세션 키와 프록시 주소만 든 설정이다.
func kubeconfig(proxyURL string, ca []byte, key, namespace string) ([]byte, error) {
	return yaml.Marshal(map[string]any{
		"apiVersion": "v1", "kind": "Config", "current-context": "kubescope",
		"clusters": []any{map[string]any{"name": "kubescope", "cluster": map[string]any{"server": proxyURL, "certificate-authority-data": base64.StdEncoding.EncodeToString(ca)}}},
		"users":    []any{map[string]any{"name": "kubescope", "user": map[string]any{"token": key}}},
		"contexts": []any{map[string]any{"name": "kubescope", "context": map[string]any{"cluster": "kubescope", "user": "kubescope", "namespace": namespace}}},
	})
}

// kubectlTarget 은 작업 Pod 의 셸이다. 그 Pod 를 띄운 사람만, 이 세션의 키로 연다.
func (s *Server) kubectlTarget(setup context.Context, r *http.Request, who store.Actor, in execInput, termID string, end func(string)) (termTarget, bool) {
	k := s.kubectl
	record := func(phase, reason string) error {
		actx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), recheckLimit)
		defer cancel()
		err := s.store.AuditTerminalSession(actx, who, termID, in.Name, phase, reason)
		if err != nil {
			s.log.Error("감사 기록 실패", "error", err)
		}
		return err
	}
	pod, err := k.kube.Get(setup, in.Name)
	if err == nil && (pod.Annotations[terminalUserNote] != who.ID || string(pod.UID) != in.UID || in.Container != terminalContainer) {
		end("not_found") // 남의 Pod 는 있는지도 알리지 않는다
		return termTarget{}, false
	}
	if err != nil {
		reason, _ := s.execReason(err)
		end(reason)
		return termTarget{}, false
	}
	still := func(ctx context.Context) error {
		session, err := auth.Recheck(ctx)
		if errors.Is(err, store.ErrNotFound) {
			return errAccessLost
		}
		if err != nil {
			return err
		}
		now, err := s.store.ActorFor(ctx, session.Issuer, session.Subject)
		if errors.Is(err, store.ErrNotFound) || err == nil && now.ID != who.ID {
			return errAccessLost
		}
		if err != nil {
			return err
		}
		st, err := s.store.LoadAccess(ctx)
		if err != nil {
			return err
		}
		if !canTerminal(st, who.ID) {
			return errAccessLost
		}
		return nil
	}
	if err := still(setup); err != nil {
		reason, denied := s.execReason(err)
		if denied && record(store.ChangeDenied, reason) != nil {
			reason = "unavailable"
		}
		end(reason)
		return termTarget{}, false
	}
	username, err := kubeid.Username(s.identities, who.ID)
	if err != nil {
		s.log.Error("쿠버네티스 신원", "error", err)
		end("unavailable")
		return termTarget{}, false
	}
	max := time.Until(podExpires(pod))
	if max <= 0 {
		end("timeout")
		return termTarget{}, false
	}
	namespace := in.Context
	if namespace == "" {
		namespace = "default"
	}
	var key string
	k.begin(pod.Name)
	return termTarget{
		recheck: still,
		run: func(ctx context.Context, t Terminal) error {
			var err error
			if key, err = k.proxy.add(who, username, termID); err != nil {
				return err
			}
			cfg, err := kubeconfig(k.cfg.ProxyURL, k.proxy.CA(), key, namespace)
			if err != nil {
				return err
			}
			var out bytes.Buffer
			wctx, cancel := context.WithTimeout(ctx, recheckLimit)
			err = k.kube.Run(wctx, pod.Name, terminalWrite(termID), Terminal{In: bytes.NewReader(cfg), Out: &out}, false)
			cancel()
			if err != nil {
				s.log.Error("kubeconfig 를 쓰지 못했다", "pod", pod.Name, "error", err, "output", truncate(out.String(), 300))
				return errNoShell
			}
			return k.kube.Run(ctx, pod.Name, terminalShell(termID), t, true)
		},
		record: record,
		command: func(ctx context.Context, l CommandLine) error {
			return s.store.AuditTerminalCommand(ctx, who, termID, l.Text, l.Approx, l.Cancelled)
		},
		flag: func(ctx context.Context, line string, res judge.Result) error {
			return s.store.AuditTerminalFlag(ctx, who, store.TerminalFlag{Name: "kubectl", Container: "terminal", Session: termID,
				Level: res.Level, Score: res.Score, Command: line, Reasons: judgeReasons(res)})
		},
		max: max,
		done: func() {
			k.proxy.revoke(key)
			k.end(pod.Name)
			ctx, cancel := context.WithTimeout(context.Background(), recheckLimit)
			defer cancel()
			var out bytes.Buffer
			if err := k.kube.Run(ctx, pod.Name, terminalRemove(termID), Terminal{Out: &out}, false); err != nil && !isStatus(err) {
				s.log.Warn("세션 kubeconfig 를 지우지 못했다 (키는 이미 버렸다)", "pod", pod.Name, "error", err)
			}
		},
	}, true
}

func truncate(v string, n int) string {
	if r := []rune(v); len(r) > n {
		return string(r[:n])
	}
	return v
}
