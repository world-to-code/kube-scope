package live

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 읽을 수 있는 노드의 서비스. kubelet 의 노드 로그 조회는 journald 의 단위 이름을 받는다.
var nodeServices = map[string]bool{"kubelet": true, "containerd": true, "crio": true}

// NodeLogs 는 username 의 신원으로 노드의 서비스 로그를 읽는다. maxLogBytes 보다 한 바이트까지 더 읽는다.
// /api/v1/nodes/<노드>/proxy/logs/ 만 부른다. nodes/proxy 의 다른 경로(exec 등)는 부르지 않는다.
type NodeLogs func(ctx context.Context, username, node, service string, lines int64) ([]byte, error)

// ImpersonateNodeLogs 는 요청마다 그 사용자를 대신하는 NodeLogs 를 만든다.
func ImpersonateNodeLogs(base *rest.Config) NodeLogs {
	return func(ctx context.Context, username, node, service string, lines int64) ([]byte, error) {
		cs, err := clientFor(base, username)
		if err != nil {
			return nil, err
		}
		// 끝의 / 가 있어야 kubelet 의 로그 조회로 간다. 노드 이름과 서비스는 입력 검사를 거쳤다.
		q := url.Values{"query": {service}, "tailLines": {strconv.FormatInt(lines, 10)}}
		body, err := cs.CoreV1().RESTClient().Get().RequestURI("/api/v1/nodes/" + url.PathEscape(node) + "/proxy/logs/?" + q.Encode()).Stream(ctx)
		if err != nil {
			return nil, err
		}
		defer func() { _ = body.Close() }()
		return io.ReadAll(io.LimitReader(body, maxLogBytes+1))
	}
}

// WithNodeLogs 는 노드 로그를 켠다.
func (s *Server) WithNodeLogs(l NodeLogs) *Server {
	s.nodeLogs = l
	return s
}

type nodeLogInput struct {
	Name    string `json:"name"`
	Service string `json:"service"`
	Lines   int64  `json:"lines"`
}

type nodeLogOutput struct {
	Text      string    `json:"text"`
	Truncated bool      `json:"truncated"`
	ReadAt    time.Time `json:"readAt"`
}

// readNodeLogs 는 노드의 kubelet 이나 컨테이너 런타임 로그를 노드에 들어가지 않고 읽는다.
func (s *Server) readNodeLogs(w http.ResponseWriter, r *http.Request) {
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
	var in nodeLogInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || len(validation.IsDNS1123Subdomain(in.Name)) > 0 || !nodeServices[in.Service] || in.Lines < 0 || in.Lines > maxLogLines {
		fail(w, http.StatusBadRequest, "bad_request", "입력값이 올바르지 않습니다")
		return
	}
	if in.Lines == 0 {
		in.Lines = defaultLogLines
	}
	deny := func(reason string, status int, code, msg string) {
		if err := s.store.AuditNodeLogs(ctx, who, in.Name, in.Service, reason); err != nil {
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
	if !st.Can(who.ID, access.NodeLogs, node) {
		if st.Can(who.ID, access.ResourceView, node) {
			deny("forbidden", http.StatusForbidden, "forbidden", "노드 로그를 볼 KubeScope 권한이 없습니다")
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
	text, err := s.nodeLogs(ctx, username, in.Name, in.Service, in.Lines)
	if err != nil {
		switch {
		case apierrors.IsForbidden(err):
			deny("kubernetes_forbidden", http.StatusForbidden, "kubernetes_forbidden", "쿠버네티스 권한(RBAC)으로는 노드 로그를 볼 수 없습니다")
		case apierrors.IsNotFound(err), apierrors.IsBadRequest(err), apierrors.IsMethodNotSupported(err):
			// kubelet 의 노드 로그 조회가 꺼져 있다 (기능 게이트 NodeLogQuery, enableSystemLogHandler, enableSystemLogQuery).
			fail(w, http.StatusConflict, "log_query_off", "이 노드의 kubelet 이 노드 로그 조회를 켜지 않았습니다. kubelet 설정에 enableSystemLogHandler 와 enableSystemLogQuery 를 켜고, 1.30 전이면 기능 게이트 NodeLogQuery 도 켜야 합니다")
		default:
			s.log.Error("노드 로그를 읽지 못했다", "reason", string(apierrors.ReasonForError(err)), "type", fmt.Sprintf("%T", err))
			fail(w, http.StatusBadGateway, "kubernetes_unavailable", "API 서버에 요청하지 못했습니다")
		}
		return
	}
	out := nodeLogOutput{ReadAt: s.now().UTC()}
	if len(text) > maxLogBytes {
		text, out.Truncated = text[:maxLogBytes], true
	}
	out.Text = strings.ToValidUTF8(string(text), "�")
	// 기록하지 못하면 로그도 주지 않는다.
	if err := s.store.AuditNodeLogs(ctx, who, in.Name, in.Service, ""); err != nil {
		s.internal(w, "감사 기록", err)
		return
	}
	reply(w, http.StatusOK, out)
}
