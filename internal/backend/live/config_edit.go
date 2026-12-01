package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	maxConfigValue = 256 << 10
	// JSON 에서는 한 글자가 최대 6바이트(\u0000)가 된다.
	maxConfigBody = 6*maxConfigValue + 4<<10
	// rootCA 는 모든 네임스페이스에 있는, API 서버를 믿는 데 쓰는 인증서다. 정책도 막는다.
	rootCA = "kube-root-ca.crt"
)

var configMaps = schema.GroupVersionResource{Version: "v1", Resource: "configmaps"}

type configEditInput struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Key       string `json:"key"`
	Value     string `json:"value"`
	// ResourceVersion 은 고치기 전에 읽은 값의 것이다. 그 뒤에 바뀌었으면 덮어쓰지 않는다.
	ResourceVersion string `json:"resourceVersion"`
	Preview         bool   `json:"preview"`
}

type configEditOutput struct {
	ArgoCD  bool      `json:"argocd"`
	Applied bool      `json:"applied"`
	At      time.Time `json:"at"`
}

// editConfig 는 이미 있는 글자 키 하나의 값을 바꾼다. 값은 감사 기록과 로그에 남기지 않는다.
func (s *Server) editConfig(w http.ResponseWriter, r *http.Request) {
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
	var in configEditInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxConfigBody))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || len(validation.IsDNS1123Label(in.Namespace)) > 0 || len(validation.IsDNS1123Subdomain(in.Name)) > 0 ||
		len(validation.IsConfigMapKey(in.Key)) > 0 || in.ResourceVersion == "" || len(in.Value) > maxConfigValue || in.Name == rootCA {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않거나, 너무 크거나, 바꿀 수 없는 ConfigMap입니다")
		return
	}
	record := func(ctx context.Context, phase, reason string) error {
		return s.store.AuditConfigEdit(ctx, who, in.Namespace, in.Name, in.Key, in.Preview, phase, reason)
	}
	deny := func(reason string, status int, code, msg string) {
		if err := record(ctx, store.ChangeDenied, reason); err != nil {
			s.internal(w, "감사 기록", err)
			return
		}
		fail(w, status, code, msg)
	}

	// 1. KubeScope 권한. 볼 수 없는 키는 있는지도 알려 주지 않는다.
	st, err := s.store.LoadAccess(ctx)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	target := access.Scope{Namespace: in.Namespace, Resource: "configmaps", Name: in.Name, Key: in.Key}
	if !st.Can(who.ID, access.ConfigEdit, target) {
		if st.Can(who.ID, access.ConfigKeys, target) {
			deny("forbidden", http.StatusForbidden, "forbidden", "이 키를 고칠 KubeScope 권한이 없습니다. 최고 관리자도 만료를 정한 권한을 받아야 합니다")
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
			// 오류 문장에 값이 섞일 수 있어 종류만 남긴다.
			s.log.Error("ConfigMap 수정 준비 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		}
		fail(w, status, code, msg)
	}
	cm, err := s.get(ctx, username, in.Namespace, in.Name)
	if err != nil {
		answer(err)
		return
	}
	old, exists := cm.Data[in.Key]
	switch {
	case !exists && cm.BinaryData[in.Key] != nil:
		fail(w, http.StatusUnprocessableEntity, "binary", "바이너리 값은 여기서 고칠 수 없습니다")
		return
	case !exists:
		fail(w, http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		return
	case cm.ResourceVersion != in.ResourceVersion:
		answer(errStale)
		return
	case cm.Immutable != nil && *cm.Immutable:
		fail(w, http.StatusConflict, "immutable", "바꿀 수 없게 만든(immutable) ConfigMap입니다")
		return
	case old == in.Value:
		fail(w, http.StatusConflict, "unchanged", "지금 값과 같습니다")
		return
	}
	patch, err := json.Marshal(map[string]any{
		"metadata": map[string]any{"uid": string(cm.UID), "resourceVersion": in.ResourceVersion},
		"data":     map[string]string{in.Key: in.Value},
	})
	if err != nil {
		s.internal(w, "변경 만들기", errors.New("값을 JSON 으로 바꾸지 못했다"))
		return
	}
	if err := s.patch(ctx, username, configMaps, in.Namespace, in.Name, "", patch, true); err != nil {
		answer(err)
		return
	}
	out := configEditOutput{At: s.now().UTC(),
		ArgoCD: cm.Annotations["argocd.argoproj.io/tracking-id"] != "" || cm.Labels["argocd.argoproj.io/instance"] != ""}
	if in.Preview {
		reply(w, http.StatusOK, out)
		return
	}
	if s.execute(ctx, w, "configmap", func(ctx context.Context) error {
		return s.patch(ctx, username, configMaps, in.Namespace, in.Name, "", patch, false)
	}, record) {
		out.Applied = true
		reply(w, http.StatusOK, out)
	}
}
