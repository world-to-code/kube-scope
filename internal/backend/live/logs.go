package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	defaultLogLines = 500
	maxLogLines     = 2000
	maxLogBytes     = 1 << 20
)

// LogOptions 는 읽을 로그다.
type LogOptions struct {
	Container string
	Previous  bool
	Lines     int64
}

// Pods 는 username 의 신원으로 Pod 를 읽는다.
type Pods interface {
	UID(ctx context.Context, username, namespace, name string) (string, error)
	// Logs 는 maxLogBytes 보다 한 바이트까지 더 읽는다: 잘렸는지 알기 위해서다.
	Logs(ctx context.Context, username, namespace, name string, o LogOptions) ([]byte, error)
}

type impersonatedPods struct{ base *rest.Config }

// ImpersonatePods 는 요청마다 그 사용자를 대신하는 Pods 를 만든다.
func ImpersonatePods(base *rest.Config) Pods { return impersonatedPods{base} }

func (p impersonatedPods) UID(ctx context.Context, username, namespace, name string) (string, error) {
	cs, err := clientFor(p.base, username)
	if err != nil {
		return "", err
	}
	pod, err := cs.CoreV1().Pods(namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return "", err
	}
	return string(pod.UID), nil
}

func (p impersonatedPods) Logs(ctx context.Context, username, namespace, name string, o LogOptions) ([]byte, error) {
	cs, err := clientFor(p.base, username)
	if err != nil {
		return nil, err
	}
	limit := int64(maxLogBytes + 1)
	body, err := cs.CoreV1().Pods(namespace).GetLogs(name, &corev1.PodLogOptions{
		Container: o.Container, Previous: o.Previous, Timestamps: true, TailLines: &o.Lines, LimitBytes: &limit}).Stream(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = body.Close() }()
	return io.ReadAll(io.LimitReader(body, limit))
}

// clientFor 는 username 을 대신하는 클라이언트다. 대신하지 않는 클라이언트는 만들지 않는다.
func clientFor(base *rest.Config, username string) (*kubernetes.Clientset, error) {
	if username == "" {
		return nil, errors.New("대신할 사용자가 없다")
	}
	cfg := rest.CopyConfig(base)
	cfg.Timeout = kubeTimeout
	cfg.Impersonate = rest.ImpersonationConfig{UserName: username}
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return nil, fmt.Errorf("API 서버 클라이언트: %w", err)
	}
	return cs, nil
}

type logInput struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	UID       string `json:"uid"`
	Container string `json:"container"`
	Previous  bool   `json:"previous"`
	Lines     int64  `json:"lines"` // 0 이면 defaultLogLines
}

func (in logInput) valid() bool {
	// uid 는 대소문자와 - 만 있는 짧은 문자열이면 된다. 실제 Pod 의 것과 같은지는 API 서버에서 확인한다.
	return len(validation.IsDNS1123Label(in.Namespace)) == 0 && len(validation.IsDNS1123Subdomain(in.Name)) == 0 &&
		len(validation.IsDNS1123Label(in.Container)) == 0 && len(validation.IsDNS1123Label(strings.ToLower(in.UID))) == 0 &&
		in.Lines >= 0 && in.Lines <= maxLogLines
}

type logOutput struct {
	Text      string    `json:"text"` // 줄마다 시각이 앞에 있다
	Truncated bool      `json:"truncated"`
	ReadAt    time.Time `json:"readAt"`
}

func (s *Server) podLogs(w http.ResponseWriter, r *http.Request) {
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
	var in logInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || !in.valid() {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않습니다")
		return
	}
	if in.Lines == 0 {
		in.Lines = defaultLogLines
	}
	record := func(reason string) error {
		return s.store.AuditLogRead(ctx, who, in.Namespace, in.Name, in.UID, in.Container, in.Previous, reason)
	}
	deny := func(reason string, status int, code, msg string) {
		if err := record(reason); err != nil {
			s.internal(w, "감사 기록", err)
			return
		}
		fail(w, status, code, msg)
	}

	// 1. KubeScope 권한. 워크로드로 정한 권한은 이 UID 를 만든 워크로드로 판정한다.
	// 요청한 UID 가 정말 이 이름의 Pod 인지는 아래에서 확인하므로, 다른 Pod 의 UID 를 넣어도 로그는 나오지 않는다.
	st, err := s.store.LoadAccess(ctx)
	if err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	owners, err := s.store.OwnerScopes(ctx, s.cluster, in.UID)
	if err != nil {
		s.internal(w, "워크로드 조회", err)
		return
	}
	can := func(p access.Permission) bool {
		if st.Can(who.ID, p, access.Scope{Namespace: in.Namespace, Resource: "pods", Name: in.Name}) {
			return true
		}
		for _, o := range owners {
			if st.Can(who.ID, p, access.Scope{Namespace: in.Namespace, Resource: "pods", Owner: o}) {
				return true
			}
		}
		return false
	}
	if !can(access.PodLogs) {
		if can(access.ResourceView) {
			deny("forbidden", http.StatusForbidden, "forbidden", "이 Pod의 로그를 볼 권한이 없습니다")
		} else {
			deny("not_found", http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		}
		return
	}

	// 2. 쿠버네티스 RBAC. 로그에는 UID 를 지정할 수 없다. 앞뒤로 같은 UID 면 그 사이에 이름이 다른 Pod 로 넘어가지 않았다.
	username, err := kubeid.Username(s.identities, who.ID)
	if err != nil {
		s.internal(w, "신원", err)
		return
	}
	var text []byte
	uid, err := s.pods.UID(ctx, username, in.Namespace, in.Name)
	if err == nil && uid == in.UID {
		text, err = s.pods.Logs(ctx, username, in.Namespace, in.Name, LogOptions{Container: in.Container, Previous: in.Previous, Lines: in.Lines})
		if err == nil {
			uid, err = s.pods.UID(ctx, username, in.Namespace, in.Name)
		}
	}
	switch {
	case apierrors.IsForbidden(err):
		deny("kubernetes_forbidden", http.StatusForbidden, "kubernetes_forbidden", "쿠버네티스 권한(RBAC)으로는 이 Pod의 로그를 읽을 수 없습니다")
		return
	case apierrors.IsNotFound(err), err == nil && uid != in.UID:
		fail(w, http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		return
	case apierrors.IsBadRequest(err): // 없는 컨테이너, 아직 시작하지 않은 컨테이너, 이전 실행이 없는 컨테이너
		fail(w, http.StatusConflict, "logs_unavailable", "이 컨테이너에는 읽을 로그가 없습니다")
		return
	case err != nil:
		// 오류 문장에 응답 내용이 섞일 수 있어 종류만 남긴다.
		s.log.Error("로그 읽기 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		fail(w, http.StatusBadGateway, "kubernetes_unavailable", "API 서버에서 로그를 읽지 못했습니다")
		return
	}
	out := logOutput{ReadAt: s.now().UTC()}
	if len(text) > maxLogBytes {
		text, out.Truncated = text[:maxLogBytes], true
	}
	out.Text = strings.ToValidUTF8(string(text), "�")

	// 3. 기록하지 못하면 로그도 주지 않는다.
	if err := record(""); err != nil {
		s.internal(w, "감사 기록", err)
		return
	}
	reply(w, http.StatusOK, out)
}
