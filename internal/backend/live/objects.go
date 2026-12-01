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
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// readable 은 YAML 로 볼 수 있는 종류다. 여기 없으면 권한이 있어도 읽지 않는다.
// Secret, ConfigMap(키별 권한이 있다), 설정에 비밀이 섞일 수 있는 오퍼레이터의 종류는 넣지 않는다.
// 종류를 더할 때는 redact 가 가려야 할 값이 있는지 먼저 본다. 화면의 목록(web/src/lib/yamlKinds.ts)과 RBAC 도 함께 고친다.
var readable = map[string]schema.GroupVersionResource{
	"Pod":                   {Version: "v1", Resource: "pods"},
	"Service":               {Version: "v1", Resource: "services"},
	"PersistentVolumeClaim": {Version: "v1", Resource: "persistentvolumeclaims"},
	"Deployment":            {Group: "apps", Version: "v1", Resource: "deployments"},
	"ReplicaSet":            {Group: "apps", Version: "v1", Resource: "replicasets"},
	"StatefulSet":           {Group: "apps", Version: "v1", Resource: "statefulsets"},
	"DaemonSet":             {Group: "apps", Version: "v1", Resource: "daemonsets"},
	"Job":                   {Group: "batch", Version: "v1", Resource: "jobs"},
	"CronJob":               {Group: "batch", Version: "v1", Resource: "cronjobs"},
	"NetworkPolicy":         {Group: "networking.k8s.io", Version: "v1", Resource: "networkpolicies"},
	"PodDisruptionBudget":   {Group: "policy", Version: "v1", Resource: "poddisruptionbudgets"},
}

// GetObject 는 username 의 신원으로 객체 하나를 읽는다.
type GetObject func(ctx context.Context, username string, r schema.GroupVersionResource, namespace, name string) (*unstructured.Unstructured, error)

// ImpersonateObjects 는 요청마다 그 사용자를 대신하는 GetObject 를 만든다.
func ImpersonateObjects(base *rest.Config) GetObject {
	return func(ctx context.Context, username string, r schema.GroupVersionResource, namespace, name string) (*unstructured.Unstructured, error) {
		cfg, err := configFor(base, username)
		if err != nil {
			return nil, err
		}
		c, err := dynamic.NewForConfig(cfg)
		if err != nil {
			return nil, fmt.Errorf("API 서버 클라이언트: %w", err)
		}
		return c.Resource(r).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
	}
}

type objectInput struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	UID       string `json:"uid"`
}

type objectOutput struct {
	Object map[string]any `json:"object"` // 가린 뒤의 객체
	Masked int            `json:"masked"`
	ReadAt time.Time      `json:"readAt"`
}

func (s *Server) objectYAML(w http.ResponseWriter, r *http.Request) {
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
	var in objectInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	err = dec.Decode(&in)
	gvr, known := readable[in.Kind]
	if err != nil || !known || len(validation.IsDNS1123Label(in.Namespace)) > 0 || len(validation.IsDNS1123Subdomain(in.Name)) > 0 ||
		len(validation.IsDNS1123Label(strings.ToLower(in.UID))) > 0 {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않거나 YAML 로 볼 수 없는 종류입니다")
		return
	}
	record := func(reason string) error {
		return s.store.AuditYAMLRead(ctx, who, in.Kind, in.Namespace, in.Name, in.UID, reason)
	}
	deny := func(reason string, status int, code, msg string) {
		if err := record(reason); err != nil {
			s.internal(w, "감사 기록", err)
			return
		}
		fail(w, status, code, msg)
	}

	// 1. KubeScope 권한. 요청한 UID 가 정말 이 이름의 것인지는 읽은 객체로 확인한다.
	can, err := s.checker(ctx, who.ID, access.Scope{Namespace: in.Namespace, Group: gvr.Group, Resource: gvr.Resource, Name: in.Name}, in.UID)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	if !can(access.ResourceYAML) {
		if can(access.ResourceView) {
			deny("forbidden", http.StatusForbidden, "forbidden", "이 리소스의 YAML을 볼 권한이 없습니다")
		} else {
			deny("not_found", http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		}
		return
	}

	// 2. 쿠버네티스 RBAC
	username, err := kubeid.Username(s.identities, who.ID)
	if err != nil {
		s.internal(w, "신원", err)
		return
	}
	obj, err := s.object(ctx, username, gvr, in.Namespace, in.Name)
	switch {
	case apierrors.IsForbidden(err):
		deny("kubernetes_forbidden", http.StatusForbidden, "kubernetes_forbidden", "쿠버네티스 권한(RBAC)으로는 이 리소스를 읽을 수 없습니다")
		return
	case apierrors.IsNotFound(err), err == nil && string(obj.GetUID()) != in.UID:
		fail(w, http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		return
	case err != nil:
		// 오류 문장에 응답 내용이 섞일 수 있어 종류만 남긴다.
		s.log.Error("객체 읽기 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		fail(w, http.StatusBadGateway, "kubernetes_unavailable", "API 서버에서 읽지 못했습니다")
		return
	}
	masked := redact(obj.Object)

	// 3. 기록하지 못하면 주지 않는다.
	if err := record(""); err != nil {
		s.internal(w, "감사 기록", err)
		return
	}
	reply(w, http.StatusOK, objectOutput{Object: obj.Object, Masked: masked, ReadAt: s.now().UTC()})
}

// checker 는 이름으로 준 권한과, uid 를 만든 워크로드로 준 권한을 함께 판정한다.
func (s *Server) checker(ctx context.Context, user string, target access.Scope, uid string) (func(access.Permission) bool, error) {
	st, err := s.store.LoadAccess(ctx)
	if err != nil {
		return nil, err
	}
	owners, err := s.store.OwnerScopes(ctx, s.cluster, uid)
	if err != nil {
		return nil, err
	}
	return func(p access.Permission) bool {
		if st.Can(user, p, target) {
			return true
		}
		for _, o := range owners {
			byOwner := target
			byOwner.Name, byOwner.Owner = "", o
			if st.Can(user, p, byOwner) {
				return true
			}
		}
		return false
	}, nil
}
