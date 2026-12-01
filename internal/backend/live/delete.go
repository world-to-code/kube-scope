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
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// keep 은 YAML 로 볼 수는 있지만 지울 수 없는 종류다. PVC 를 지우면 데이터가 사라질 수 있다.
// 정책(changes-policy.yaml)과 화면(web/src/lib/changeKinds.ts)도 같은 종류만 지운다.
var keep = map[string]bool{"PersistentVolumeClaim": true}

// DeleteObject 는 username 의 신원으로 uid 가 같은 객체 하나를 지운다. dryRun 이면 지우지 않는다.
type DeleteObject func(ctx context.Context, username string, r schema.GroupVersionResource, namespace, name, uid string, dryRun bool) error

// ImpersonateDelete 는 요청마다 그 사용자를 대신하는 DeleteObject 를 만든다.
func ImpersonateDelete(base *rest.Config) DeleteObject {
	return func(ctx context.Context, username string, r schema.GroupVersionResource, namespace, name, uid string, dryRun bool) error {
		cfg, err := configFor(base, username)
		if err != nil {
			return err
		}
		c, err := dynamic.NewForConfig(cfg)
		if err != nil {
			return fmt.Errorf("API 서버 클라이언트: %w", err)
		}
		id, background := types.UID(uid), metav1.DeletePropagationBackground
		opts := metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &id}, PropagationPolicy: &background}
		if dryRun {
			opts.DryRun = []string{metav1.DryRunAll}
		}
		return c.Resource(r).Namespace(namespace).Delete(ctx, name, opts)
	}
}

type deleteInput struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	UID       string `json:"uid"`
	Preview   bool   `json:"preview"`
}

type deleteOutput struct {
	Owner string `json:"owner,omitempty"` // 다시 만들 수 있는 컨트롤러 ("ReplicaSet web-1")
	// Volatile 이면 Pod 와 함께 사라지는 볼륨(emptyDir, 임시 PVC)이 있다.
	Volatile bool      `json:"volatile"`
	ArgoCD   bool      `json:"argocd"`
	Applied  bool      `json:"applied"`
	At       time.Time `json:"at"`
}

func (s *Server) deleteResource(w http.ResponseWriter, r *http.Request) {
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
	var in deleteInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	err = dec.Decode(&in)
	gvr, known := readable[in.Kind]
	if err != nil || !known || keep[in.Kind] || len(validation.IsDNS1123Label(in.Namespace)) > 0 ||
		len(validation.IsDNS1123Subdomain(in.Name)) > 0 || len(validation.IsDNS1123Label(strings.ToLower(in.UID))) > 0 {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않거나 지울 수 없는 종류입니다")
		return
	}
	entry := store.WorkloadChange{Action: "delete", Kind: in.Kind, Namespace: in.Namespace, Name: in.Name, UID: in.UID, Preview: in.Preview}
	record := func(ctx context.Context, phase, reason string) error {
		e := entry
		e.Phase, e.Reason = phase, reason
		return s.store.AuditChange(ctx, who, e)
	}
	deny := func(reason string, status int, code, msg string) {
		if err := record(ctx, store.ChangeDenied, reason); err != nil {
			s.internal(w, "감사 기록", err)
			return
		}
		fail(w, status, code, msg)
	}

	// 1. KubeScope 권한
	can, err := s.checker(ctx, who.ID, access.Scope{Namespace: in.Namespace, Group: gvr.Group, Resource: gvr.Resource, Name: in.Name}, in.UID)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	if !can(access.ResourceDelete) {
		if can(access.ResourceView) {
			deny("forbidden", http.StatusForbidden, "forbidden", "이 리소스를 지울 KubeScope 권한이 없습니다. 최고 관리자도 만료를 정한 권한을 받아야 합니다")
		} else {
			deny("not_found", http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		}
		return
	}

	// 2. 쿠버네티스 RBAC 과 정책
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
			s.log.Error("삭제 준비 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		}
		fail(w, status, code, msg)
	}
	obj, err := s.object(ctx, username, gvr, in.Namespace, in.Name)
	if err == nil && string(obj.GetUID()) != in.UID {
		err = apierrors.NewNotFound(gvr.GroupResource(), in.Name)
	}
	if err != nil {
		answer(err)
		return
	}
	if obj.GetDeletionTimestamp() != nil {
		fail(w, http.StatusConflict, "deleting", "이미 지우는 중입니다")
		return
	}
	if in.Kind == "StatefulSet" && deletesClaims(obj, "whenDeleted") { // 정책도 막는다
		deny("deletes_data", http.StatusConflict, "deletes_data", "PVC까지 지우는 StatefulSet(whenDeleted=Delete)입니다. 데이터가 사라질 수 있어 지우지 않습니다")
		return
	}
	remove := func(ctx context.Context, dryRun bool) error {
		return s.remove(ctx, username, gvr, in.Namespace, in.Name, in.UID, dryRun)
	}
	if err := remove(ctx, true); err != nil {
		answer(err)
		return
	}
	out := deleteOutput{At: s.now().UTC(), Volatile: in.Kind == "Pod" && volatile(obj), ArgoCD: describeChange(obj, in.Kind).ArgoCD}
	if o := metav1.GetControllerOf(obj); o != nil {
		out.Owner = o.Kind + " " + o.Name
	}
	if in.Preview {
		reply(w, http.StatusOK, out)
		return
	}
	if s.execute(ctx, w, "delete", func(ctx context.Context) error { return remove(ctx, false) }, record) {
		out.Applied = true
		reply(w, http.StatusOK, out)
	}
}

// volatile 은 Pod 를 지우면 함께 사라지는 볼륨이 있는지다.
func volatile(pod *unstructured.Unstructured) bool {
	for _, v := range objects(child(pod.Object, "spec")["volumes"]) {
		if v["emptyDir"] != nil || v["ephemeral"] != nil {
			return true
		}
	}
	return false
}
