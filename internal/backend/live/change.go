package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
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

const (
	restartedAt = "kubectl.kubernetes.io/restartedAt"
	fieldOwner  = "kubescope"
	// maxReplicas 는 정책(deploy/kubescope-live/changes-policy.yaml)과 같다.
	maxReplicas = 100
)

// 작업마다 필요한 권한. 쓸 수 있는 종류는 access.Catalog 의 Resources 를 따른다.
var changes = map[string]access.Permission{"restart": access.WorkloadRestart, "scale": access.WorkloadScale}

// PatchObject 는 username 의 신원으로 객체를 고친다 (merge patch). dryRun 이면 저장하지 않는다.
type PatchObject func(ctx context.Context, username string, r schema.GroupVersionResource, namespace, name, sub string, patch []byte, dryRun bool) error

// ImpersonatePatch 는 요청마다 그 사용자를 대신하는 PatchObject 를 만든다.
func ImpersonatePatch(base *rest.Config) PatchObject {
	return func(ctx context.Context, username string, r schema.GroupVersionResource, namespace, name, sub string, patch []byte, dryRun bool) error {
		cfg, err := configFor(base, username)
		if err != nil {
			return err
		}
		c, err := dynamic.NewForConfig(cfg)
		if err != nil {
			return fmt.Errorf("API 서버 클라이언트: %w", err)
		}
		// 잘못 쓴 필드를 조용히 버리지 않고 거부하게 한다.
		opts := metav1.PatchOptions{FieldManager: fieldOwner, FieldValidation: metav1.FieldValidationStrict}
		if dryRun {
			opts.DryRun = []string{metav1.DryRunAll}
		}
		var subs []string
		if sub != "" {
			subs = []string{sub}
		}
		_, err = c.Resource(r).Namespace(namespace).Patch(ctx, name, types.MergePatchType, patch, opts, subs...)
		return err
	}
}

type changeInput struct {
	Action    string `json:"action"`
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	UID       string `json:"uid"`
	Replicas  *int64 `json:"replicas"` // scale 만
	From      *int64 `json:"from"`     // scale 을 실행할 때 확인한 크기. 그 뒤에 바뀌었으면 하지 않는다
	Preview   bool   `json:"preview"`
}

func (in changeInput) valid() bool {
	gvr, known := readable[in.Kind]
	p, ok := changes[in.Action]
	if !known || !ok || !access.Fits(p, gvr.Group+"/"+gvr.Resource) ||
		len(validation.IsDNS1123Label(in.Namespace)) > 0 || len(validation.IsDNS1123Subdomain(in.Name)) > 0 ||
		len(validation.IsDNS1123Label(strings.ToLower(in.UID))) > 0 {
		return false
	}
	if in.Action == "restart" {
		return in.Replicas == nil && in.From == nil
	}
	return in.Replicas != nil && *in.Replicas >= 0 && *in.Replicas <= maxReplicas && (in.Preview || in.From != nil)
}

type changeOutput struct {
	Replicas *int64    `json:"replicas,omitempty"` // 바꾸기 전의 크기. DaemonSet 은 없다
	ArgoCD   bool      `json:"argocd"`             // Argo CD 가 관리해서 되돌릴 수 있다
	OnDelete bool      `json:"onDelete"`           // 재시작해도 Pod 를 지울 때까지 바뀌지 않는다
	Applied  bool      `json:"applied"`
	At       time.Time `json:"at"`
}

// errStale 은 확인한 뒤에 대상이 바뀌었다는 뜻이다.
var errStale = errors.New("확인한 뒤에 바뀌었다")

func (s *Server) changeWorkload(w http.ResponseWriter, r *http.Request) {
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
	var in changeInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || !in.valid() {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않거나 할 수 없는 작업입니다")
		return
	}
	gvr := readable[in.Kind]
	entry := store.WorkloadChange{Action: in.Action, Kind: in.Kind, Namespace: in.Namespace, Name: in.Name, UID: in.UID, From: in.From, To: in.Replicas, Preview: in.Preview}
	deny := func(reason string, status int, code, msg string) {
		e := entry
		e.Phase, e.Reason = store.ChangeDenied, reason
		if err := s.store.AuditChange(ctx, who, e); err != nil {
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
	if !can(changes[in.Action]) {
		if can(access.ResourceView) {
			deny("forbidden", http.StatusForbidden, "forbidden", "이 작업을 할 KubeScope 권한이 없습니다")
		} else {
			deny("not_found", http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		}
		return
	}

	// 2. 쿠버네티스 RBAC 과 정책. 사용자의 신원으로 대상을 확인하고, 같은 변경을 dry-run 으로 먼저 보낸다.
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
			// 오류 문장에 객체의 내용이 섞일 수 있어 종류만 남긴다.
			s.log.Error("워크로드 변경 준비 실패", "action", in.Action, "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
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
	out := describeChange(obj, in.Kind)
	if in.Action == "restart" {
		if paused, _, _ := unstructured.NestedBool(obj.Object, "spec", "paused"); paused {
			fail(w, http.StatusConflict, "paused", "롤아웃이 멈춰 있어 재시작할 수 없습니다")
			return
		}
	} else if in.From != nil && *in.From != *out.Replicas {
		answer(errStale)
		return
	} else if *in.Replicas < *out.Replicas && deletesClaims(obj, "whenScaled") {
		// scale 요청에는 이 설정이 없어 정책이 볼 수 없다. resourceVersion 으로 묶으므로 확인한 뒤에 바뀌면 충돌한다.
		deny("deletes_data", http.StatusConflict, "deletes_data", "크기를 줄이면 PVC까지 지우는 StatefulSet(whenScaled=Delete)입니다. 데이터가 사라질 수 있어 줄이지 않습니다")
		return
	}
	entry.From = out.Replicas
	out.At = s.now().UTC()
	sub, patch, err := changePatch(in, obj, out.At)
	if err != nil {
		s.internal(w, "변경 만들기", err)
		return
	}
	if err := s.patch(ctx, username, gvr, in.Namespace, in.Name, sub, patch, true); err != nil {
		answer(err)
		return
	}
	if in.Preview {
		reply(w, http.StatusOK, out)
		return
	}

	if s.execute(ctx, w, in.Action, func(ctx context.Context) error {
		return s.patch(ctx, username, gvr, in.Namespace, in.Name, sub, patch, false)
	}, func(ctx context.Context, phase, reason string) error {
		entry.Phase, entry.Reason = phase, reason
		return s.store.AuditChange(ctx, who, entry)
	}) {
		out.Applied = true
		reply(w, http.StatusOK, out)
	}
}

// execute 는 시도를 남기고, 바꾸고, 결과를 남긴다. 바꾸지 못했으면 답까지 하고 false 를 준다.
func (s *Server) execute(ctx context.Context, w http.ResponseWriter, action string, apply func(context.Context) error, record func(ctx context.Context, phase, reason string) error) bool {
	// 시도를 남기지 못하면 바꾸지 않는다.
	if err := record(ctx, store.ChangeStarted, ""); err != nil {
		s.internal(w, "감사 기록", err)
		return false
	}
	// 시작했으면 브라우저가 끊겨도 멈추지 않고 결과까지 남긴다.
	run, stop := context.WithTimeout(context.WithoutCancel(ctx), kubeTimeout)
	defer stop()
	err := apply(run)
	phase := store.ChangeDone
	status, code, msg := 0, "", ""
	if err != nil {
		phase = store.ChangeFailed
		status, code, msg = changeError(err)
		if code == "kubernetes_unavailable" {
			// 답을 받지 못했거나 서버 오류면 바뀌었을 수도 있다.
			phase = store.ChangeUnknown
			status, code, msg = http.StatusBadGateway, "unknown_result", "바뀌었는지 확인하지 못했습니다. 다시 하기 전에 지금 상태를 보세요"
			s.log.Error("변경 결과를 모른다", "action", action, "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		}
	}
	rec, done := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer done()
	if aerr := record(rec, phase, code); aerr != nil {
		// 시도는 이미 남았다. 바뀐 것을 실패했다고 답하면 한 번 더 하게 된다.
		s.log.Error("변경 결과를 감사 기록에 남기지 못했다", "action", action, "phase", phase, "error", aerr)
	}
	if err != nil {
		fail(w, status, code, msg)
		return false
	}
	return true
}

// deletesClaims 는 이 StatefulSet 이 그때(whenDeleted, whenScaled) PVC 까지 지우는지다.
func deletesClaims(obj *unstructured.Unstructured, when string) bool {
	v, _, _ := unstructured.NestedString(obj.Object, "spec", "persistentVolumeClaimRetentionPolicy", when)
	return v == "Delete"
}

func describeChange(obj *unstructured.Unstructured, kind string) changeOutput {
	out := changeOutput{ArgoCD: obj.GetAnnotations()["argocd.argoproj.io/tracking-id"] != "" || obj.GetLabels()["argocd.argoproj.io/instance"] != ""}
	if kind != "DaemonSet" {
		n, found, _ := unstructured.NestedInt64(obj.Object, "spec", "replicas")
		if !found {
			n = 1 // API 서버의 기본값
		}
		out.Replicas = &n
	}
	strategy, _, _ := unstructured.NestedString(obj.Object, "spec", "updateStrategy", "type")
	out.OnDelete = strategy == "OnDelete"
	return out
}

// changePatch 는 바꿀 곳만 담는다. 확인한 바로 그 객체가 아니면 API 서버가 충돌로 거부한다.
func changePatch(in changeInput, obj *unstructured.Unstructured, at time.Time) (string, []byte, error) {
	if in.Action == "scale" {
		// scale 은 UID 를 비교하지 않으므로, UID 를 확인한 객체의 resourceVersion 으로 묶는다.
		raw, err := json.Marshal(map[string]any{
			"metadata": map[string]any{"resourceVersion": obj.GetResourceVersion()},
			"spec":     map[string]any{"replicas": *in.Replicas},
		})
		return "scale", raw, err
	}
	raw, err := json.Marshal(map[string]any{
		"metadata": map[string]any{"uid": in.UID},
		"spec": map[string]any{"template": map[string]any{"metadata": map[string]any{
			"annotations": map[string]string{restartedAt: at.Format(time.RFC3339)}}}},
	})
	return "", raw, err
}

// otherUID 는 다시 만들어진 객체라서 거부됐는지다. API 서버는 다른 UID 를 충돌이 아니라 바꿀 수 없는 값으로 답한다.
func otherUID(err error) bool {
	var status apierrors.APIStatus
	if !apierrors.IsInvalid(err) || !errors.As(err, &status) || status.Status().Details == nil {
		return false
	}
	return slices.ContainsFunc(status.Status().Details.Causes, func(c metav1.StatusCause) bool { return c.Field == "metadata.uid" })
}

func changeError(err error) (status int, code, msg string) {
	switch {
	case errors.Is(err, errStale), apierrors.IsConflict(err), otherUID(err):
		return http.StatusConflict, "changed", "확인한 뒤에 대상이 바뀌었습니다. 다시 확인하세요"
	case apierrors.IsNotFound(err):
		return http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다"
	case err != nil && strings.Contains(err.Error(), "ValidatingAdmissionPolicy"):
		return http.StatusForbidden, "policy_denied", "클러스터의 정책이 이 변경을 막았습니다"
	case apierrors.IsAlreadyExists(err):
		return http.StatusConflict, "exists", "같은 이름의 리소스가 이미 있습니다"
	case err != nil && (strings.Contains(err.Error(), "violates PodSecurity") || strings.Contains(err.Error(), "admission webhook")):
		return http.StatusForbidden, "policy_denied", "클러스터의 정책이 이 변경을 막았습니다"
	case apierrors.IsForbidden(err) && strings.Contains(err.Error(), "exceeded quota"):
		return http.StatusForbidden, "quota", "네임스페이스의 할당량(ResourceQuota)을 넘습니다"
	case apierrors.IsForbidden(err):
		return http.StatusForbidden, "kubernetes_forbidden", "쿠버네티스 권한(RBAC)으로는 이 작업을 할 수 없습니다"
	case apierrors.IsInvalid(err), apierrors.IsBadRequest(err):
		return http.StatusUnprocessableEntity, "rejected", "API 서버가 이 변경을 받지 않았습니다"
	default:
		return http.StatusBadGateway, "kubernetes_unavailable", "API 서버에 요청하지 못했습니다"
	}
}

var (
	policyName  = regexp.MustCompile(`ValidatingAdmissionPolicy '([^']+)'`)
	webhookName = regexp.MustCompile(`admission webhook "([^"]+)"`)
)

// blockedBy 는 KubeScope 가 띄우는 Pod 를 막은 곳의 이름이다. 정책의 거절 문구는 옮기지 않는다 (안에 값이 들어 있을 수 있다).
func blockedBy(err error) string {
	msg := err.Error()
	if m := policyName.FindStringSubmatch(msg); m != nil {
		return "정책 " + m[1]
	}
	if m := webhookName.FindStringSubmatch(msg); m != nil {
		return "웹훅 " + m[1]
	}
	if strings.Contains(msg, "violates PodSecurity") {
		return "Pod 보안 기준(PodSecurity)"
	}
	if strings.Contains(msg, "cannot impersonate") {
		return "RBAC(대신하기 권한 없음)"
	}
	return "RBAC"
}
