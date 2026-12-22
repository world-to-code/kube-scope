package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	// maxDrainPods 는 한 번에 다루는 Pod 수다. 노드 하나의 기본 상한(110)보다 넉넉하다.
	maxDrainPods = 250
	// drainBudget 안에 끝내지 못한 Pod 는 하지 않고 "남음" 으로 답한다. HTTP 쓰기 제한(30초)보다 짧다.
	drainBudget = 20 * time.Second
)

// EvictPod 는 username 의 신원으로 Pod 하나를 쫓아낸다 (eviction). UID 가 다르면 API 서버가 거부한다.
type EvictPod func(ctx context.Context, username, namespace, name, uid string, dryRun bool) error

// ImpersonateEvict 는 요청마다 그 사용자를 대신하는 EvictPod 를 만든다.
func ImpersonateEvict(base *rest.Config) EvictPod {
	return func(ctx context.Context, username, namespace, name, uid string, dryRun bool) error {
		cs, err := clientFor(base, username)
		if err != nil {
			return err
		}
		id := types.UID(uid)
		opts := &metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &id}}
		if dryRun {
			opts.DryRun = []string{metav1.DryRunAll}
		}
		return cs.PolicyV1().Evictions(namespace).Evict(ctx, &policyv1.Eviction{ObjectMeta: metav1.ObjectMeta{Namespace: namespace, Name: name}, DeleteOptions: opts})
	}
}

// WithEvict 는 노드 비우기를 켠다.
func (s *Server) WithEvict(e EvictPod) *Server {
	s.evict = e
	return s
}

type drainInput struct {
	Name    string `json:"name"`
	UID     string `json:"uid"`
	Preview bool   `json:"preview"`
	// 관리자 없는 Pod 와 로컬 데이터(emptyDir)가 있는 Pod 도 쫓아낸다. 쫓아내면 다시 생기지 않거나 데이터가 사라진다.
	Unmanaged bool `json:"unmanaged"`
	LocalData bool `json:"localData"`
}

// 노드의 Pod 를 나눈 무리.
const (
	drainMove      = "move"      // 쫓아낸다
	drainDaemonSet = "daemonset" // 노드에 남는다
	drainStatic    = "static"    // kubelet 이 띄운 정적 Pod. API 로 옮길 수 없다
	drainFinished  = "finished"  // 끝난 Pod
)

// 한 Pod 의 결과.
const (
	evictOK        = "ok"        // 쫓아냈다 (미리 보기면 쫓아낼 수 있다)
	evictBlocked   = "blocked"   // PodDisruptionBudget 이 지금은 막는다
	evictForbidden = "forbidden" // RBAC 이 막는다
	evictPolicy    = "policy"    // 클러스터의 정책이 막는다 (보호하는 네임스페이스 등)
	evictGone      = "gone"      // 이미 없거나 다시 만들어졌다
	evictError     = "error"     // API 서버에 요청하지 못했다. 쫓아냈을 수도 있다
	evictLeft      = "left"      // 시간이 모자라 하지 않았다
	evictSkipped   = "skipped"   // 고르지 않아 하지 않았다 (관리자 없음, 로컬 데이터)
)

type drainPod struct {
	UID       string `json:"uid"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Owner     string `json:"owner,omitempty"` // "ReplicaSet web-x"
	Group     string `json:"group"`
	Unmanaged bool   `json:"unmanaged,omitempty"`
	LocalData bool   `json:"localData,omitempty"`
	Result    string `json:"result,omitempty"` // 쫓아낼 것만
}

type drainOutput struct {
	Unschedulable bool       `json:"unschedulable"` // 시작할 때 배치가 멈춰 있었나
	Pods          []drainPod `json:"pods"`
	// 볼 권한이 없는 Pod 는 이름을 빼고 결과만 센다. 노드를 비우면 이것도 옮겨진다.
	Hidden  map[string]int `json:"hidden"`
	Omitted int            `json:"omitted"` // 상한을 넘어 다루지 않은 Pod
	Applied bool           `json:"applied"`
	At      time.Time      `json:"at"`
}

// drainNode 는 노드를 비운다: 배치를 멈추고, 노드의 Pod 를 하나씩 쫓아낸다 (eviction, PDB 를 지킨다). 강제로 지우지 않는다.
// 미리 보기는 바꾸지 않고 Pod 마다 eviction 을 dry-run 으로 보내 막히는 것을 보인다.
// 노드의 Pod 는 수집한 기록에서 찾는다. 사용자 신원에는 Pod 목록 권한이 없고 eviction 만 있다.
func (s *Server) drainNode(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), requestTimeout)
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
	var in drainInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || len(validation.IsDNS1123Subdomain(in.Name)) > 0 || len(validation.IsDNS1123Label(strings.ToLower(in.UID))) > 0 {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않습니다")
		return
	}
	entry := store.WorkloadChange{Action: "drain", Kind: "Node", Name: in.Name, UID: in.UID, Preview: in.Preview}
	deny := func(reason string, status int, code, msg string) {
		e := entry
		e.Phase, e.Reason = store.ChangeDenied, reason
		if err := s.store.AuditChange(ctx, who, e); err != nil {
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
	if !st.Can(who.ID, access.NodeDrain, node) {
		if st.Can(who.ID, access.ResourceView, node) {
			deny("forbidden", http.StatusForbidden, "forbidden", "이 작업을 할 KubeScope 권한이 없습니다")
		} else {
			deny("not_found", http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		}
		return
	}
	username, err := kubeid.Username(s.identities, who.ID)
	if err != nil {
		s.internal(w, "신원", err)
		return
	}
	answer := func(err error) {
		status, code, msg := changeError(err)
		switch code {
		case "kubernetes_forbidden", "policy_denied":
			deny(code, status, code, msg)
			return
		case "kubernetes_unavailable":
			s.log.Error("노드 비우기 준비 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		}
		fail(w, status, code, msg)
	}
	obj, err := s.object(ctx, username, nodeGVR, "", in.Name)
	if err == nil && string(obj.GetUID()) != in.UID {
		err = apierrors.NewNotFound(nodeGVR.GroupResource(), in.Name)
	}
	if err != nil {
		answer(err)
		return
	}
	rows, err := s.store.PodsOnNode(ctx, s.cluster, in.Name)
	if err != nil {
		s.internal(w, "노드의 Pod", err)
		return
	}
	out := drainOutput{Pods: []drainPod{}, Hidden: map[string]int{}, At: s.now().UTC()}
	out.Unschedulable, _, _ = unstructured.NestedBool(obj.Object, "spec", "unschedulable")
	if len(rows) > maxDrainPods {
		out.Omitted, rows = len(rows)-maxDrainPods, rows[:maxDrainPods]
	}
	all := make([]drainPod, 0, len(rows))
	visible := make([]bool, 0, len(rows))
	for _, row := range rows {
		p := classify(row)
		if p.Group == drainMove && (p.Unmanaged && !in.Unmanaged || p.LocalData && !in.LocalData) {
			p.Result = evictSkipped
		}
		all = append(all, p)
		see, err := s.canSee(ctx, st, who.ID, p)
		if err != nil {
			s.internal(w, "권한 조회", err)
			return
		}
		visible = append(visible, see)
	}

	cordon, err := nodePatch(in.UID, true)
	if err != nil {
		s.internal(w, "변경 만들기", err)
		return
	}
	if !out.Unschedulable {
		if err := s.patch(ctx, username, nodeGVR, "", in.Name, "", cordon, true); err != nil {
			answer(err)
			return
		}
	}
	evictAll := func(ctx context.Context, dry bool, record func(p drainPod)) {
		deadline := time.Now().Add(drainBudget)
		for i := range all {
			p := &all[i]
			if p.Group != drainMove || p.Result == evictSkipped {
				continue
			}
			if time.Now().After(deadline) || ctx.Err() != nil {
				p.Result = evictLeft
				continue
			}
			p.Result = evictResult(s.evict(ctx, username, p.Namespace, p.Name, p.UID, dry))
			if record != nil {
				record(*p)
			}
		}
	}
	finish := func() {
		for i, p := range all {
			if visible[i] {
				out.Pods = append(out.Pods, p)
			} else if p.Group == drainMove {
				out.Hidden[p.Result]++
			}
		}
	}

	if in.Preview {
		evictAll(ctx, true, nil)
		finish()
		reply(w, http.StatusOK, out)
		return
	}
	// 시도를 먼저 남기고, 배치를 멈춘 뒤 하나씩 쫓아낸다. 브라우저가 끊겨도 끝까지 하고 결과를 남긴다.
	if s.execute(ctx, w, "drain", func(ctx context.Context) error {
		if !out.Unschedulable {
			if err := s.patch(ctx, username, nodeGVR, "", in.Name, "", cordon, false); err != nil {
				return err
			}
		}
		run, stop := context.WithTimeout(context.WithoutCancel(ctx), drainBudget+5*time.Second)
		defer stop()
		evictAll(run, false, func(p drainPod) {
			phase := store.ChangeDone
			switch p.Result {
			case evictError:
				phase = store.ChangeUnknown
			case evictOK:
			default:
				phase = store.ChangeFailed
			}
			rec, done := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer done()
			e := store.WorkloadChange{Action: "evict", Kind: "Pod", Namespace: p.Namespace, Name: p.Name, UID: p.UID, Phase: phase, Reason: p.Result}
			if err := s.store.AuditChange(rec, who, e); err != nil {
				s.log.Error("쫓아낸 Pod 를 감사 기록에 남기지 못했다", "error", err)
			}
		})
		return nil
	}, func(ctx context.Context, phase, reason string) error {
		entry.Phase, entry.Reason = phase, reason
		return s.store.AuditChange(ctx, who, entry)
	}) {
		out.Applied = true
		finish()
		reply(w, http.StatusOK, out)
	}
}

// canSee 는 이 Pod 의 이름을 보여 줘도 되는지다: Pod 이름이나 소유자로 받은 보기 권한.
func (s *Server) canSee(ctx context.Context, st *access.State, user string, p drainPod) (bool, error) {
	target := access.Scope{Namespace: p.Namespace, Resource: "pods", Name: p.Name}
	if st.Can(user, access.ResourceView, target) {
		return true, nil
	}
	owners, err := s.store.OwnerScopes(ctx, s.cluster, p.UID)
	if err != nil {
		return false, err
	}
	for _, o := range owners {
		by := target
		by.Name, by.Owner = "", o
		if st.Can(user, access.ResourceView, by) {
			return true, nil
		}
	}
	return false, nil
}

// classify 는 수집한 Pod 의 기록으로 노드를 비울 때 어떻게 할지 정한다 (kubectl drain 과 같은 기준).
func classify(row store.ResourceRow) drainPod {
	p := drainPod{UID: row.UID, Namespace: row.Namespace, Name: row.Name, Group: drainMove}
	var facts struct {
		Status struct {
			Phase string `json:"phase"`
		} `json:"status"`
		Spec struct {
			Volumes []struct {
				Type string `json:"type"`
			} `json:"volumes"`
		} `json:"spec"`
	}
	json.Unmarshal(row.StatusJSON, &facts) //nolint:errcheck // 읽지 못하면 옮길 Pod 로 본다
	controlled := false
	for _, o := range row.OwnerRefs {
		if p.Owner == "" || o.Controller {
			p.Owner = o.Kind + " " + o.Name
		}
		switch o.Kind {
		case "Node":
			p.Group = drainStatic
		case "DaemonSet":
			if p.Group == drainMove {
				p.Group = drainDaemonSet
			}
		}
		controlled = controlled || o.Controller || o.Kind != ""
	}
	if facts.Status.Phase == "Succeeded" || facts.Status.Phase == "Failed" {
		p.Group = drainFinished
	}
	p.Unmanaged = !controlled
	for _, v := range facts.Spec.Volumes {
		p.LocalData = p.LocalData || v.Type == "emptyDir"
	}
	return p
}

func evictResult(err error) string {
	switch {
	case err == nil:
		return evictOK
	case apierrors.IsTooManyRequests(err):
		return evictBlocked
	case apierrors.IsNotFound(err), apierrors.IsConflict(err):
		return evictGone
	}
	if _, code, _ := changeError(err); code == "policy_denied" {
		return evictPolicy
	} else if code == "kubernetes_forbidden" || code == "quota" {
		return evictForbidden
	}
	return evictError
}
