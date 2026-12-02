package live

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Secret 은 수집하지 않는다. 화면이 열 때 사용자의 신원으로 읽고, 응답에만 싣는다.
// 목록은 표 형식(Table)으로 받아 값이 이 부품에 오지 않는다. 키 이름과 값은 객체를 읽어야 하므로 값 보기 권한이 있을 때만 읽는다.

const maxSecrets = 1000

// SecretRow 는 목록의 한 줄이다.
type SecretRow struct {
	Name    string    `json:"name"`
	Type    string    `json:"type"`
	Keys    int       `json:"keys"`
	Created time.Time `json:"created"`
}

// SecretReader 는 사용자의 신원으로 Secret 을 읽는다.
type SecretReader struct {
	// List 는 네임스페이스의 Secret 목록이다. 더 있으면 more 가 참이다.
	List func(ctx context.Context, username, namespace string) (rows []SecretRow, more bool, err error)
	Get  func(ctx context.Context, username, namespace, name string) (*corev1.Secret, error)
}

// ImpersonateSecrets 는 요청마다 그 사용자를 대신해 읽는다.
func ImpersonateSecrets(base *rest.Config) SecretReader {
	return SecretReader{
		List: func(ctx context.Context, username, namespace string) ([]SecretRow, bool, error) {
			cs, err := clientFor(base, username)
			if err != nil {
				return nil, false, err
			}
			raw, err := cs.CoreV1().RESTClient().Get().Namespace(namespace).Resource("secrets").
				Param("includeObject", "Metadata").Param("limit", fmt.Sprint(maxSecrets)).
				SetHeader("Accept", "application/json;as=Table;v=v1;g=meta.k8s.io").DoRaw(ctx)
			if err != nil {
				return nil, false, err
			}
			return secretTable(raw)
		},
		Get: func(ctx context.Context, username, namespace, name string) (*corev1.Secret, error) {
			cs, err := clientFor(base, username)
			if err != nil {
				return nil, err
			}
			return cs.CoreV1().Secrets(namespace).Get(ctx, name, metav1.GetOptions{})
		},
	}
}

// secretTable 은 표에서 이름, 종류, 키 개수, 만든 시각만 읽는다. 나머지(어노테이션 등)는 해석하지 않고 버린다.
func secretTable(raw []byte) ([]SecretRow, bool, error) {
	var t struct {
		Kind     string
		Metadata struct{ Continue string }
		Columns  []struct{ Name string } `json:"columnDefinitions"`
		Rows     []struct {
			Cells  []json.RawMessage
			Object struct {
				Metadata struct {
					Name              string
					CreationTimestamp time.Time
				}
			}
		}
	}
	if err := json.Unmarshal(raw, &t); err != nil || t.Kind != "Table" {
		return nil, false, errors.New("표 형식이 아니다")
	}
	col := func(name string) int {
		return slices.IndexFunc(t.Columns, func(c struct{ Name string }) bool { return c.Name == name })
	}
	typ, data := col("Type"), col("Data")
	out := make([]SecretRow, 0, len(t.Rows))
	for _, r := range t.Rows {
		row := SecretRow{Name: r.Object.Metadata.Name, Created: r.Object.Metadata.CreationTimestamp.UTC()}
		if typ >= 0 && typ < len(r.Cells) {
			_ = json.Unmarshal(r.Cells[typ], &row.Type)
		}
		if data >= 0 && data < len(r.Cells) {
			_ = json.Unmarshal(r.Cells[data], &row.Keys)
		}
		if row.Name != "" {
			out = append(out, row)
		}
	}
	return out, t.Metadata.Continue != "", nil
}

// WithSecrets 는 Secret 보기를 켠다.
func (s *Server) WithSecrets(r SecretReader) *Server {
	s.secrets = r
	return s
}

type secretInput struct {
	Namespace string `json:"namespace"`
	Name      string `json:"name,omitempty"`
	Key       string `json:"key,omitempty"`
}

// secretRequest 는 로그인, 계정, 입력, 권한 상태를 읽는다. 실패하면 응답을 쓰고 ok 가 거짓이다.
func (s *Server) secretRequest(w http.ResponseWriter, r *http.Request, needName, needKey bool) (ctx context.Context, who store.Actor, in secretInput, st *access.State, username string, ok bool) {
	w.Header().Set("Cache-Control", "no-store")
	ctx = r.Context()
	session, logged := auth.UserFrom(ctx)
	if !logged {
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
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || len(validation.IsDNS1123Label(in.Namespace)) > 0 ||
		needName != (in.Name != "") || in.Name != "" && len(validation.IsDNS1123Subdomain(in.Name)) > 0 ||
		needKey != (in.Key != "") || in.Key != "" && len(validation.IsConfigMapKey(in.Key)) > 0 {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않습니다")
		return
	}
	if st, err = s.store.LoadAccess(ctx); err != nil {
		s.internal(w, "권한 조회", err)
		return
	}
	if username, err = kubeid.Username(s.identities, who.ID); err != nil {
		s.internal(w, "신원", err)
		return
	}
	return ctx, who, in, st, username, true
}

func secretScope(in secretInput, key string) access.Scope {
	return access.Scope{Namespace: in.Namespace, Resource: "secrets", Name: in.Name, Key: key}
}

// audited 는 기록한 뒤에만 응답한다. 기록하지 못하면 내용을 주지 않는다.
func (s *Server) audited(ctx context.Context, w http.ResponseWriter, who store.Actor, action string, in secretInput, reason string, status int, body any) {
	if err := s.store.AuditSecret(ctx, who, action, in.Namespace, in.Name, in.Key, reason); err != nil {
		s.internal(w, "감사 기록", err)
		return
	}
	reply(w, status, body)
}

func failBody(code, msg string) map[string]any {
	return map[string]any{"error": map[string]string{"code": code, "message": msg}}
}

// kubeFailure 는 API 서버의 거부와 오류를 나눈다. 오류 문장은 로그에도 남기지 않는다.
func (s *Server) kubeFailure(ctx context.Context, w http.ResponseWriter, who store.Actor, action string, in secretInput, err error) {
	switch {
	case apierrors.IsForbidden(err):
		s.audited(ctx, w, who, action, in, "kubernetes_forbidden", http.StatusForbidden,
			failBody("kubernetes_forbidden", "쿠버네티스 권한(RBAC)으로는 이 Secret을 읽을 수 없습니다"))
	case apierrors.IsNotFound(err):
		fail(w, http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
	default:
		s.log.Error("Secret 읽기 실패", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
		fail(w, http.StatusBadGateway, "kubernetes_unavailable", "API 서버에서 읽지 못했습니다")
	}
}

func (s *Server) secretList(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), requestTimeout)
	defer cancel()
	r = r.WithContext(ctx)
	ctx, who, in, st, username, ok := s.secretRequest(w, r, false, false)
	if !ok {
		return
	}
	const action = "secret.list"
	if !st.MaySee(who.ID, access.SecretView, in.Namespace, "", "secrets") {
		s.audited(ctx, w, who, action, in, "forbidden", http.StatusForbidden, failBody("forbidden", "이 네임스페이스의 Secret을 볼 권한이 없습니다"))
		return
	}
	rows, more, err := s.secrets.List(ctx, username, in.Namespace)
	if err != nil {
		s.kubeFailure(ctx, w, who, action, in, err)
		return
	}
	// 받은 것 가운데 이름까지 허락된 것만 준다.
	shown := slices.DeleteFunc(rows, func(v SecretRow) bool {
		return !st.Can(who.ID, access.SecretView, access.Scope{Namespace: in.Namespace, Resource: "secrets", Name: v.Name})
	})
	s.audited(ctx, w, who, action, in, "", http.StatusOK, map[string]any{"items": shown, "more": more, "readAt": s.now().UTC()})
}

type secretKey struct {
	Name  string `json:"name"`
	Bytes int    `json:"bytes"`
}

func (s *Server) secretKeys(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), requestTimeout)
	defer cancel()
	r = r.WithContext(ctx)
	ctx, who, in, st, username, ok := s.secretRequest(w, r, true, false)
	if !ok {
		return
	}
	const action = "secret.keys.view"
	if !st.Can(who.ID, access.SecretView, secretScope(in, "")) { // 볼 수 없는 Secret 은 있는지도 알려 주지 않는다
		s.audited(ctx, w, who, action, in, "not_found", http.StatusNotFound, failBody("not_found", "대상을 찾을 수 없습니다"))
		return
	}
	if !st.MaySee(who.ID, access.SecretValues, in.Namespace, "", "secrets") {
		s.audited(ctx, w, who, action, in, "forbidden", http.StatusForbidden, failBody("forbidden", "이 Secret의 키를 볼 권한이 없습니다"))
		return
	}
	sec, err := s.secrets.Get(ctx, username, in.Namespace, in.Name)
	if err != nil {
		s.kubeFailure(ctx, w, who, action, in, err)
		return
	}
	keys := []secretKey{}
	for k, v := range sec.Data {
		if st.Can(who.ID, access.SecretValues, secretScope(in, k)) {
			keys = append(keys, secretKey{Name: k, Bytes: len(v)})
		}
	}
	slices.SortFunc(keys, func(a, b secretKey) int { return strings.Compare(a.Name, b.Name) })
	hidden := len(sec.Data) - len(keys)
	s.audited(ctx, w, who, action, in, "", http.StatusOK, map[string]any{"type": string(sec.Type), "keys": keys, "hidden": hidden, "readAt": s.now().UTC()})
}

func (s *Server) secretValue(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), requestTimeout)
	defer cancel()
	r = r.WithContext(ctx)
	ctx, who, in, st, username, ok := s.secretRequest(w, r, true, true)
	if !ok {
		return
	}
	const action = "secret.value.view"
	if !st.Can(who.ID, access.SecretValues, secretScope(in, in.Key)) {
		if st.Can(who.ID, access.SecretView, secretScope(in, "")) {
			s.audited(ctx, w, who, action, in, "forbidden", http.StatusForbidden, failBody("forbidden", "이 키의 값을 볼 권한이 없습니다"))
		} else {
			s.audited(ctx, w, who, action, in, "not_found", http.StatusNotFound, failBody("not_found", "대상을 찾을 수 없습니다"))
		}
		return
	}
	sec, err := s.secrets.Get(ctx, username, in.Namespace, in.Name)
	if err != nil {
		s.kubeFailure(ctx, w, who, action, in, err)
		return
	}
	raw, found := sec.Data[in.Key]
	if !found {
		fail(w, http.StatusNotFound, "not_found", "대상을 찾을 수 없습니다")
		return
	}
	out := configValue{ResourceVersion: sec.ResourceVersion, ReadAt: s.now().UTC()}
	if utf8.Valid(raw) {
		out.Value = string(raw)
	} else {
		out.Value, out.Binary = base64.StdEncoding.EncodeToString(raw), true
	}
	s.audited(ctx, w, who, action, in, "", http.StatusOK, out)
}
