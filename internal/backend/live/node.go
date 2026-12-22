package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

var nodeGVR = schema.GroupVersionResource{Version: "v1", Resource: "nodes"}

// 노드 작업마다 필요한 권한.
var nodeChanges = map[string]access.Permission{"cordon": access.NodeCordon, "uncordon": access.NodeCordon}

type nodeInput struct {
	Action  string `json:"action"`
	Name    string `json:"name"`
	UID     string `json:"uid"`
	Preview bool   `json:"preview"`
}

func (in nodeInput) valid() bool {
	_, ok := nodeChanges[in.Action]
	return ok && len(validation.IsDNS1123Subdomain(in.Name)) == 0 && len(validation.IsDNS1123Label(strings.ToLower(in.UID))) == 0
}

type nodeOutput struct {
	Unschedulable bool      `json:"unschedulable"` // 바꾸기 전에 배치가 멈춰 있었나
	Applied       bool      `json:"applied"`
	At            time.Time `json:"at"`
}

// changeNode 는 노드의 배치를 멈추거나(cordon) 다시 연다(uncordon). spec.unschedulable 만 바꾼다.
// 순서는 워크로드 변경과 같다: KubeScope 권한, 사용자 신원으로 읽고 UID 확인, dry-run, 감사 기록과 실행.
func (s *Server) changeNode(w http.ResponseWriter, r *http.Request) {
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
	var in nodeInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || !in.valid() {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않거나 할 수 없는 작업입니다")
		return
	}
	entry := store.WorkloadChange{Action: in.Action, Kind: "Node", Name: in.Name, UID: in.UID, Preview: in.Preview}
	deny := func(reason string, status int, code, msg string) {
		e := entry
		e.Phase, e.Reason = store.ChangeDenied, reason
		if err := s.store.AuditChange(ctx, who, e); err != nil {
			s.internal(w, "감사 기록", err)
			return
		}
		fail(w, status, code, msg)
	}

	can, err := s.checker(ctx, who.ID, access.Scope{Group: "", Resource: "nodes", Name: in.Name}, in.UID)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	if !can(nodeChanges[in.Action]) {
		if can(access.ResourceView) {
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
			s.log.Error("노드 변경 준비 실패", "action", in.Action, "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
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
	before, _, _ := unstructured.NestedBool(obj.Object, "spec", "unschedulable")
	want := in.Action == "cordon"
	if before == want {
		msg := "이미 배치가 멈춰 있습니다"
		if !want {
			msg = "이미 배치가 열려 있습니다"
		}
		fail(w, http.StatusConflict, "unchanged", msg)
		return
	}
	out := nodeOutput{Unschedulable: before, At: s.now().UTC()}
	patch, err := nodePatch(in.UID, want)
	if err != nil {
		s.internal(w, "변경 만들기", err)
		return
	}
	if err := s.patch(ctx, username, nodeGVR, "", in.Name, "", patch, true); err != nil {
		answer(err)
		return
	}
	if in.Preview {
		reply(w, http.StatusOK, out)
		return
	}
	if s.execute(ctx, w, in.Action, func(ctx context.Context) error {
		return s.patch(ctx, username, nodeGVR, "", in.Name, "", patch, false)
	}, func(ctx context.Context, phase, reason string) error {
		entry.Phase, entry.Reason = phase, reason
		return s.store.AuditChange(ctx, who, entry)
	}) {
		out.Applied = true
		reply(w, http.StatusOK, out)
	}
}

// nodePatch 는 spec.unschedulable 만 담는다. 다시 열 때는 필드를 지운다 (kubectl uncordon 과 같은 결과).
// UID 를 적어 그 사이에 같은 이름으로 다시 등록된 노드는 바꾸지 않는다.
func nodePatch(uid string, unschedulable bool) ([]byte, error) {
	var v any
	if unschedulable {
		v = true
	}
	return json.Marshal(map[string]any{"metadata": map[string]any{"uid": uid}, "spec": map[string]any{"unschedulable": v}})
}
