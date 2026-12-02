package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	kjson "k8s.io/apimachinery/pkg/util/json"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// creatable 은 만들 수 있는 종류다. ReplicaSet 은 Deployment 로 만들고, PVC 는 저장 공간을 쓰므로 뺐다.
// 정책(changes-policy.yaml)과 화면(web/src/lib/changeKinds.ts)의 목록과 같다.
var creatable = map[string]bool{
	"Pod": true, "Deployment": true, "StatefulSet": true, "DaemonSet": true, "Job": true, "CronJob": true,
	"Service": true, "NetworkPolicy": true, "PodDisruptionBudget": true,
}

const maxCreate = 512 << 10

// CreateObject 는 username 의 신원으로 객체를 만든다. 있는 것은 바꾸지 않는다. dryRun 이면 저장하지 않는다.
type CreateObject func(ctx context.Context, username string, r schema.GroupVersionResource, namespace string, obj *unstructured.Unstructured, dryRun bool) error

// ImpersonateCreate 는 요청마다 그 사용자를 대신하는 CreateObject 를 만든다.
func ImpersonateCreate(base *rest.Config) CreateObject {
	return func(ctx context.Context, username string, r schema.GroupVersionResource, namespace string, obj *unstructured.Unstructured, dryRun bool) error {
		cfg, err := configFor(base, username)
		if err != nil {
			return err
		}
		c, err := dynamic.NewForConfig(cfg)
		if err != nil {
			return fmt.Errorf("API 서버 클라이언트: %w", err)
		}
		opts := metav1.CreateOptions{FieldManager: fieldOwner, FieldValidation: metav1.FieldValidationStrict}
		if dryRun {
			opts.DryRun = []string{metav1.DryRunAll}
		}
		_, err = c.Resource(r).Namespace(namespace).Create(ctx, obj, opts)
		return err
	}
}

type createInput struct {
	Object  json.RawMessage `json:"object"`
	Preview bool            `json:"preview"`
}

type createOutput struct {
	Kind      string    `json:"kind"`
	Namespace string    `json:"namespace"`
	Name      string    `json:"name"`
	Impact    *Impact   `json:"impact,omitempty"` // 미리보기에서만
	Applied   bool      `json:"applied"`
	At        time.Time `json:"at"`
}

func (s *Server) createResource(w http.ResponseWriter, r *http.Request) {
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
	obj, preview, msg := decodeCreate(http.MaxBytesReader(w, r.Body, maxCreate))
	if msg != "" {
		fail(w, http.StatusBadRequest, "bad_request", msg)
		return
	}
	kind, namespace, name := obj.GetKind(), obj.GetNamespace(), obj.GetName()
	gvr := readable[kind]
	entry := store.WorkloadChange{Action: "create", Kind: kind, Namespace: namespace, Name: name, Preview: preview}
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

	// 1. KubeScope 권한. 아직 없는 것이라 워크로드로 정한 권한은 맞을 수 없다.
	st, err := s.store.LoadAccess(ctx)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	if !st.Can(who.ID, access.ResourceCreate, access.Scope{Namespace: namespace, Group: gvr.Group, Resource: gvr.Resource, Name: name}) {
		deny("forbidden", http.StatusForbidden, "forbidden", "이 리소스를 만들 KubeScope 권한이 없습니다")
		return
	}

	// 2. 쿠버네티스 RBAC 과 정책
	username, err := kubeid.Username(s.identities, who.ID)
	if err != nil {
		s.internal(w, "신원", err)
		return
	}
	apply := func(ctx context.Context, dryRun bool) error {
		return s.create(ctx, username, gvr, namespace, obj.DeepCopy(), dryRun)
	}
	if err := apply(ctx, true); err != nil {
		status, code, msg := createError(err)
		switch code {
		case "kubernetes_forbidden", "policy_denied":
			deny(code, status, code, msg)
			return
		case "kubernetes_unavailable":
			s.log.Error("만들기 준비 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		}
		fail(w, status, code, msg)
		return
	}
	out := createOutput{Kind: kind, Namespace: namespace, Name: name, At: s.now().UTC()}
	if preview {
		out.Impact = s.impact(ctx, username, kind, namespace, nil, obj.Object, nil, false, s.seer(ctx, who.ID, namespace))
		reply(w, http.StatusOK, out)
		return
	}
	if s.execute(ctx, w, "create", func(ctx context.Context) error { return apply(ctx, false) }, record) {
		out.Applied = true
		reply(w, http.StatusOK, out)
	}
}

// decodeCreate 는 만들 객체를 읽는다. 만들 수 없으면 이유를 준다. 내용은 이유에 넣지 않는다.
func decodeCreate(r io.Reader) (*unstructured.Unstructured, bool, string) {
	const bad = "입력값이 올바르지 않습니다"
	var in createInput
	dec := json.NewDecoder(r)
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil {
		return nil, false, bad
	}
	var content map[string]any
	if err := kjson.Unmarshal(in.Object, &content); err != nil || content == nil {
		return nil, false, bad
	}
	prune(content)
	obj := &unstructured.Unstructured{Object: content}
	kind, _ := content["kind"].(string)
	gvr, known := readable[kind]
	if !known || !creatable[kind] || content["apiVersion"] != gvr.GroupVersion().String() {
		return nil, false, "만들 수 없는 종류이거나 apiVersion이 맞지 않습니다"
	}
	meta, _ := content["metadata"].(map[string]any)
	for k := range content {
		if !slices.Contains([]string{"apiVersion", "kind", "metadata", "spec"}, k) {
			return nil, false, "apiVersion, kind, metadata, spec만 쓸 수 있습니다"
		}
	}
	for k := range meta {
		if !slices.Contains([]string{"name", "namespace", "labels", "annotations"}, k) {
			return nil, false, "metadata에는 name, namespace, labels, annotations만 쓸 수 있습니다"
		}
	}
	if len(validation.IsDNS1123Label(obj.GetNamespace())) > 0 || len(validation.IsDNS1123Subdomain(obj.GetName())) > 0 {
		return nil, false, "metadata에 올바른 name과 namespace를 적으세요"
	}
	if hasMask(content) {
		return nil, false, Masked + "은 실제 값으로 바꿔야 합니다"
	}
	return obj, in.Preview, ""
}

func createError(err error) (status int, code, msg string) {
	status, code, msg = editError(err)
	switch {
	case code == "not_found":
		msg = "네임스페이스를 찾을 수 없습니다"
	case code == "policy_denied" && strings.Contains(err.Error(), "violates PodSecurity"):
		msg = "네임스페이스의 Pod 보안 기준(PodSecurity)에 맞지 않습니다"
	case code == "policy_denied":
		msg = "클러스터의 정책이 막았습니다. 호스트 권한, 호스트 포트, 노드 지정, default가 아닌 ServiceAccount 등은 쓸 수 없습니다"
	}
	return status, code, msg
}
