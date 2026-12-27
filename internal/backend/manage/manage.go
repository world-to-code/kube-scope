// Package manage 는 사용자·그룹·권한을 관리하는 API 다. 판정은 모두 access 패키지가 한다.
package manage

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Store 는 관리 API 가 쓰는 저장소다.
type Store interface {
	TerminalSessions(ctx context.Context, user string, limit int) ([]store.TerminalSession, error)
	TerminalSessionLines(ctx context.Context, user, session string) ([]store.SessionLine, error)
	ActorFor(ctx context.Context, issuer, subject string) (store.Actor, error)
	Clusters(ctx context.Context) ([]store.Cluster, error)
	CreateCluster(ctx context.Context, who store.Actor, id, local string) (string, error)
	DeleteCluster(ctx context.Context, who store.Actor, id string) error
	LoadAccess(ctx context.Context) (*access.State, error)
	Audit(ctx context.Context, f store.AuditFilter) ([]store.AuditEntry, error)
	AuditSummaryFrom(ctx context.Context, from time.Time, scope store.AuditScope) (store.AuditSummary, error)
	QuestionAudits(ctx context.Context, f store.QuestionFilter) ([]store.QuestionAudit, error)
	CreateUnit(ctx context.Context, who store.Actor, parent, name string) (string, error)
	RenameUnit(ctx context.Context, who store.Actor, id, name string) error
	DeleteUnit(ctx context.Context, who store.Actor, id string) error
	CreateUser(ctx context.Context, who store.Actor, unit, name string) (string, error)
	RenameUser(ctx context.Context, who store.Actor, id, name string) error
	SetUserDisabled(ctx context.Context, who store.Actor, id string, disabled bool) error
	DeleteUser(ctx context.Context, who store.Actor, id string) error
	InviteUser(ctx context.Context, who store.Actor, id string, local bool) (string, time.Time, error)
	UnlinkUser(ctx context.Context, who store.Actor, id string) error
	AcceptInvite(ctx context.Context, issuer, subject, username, token string) error
	Linked(ctx context.Context, local bool) (map[string]bool, error)
	Activity(ctx context.Context, local bool) (map[string]store.Activity, error)
	RevokeSessions(ctx context.Context, who store.Actor, id string) error
	CreateToken(ctx context.Context, who store.Actor, user, name string, ttl time.Duration) (string, store.APIToken, error)
	Tokens(ctx context.Context, who store.Actor, user string) ([]store.APIToken, error)
	RevokeToken(ctx context.Context, who store.Actor, id string) error
	CreateRequest(ctx context.Context, who store.Actor, in store.RequestInput) (string, error)
	Requests(ctx context.Context, who store.Actor) ([]store.Request, error)
	DecideRequest(ctx context.Context, who store.Actor, id string, approve bool, note string) error
	CancelRequest(ctx context.Context, who store.Actor, id string) error
	CreateGroup(ctx context.Context, who store.Actor, unit, name string) (string, error)
	RenameGroup(ctx context.Context, who store.Actor, id, name string) error
	DeleteGroup(ctx context.Context, who store.Actor, id string) error
	AddMember(ctx context.Context, who store.Actor, group, user string) error
	RemoveMember(ctx context.Context, who store.Actor, group, user string) error
	MoveMember(ctx context.Context, who store.Actor, from, to, user string) error
	CreateGrants(ctx context.Context, who store.Actor, grants []access.Grant) ([]string, error)
	RevokeGrant(ctx context.Context, who store.Actor, id string) error
	CreateRole(ctx context.Context, who store.Actor, r access.RoleDef) (string, error)
	UpdateRole(ctx context.Context, who store.Actor, r access.RoleDef) error
	DeleteRole(ctx context.Context, who store.Actor, id string) error
	AssignRole(ctx context.Context, who store.Actor, a access.Assignment) (string, error)
	Unassign(ctx context.Context, who store.Actor, id string) error
	BindingStates(ctx context.Context, since time.Time) (map[access.Binding]string, error)
	BinderStatus(ctx context.Context) (store.BinderStatus, error)
}

// Server 는 /api/v1/access 핸들러다.
type Server struct {
	store Store
	local bool
	log   *slog.Logger

	// Live 는 실시간 조회(cmd/live)를 함께 배포했는지다. 화면의 값 보기 단추에만 쓰고, 권한과는 관계없다.
	Live bool
	// GitHub 는 GitHub App 연결이다 (github.go). 없으면 화면이 꺼져 있다고 보여 준다.
	GitHub *GitHubLink
	// installs 는 GitHub 에서 읽어 둔 설치 목록이다 (github.go)
	installs installCache
	// Pulls 는 수정안의 PR 을 연결한 GitHub App 으로 읽는다 (상태, 리뷰, 검사). nil 이면 PR 링크만 보인다.
	Pulls PullSource
	// Reviews 는 수정안 PR 의 바뀐 파일·스레드·차례를 읽는다. nil 이면 읽지 않는다.
	Reviews ReviewSource
	// ReviewWrite 는 사람의 GitHub 계정으로 수정안 PR 에 쓴다 (줄 댓글, 답글, 리뷰, 해결). 없으면 쓰기 경로가 409.
	ReviewWrite ReviewWriter
	// Cluster 는 자기 클러스터의 이름이다 (CLUSTER_ID).
	Cluster string
	// SIEM 은 보안 관제의 저장소다. 없으면 /api/v1/siem 을 달지 않는다.
	SIEM SIEM
	// SIEMNotify 는 채널로 알릴 가장 낮은 경보 심각도의 기본값이다 (SIEM_NOTIFY_SEVERITY). 화면에서 바꾸면 그 값을 쓴다.
	SIEMNotify string
	// Cost 는 비용 단가의 저장소다. 없으면 /api/v1/cost/price 를 달지 않는다.
	Cost Cost
	// PublicURL 은 브라우저가 여는 이 KubeScope 의 주소다 (PUBLIC_URL). 대화 도구 계정 연결 링크에 쓴다.
	PublicURL string
	// Scopes 는 사용자가 볼 수 있는 범위다. 챗봇이 묻는 사람 대신 읽을 범위와 질문방의 대상 확인에 쓴다.
	// 없으면 챗봇은 질문에 아무것도 조회하지 않는다.
	Scopes interface {
		ScopeFor(ctx context.Context, user, namespace string) (*store.Scope, error)
	}
}

// New 는 Server 를 만든다. local 은 자체 로그인을 쓰는지다.
func New(s Store, local bool, log *slog.Logger) *Server {
	return &Server{store: s, local: local, log: log}
}

type handler func(r *http.Request, who store.Actor) (any, error)

// Routes 는 엔드포인트를 단다. 로그인을 켰을 때만 부른다.
func (s *Server) Routes(mux *http.ServeMux) {
	if s.SIEM != nil {
		s.siemRoutes(mux, s.SIEM)
	}
	if s.Cost != nil {
		s.costRoutes(mux, s.Cost)
	}
	for pattern, h := range map[string]handler{
		"GET /api/v1/access/me":              s.me,
		"GET /api/v1/access/directory":       s.directory,
		"GET /api/v1/access/audit":           s.audit,
		"GET /api/v1/access/audit/summary":   s.auditSummary,
		"GET /api/v1/access/audit/questions": s.questionAudit,
		"GET /api/v1/access/binder":          s.binder,
		// 내 kubectl 터미널 기록 (live 는 감사 기록을 읽지 못한다)
		"GET /api/v1/access/terminal/sessions":      s.terminalSessions,
		"GET /api/v1/access/terminal/sessions/{id}": s.terminalSessionLines,

		"GET /api/v1/access/clusters":         s.clusters,
		"POST /api/v1/access/clusters":        s.createCluster,
		"DELETE /api/v1/access/clusters/{id}": s.deleteCluster,

		"GET /api/v1/access/github":           s.githubStatus,
		"POST /api/v1/access/github/manifest": s.githubManifest,
		"DELETE /api/v1/access/github/{app}":  s.githubDisconnect,

		"POST /api/v1/access/units":   s.create(s.store.CreateUnit),
		"POST /api/v1/access/users":   s.create(s.store.CreateUser),
		"POST /api/v1/access/groups":  s.create(s.store.CreateGroup),
		"POST /api/v1/access/grants":  s.grant,
		"POST /api/v1/access/members": s.member(s.store.AddMember),

		"POST /api/v1/access/members/move": s.move,
		"POST /api/v1/access/policies":     s.policy,
		"POST /api/v1/access/check":        s.check,

		"PUT /api/v1/access/units/{id}/name":     s.rename(s.store.RenameUnit),
		"PUT /api/v1/access/users/{id}/name":     s.rename(s.store.RenameUser),
		"PUT /api/v1/access/groups/{id}/name":    s.rename(s.store.RenameGroup),
		"PUT /api/v1/access/users/{id}/disabled": s.disabled,

		"POST /api/v1/access/users/{id}/invite":     s.invite,
		"DELETE /api/v1/access/users/{id}/identity": s.remove(s.store.UnlinkUser),
		"DELETE /api/v1/access/users/{id}/sessions": s.remove(s.store.RevokeSessions),
		"GET /api/v1/access/users/{id}/tokens":      s.tokens,
		"POST /api/v1/access/users/{id}/tokens":     s.createToken,
		"DELETE /api/v1/access/tokens/{id}":         s.remove(s.store.RevokeToken),

		"GET /api/v1/access/requests":               s.requests,
		"POST /api/v1/access/requests":              s.request,
		"POST /api/v1/access/requests/{id}/approve": s.decide(true),
		"POST /api/v1/access/requests/{id}/reject":  s.decide(false),
		"DELETE /api/v1/access/requests/{id}":       s.remove(s.store.CancelRequest),

		"DELETE /api/v1/access/units/{id}":  s.remove(s.store.DeleteUnit),
		"DELETE /api/v1/access/users/{id}":  s.remove(s.store.DeleteUser),
		"DELETE /api/v1/access/groups/{id}": s.remove(s.store.DeleteGroup),
		"DELETE /api/v1/access/grants/{id}": s.remove(s.store.RevokeGrant),
		"DELETE /api/v1/access/members":     s.member(s.store.RemoveMember),

		"POST /api/v1/access/roles":              s.createRole,
		"POST /api/v1/access/roles/check":        s.checkRole,
		"PUT /api/v1/access/roles/{id}":          s.updateRole,
		"DELETE /api/v1/access/roles/{id}":       s.remove(s.store.DeleteRole),
		"POST /api/v1/access/assignments":        s.assign,
		"DELETE /api/v1/access/assignments/{id}": s.remove(s.store.Unassign),
	} {
		mux.Handle(pattern, s.wrap(h))
	}
	// 자체 로그인은 초대받은 사람이 비밀번호를 정한다 (auth 패키지). 이 경로를 열면 자체 계정 하나로
	// 다른 사람의 초대를 받아 두 사람의 권한을 쓸 수 있게 된다.
	mux.HandleFunc("GET /api/v1/access/github/callback", s.githubCallback)
	s.githubUserRoutes(mux)
	if !s.local {
		mux.HandleFunc("POST /api/v1/access/accept", s.accept)
	}
}

func (s *Server) wrap(h handler) http.Handler { return s.wrapLimit(h, 16<<10) }

// wrapLimit 은 wrap 과 같고 본문을 limit 바이트까지 받는다.
func (s *Server) wrapLimit(h handler, limit int64) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		session, ok := auth.UserFrom(ctx)
		if !ok {
			reply(w, http.StatusUnauthorized, problem("unauthenticated", "로그인이 필요합니다"))
			return
		}
		who, err := s.store.ActorFor(ctx, session.Issuer, session.Subject)
		if errors.Is(err, store.ErrNotFound) {
			reply(w, http.StatusForbidden, problem("not_registered", "KubeScope 사용자로 등록되지 않은 계정입니다"))
			return
		}
		var out any
		if err == nil {
			r.Body = http.MaxBytesReader(w, r.Body, limit)
			out, err = h(r.WithContext(ctx), who)
		}
		s.answer(w, r, out, err)
	})
}

func (s *Server) answer(w http.ResponseWriter, r *http.Request, out any, err error) {
	switch {
	case err == nil && out == nil:
		w.WriteHeader(http.StatusNoContent)
	case err == nil:
		reply(w, http.StatusOK, out)
	// 보이지 않는 대상이면 다른 잘못이 있어도 "없음" 으로만 답한다.
	case errors.Is(err, access.ErrNotFound):
		reply(w, http.StatusNotFound, problem("not_found", "대상을 찾을 수 없습니다"))
	case errors.Is(err, access.ErrDenied):
		reply(w, http.StatusForbidden, problem("forbidden", "이 작업을 할 권한이 없습니다"))
	case errors.Is(err, errGitHubNoOrg):
		reply(w, http.StatusBadRequest, problem("no_org", "GitHub 에 그런 조직이 없습니다. 이름을 확인하세요 (주소 github.com/<조직> 의 그 이름)"))
	case errors.Is(err, errGitHubOff):
		reply(w, http.StatusConflict, problem("unavailable", s.GitHub.unavailable()))
	case errors.Is(err, store.ErrClusterExists):
		reply(w, http.StatusConflict, problem("exists", "같은 이름의 클러스터가 이미 있습니다"))
	case errors.Is(err, access.ErrInvalid):
		reply(w, http.StatusBadRequest, problem("bad_request", "입력값이 올바르지 않습니다"))
	case errors.Is(err, store.ErrTooMany):
		reply(w, http.StatusTooManyRequests, problem("too_many", "잠시 후 다시 시도하세요"))
	case errors.As(err, new(*clientError)):
		var ce *clientError
		errors.As(err, &ce)
		reply(w, ce.status, problem(ce.code, ce.msg))
	default:
		s.log.Error("권한 관리 API 오류", "path", r.URL.Path, "error", err)
		reply(w, http.StatusInternalServerError, problem("internal", "서버 오류"))
	}
}

// accept 는 아직 등록되지 않은 로그인 계정을 초대받은 사용자에 연결한다.
func (s *Server) accept(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	u, ok := auth.UserFrom(ctx)
	if !ok {
		reply(w, http.StatusUnauthorized, problem("unauthenticated", "로그인이 필요합니다"))
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<10)
	var in struct{ Token string }
	err := decode(r, &in)
	if err == nil {
		err = s.store.AcceptInvite(ctx, u.Issuer, u.Subject, u.Username, in.Token)
	}
	s.answer(w, r, nil, err)
}

// invite 는 초대 값을 한 번만 돌려준다. 다시 볼 수 없고, 새로 만들면 전의 것은 쓸 수 없다.
func (s *Server) invite(r *http.Request, who store.Actor) (any, error) {
	token, expires, err := s.store.InviteUser(r.Context(), who, r.PathValue("id"), s.local)
	if err != nil {
		return nil, err
	}
	return map[string]any{"token": token, "expires": expires.UTC()}, nil
}

func reply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v) //nolint:errcheck
}

func problem(code, msg string) any {
	return map[string]any{"error": map[string]string{"code": code, "message": msg}}
}

// decode 는 모르는 필드와 뒤에 붙은 내용을 거부한다. 오타 하나로 다른 뜻의 권한이 저장되면 안 된다.
func decode(r *http.Request, v any) error {
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		return access.ErrInvalid
	}
	if _, err := d.Token(); !errors.Is(err, io.EOF) {
		return access.ErrInvalid
	}
	return nil
}

func (s *Server) create(f func(ctx context.Context, who store.Actor, unit, name string) (string, error)) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Unit, Name string }
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return created(f(r.Context(), who, in.Unit, in.Name))
	}
}

func created(id string, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	return map[string]string{"id": id}, nil
}

func (s *Server) rename(f func(ctx context.Context, who store.Actor, id, name string) error) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Name string }
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return nil, f(r.Context(), who, r.PathValue("id"), in.Name)
	}
}

func (s *Server) tokens(r *http.Request, who store.Actor) (any, error) {
	items, err := s.store.Tokens(r.Context(), who, r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []store.APIToken{}
	}
	return map[string]any{"items": items}, nil
}

// createToken 은 토큰을 만든다. 토큰은 이 응답에서 한 번만 보인다.
func (s *Server) createToken(r *http.Request, who store.Actor) (any, error) {
	var in struct {
		Name string
		Days int
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	token, t, err := s.store.CreateToken(r.Context(), who, r.PathValue("id"), in.Name, time.Duration(in.Days)*24*time.Hour)
	if err != nil {
		return nil, err
	}
	return map[string]any{"token": token, "info": t}, nil
}

func (s *Server) remove(f func(ctx context.Context, who store.Actor, id string) error) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		return nil, f(r.Context(), who, r.PathValue("id"))
	}
}

func (s *Server) member(f func(ctx context.Context, who store.Actor, group, user string) error) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Group, User string }
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return nil, f(r.Context(), who, in.Group, in.User)
	}
}

func (s *Server) move(r *http.Request, who store.Actor) (any, error) {
	var in struct{ User, From, To string }
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	return nil, s.store.MoveMember(r.Context(), who, in.From, in.To, in.User)
}

func (s *Server) disabled(r *http.Request, who store.Actor) (any, error) {
	var in struct{ Disabled *bool }
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	if in.Disabled == nil { // 빠뜨린 값을 "다시 켜기" 로 받지 않는다
		return nil, access.ErrInvalid
	}
	return nil, s.store.SetUserDisabled(r.Context(), who, r.PathValue("id"), *in.Disabled)
}

type grantJSON struct {
	ID         string            `json:"id,omitempty"`
	User       string            `json:"user,omitempty"`
	Group      string            `json:"group,omitempty"`
	Permission access.Permission `json:"permission"`
	Scope      access.Scope      `json:"scope"`
	Delegable  bool              `json:"delegable"`
	Parent     string            `json:"parent,omitempty"`
	Expires    *time.Time        `json:"expires,omitempty"`
	Assignment string            `json:"assignment,omitempty"` // 역할의 할당으로 받았으면 그 할당
	// Cluster 는 쿠버네티스 권한을 실제로 연결한 상태다: none, pending 과 store 의 상태들.
	Cluster string `json:"cluster,omitempty"`
	// ChannelName 은 채널 하나에 준 권한이면 그 채널의 이름이다.
	ChannelName string `json:"channelName,omitempty"`
}

func toJSON(grants []access.Grant) []grantJSON {
	out := make([]grantJSON, 0, len(grants))
	for _, g := range grants {
		v := grantJSON{ID: g.ID, User: g.User, Group: g.Group, Permission: g.Permission, Scope: g.Scope, Delegable: g.Delegable, Parent: g.Parent, Assignment: g.Assignment}
		if !g.Expires.IsZero() {
			t := g.Expires.UTC()
			v.Expires = &t
		}
		out = append(out, v)
	}
	return out
}

// bindingOrder 는 그룹처럼 여러 명일 때 보여 줄 상태의 순서다. 나쁜 것이 먼저다.
var bindingOrder = []string{store.BindingDenied, store.BindingConflict, store.BindingMissing, store.BindingError, "pending", store.BindingApplied}

// withStates 는 쿠버네티스 권한마다 상태를 붙인다. 이미 보여 주기로 한 권한에만 붙이고, 누가 문제인지는 알리지 않는다.
func (s *Server) withStates(ctx context.Context, st *access.State, grants []access.Grant, user string) ([]grantJSON, error) {
	out := toJSON(grants)
	var states map[access.Binding]string
	var namespaces []string // 관리기가 확인한 네임스페이스. 패턴은 여기서 맞는 것을 본다
	for i, g := range grants {
		if g.Scope.Channel != "" {
			out[i].ChannelName = st.ChannelName(g.Scope.Channel)
		}
		if len(access.RolesFor(g.Permission, g.Scope.Group, g.Scope.Resource)) == 0 {
			continue
		}
		if states == nil {
			var err error
			if states, err = s.store.BindingStates(ctx, time.Now().Add(-store.StaleBindings)); err != nil {
				return nil, err
			}
			for b := range states {
				namespaces = append(namespaces, b.Namespace)
			}
			slices.Sort(namespaces)
			namespaces = slices.Compact(namespaces)
		}
		if user != "" { // 내 권한에는 받은 사람과 근거가 들어 있지 않다
			g.User, g.Group, g.Parent = user, "", ""
		}
		worst := len(bindingOrder)
		bindings := st.GrantBindings(g, namespaces)
		for _, b := range bindings {
			state, ok := states[b]
			if !ok {
				state = "pending"
			}
			if n := slices.Index(bindingOrder, state); n < worst {
				worst = max(n, 0)
			}
		}
		out[i].Cluster = "none"
		if len(bindings) == 0 && len(st.Recipients(g)) > 0 {
			out[i].Cluster = "pending" // 받을 사람은 있는데 맞는 네임스페이스를 아직 모른다
		}
		if worst < len(bindingOrder) {
			out[i].Cluster = bindingOrder[worst]
		}
	}
	return out, nil
}

func (s *Server) grant(r *http.Request, who store.Actor) (any, error) {
	var in struct {
		User, Group string
		Permission  access.Permission
		Scope       access.Scope
		Delegable   bool
		Expires     *time.Time
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	g := access.Grant{User: in.User, Group: in.Group, Permission: in.Permission, Scope: in.Scope, Delegable: in.Delegable}
	if err := setExpires(&g, in.Expires); err != nil {
		return nil, err
	}
	ids, err := s.store.CreateGrants(r.Context(), who, []access.Grant{g})
	if err != nil {
		return nil, err
	}
	return created(ids[0], nil)
}

func setExpires(g *access.Grant, at *time.Time) error {
	if at == nil {
		return nil
	}
	if at.IsZero() { // 0 시각은 "만료 없음" 으로 읽힌다
		return access.ErrInvalid
	}
	g.Expires = *at
	return nil
}

// statement 는 동작 여러 개를 범위 여러 개에 주는 정책 한 묶음이다. 동작과 범위의 짝마다 권한 하나가 된다.
type statement struct {
	Actions   []access.Permission
	Resources []struct {
		access.Scope
		// 빠뜨린 네임스페이스를 클러스터 범위(빈 값)로 읽지 않는다.
		Namespace *string `json:"namespace"`
	}
	Delegable bool
	Expires   *time.Time
}

// policyItem 은 정책에서 나온 권한 하나와, 지금 줄 수 있는지다.
type policyItem struct {
	grantDetail
	Statement int    `json:"statement"`
	Result    string `json:"result"` // ok | forbidden | invalid
}

type grantDetail struct {
	Permission access.Permission `json:"permission"`
	Scope      access.Scope      `json:"scope"`
	Delegable  bool              `json:"delegable"`
	Expires    *time.Time        `json:"expires,omitempty"`
}

// policyMax 는 정책 하나에서 나올 수 있는 권한의 수다. access 가 한 번에 주는 수와 같다.
const policyMax = 300

// policy 는 정책을 권한으로 풀어 한 번에 준다. dryRun 이면 줄 수 있는지만 확인하고 아무것도 바꾸지 않는다.
func (s *Server) policy(r *http.Request, who store.Actor) (any, error) {
	var in struct {
		User, Group string
		Statements  []statement
		DryRun      bool
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	var grants []access.Grant
	var items []policyItem
	seen := map[access.Grant]bool{}
	for i, st := range in.Statements {
		if len(st.Actions) == 0 || len(st.Resources) == 0 {
			return nil, access.ErrInvalid
		}
		for _, res := range st.Resources {
			sc := res.Scope
			if res.Namespace != nil {
				sc.Namespace = *res.Namespace
			} else if sc.Unit == "" && sc.Channel == "" {
				return nil, access.ErrInvalid
			}
			for _, p := range st.Actions {
				g := access.Grant{User: in.User, Group: in.Group, Permission: p, Scope: sc, Delegable: st.Delegable}
				if err := setExpires(&g, st.Expires); err != nil {
					return nil, err
				}
				g.Expires = g.Expires.UTC()
				if seen[g] {
					continue
				}
				if len(grants) == policyMax {
					return nil, access.ErrInvalid
				}
				seen[g] = true
				grants = append(grants, g)
				items = append(items, policyItem{grantDetail{p, sc, st.Delegable, st.Expires}, i, "ok"})
			}
		}
	}
	if len(grants) == 0 {
		return nil, access.ErrInvalid
	}
	if !in.DryRun {
		ids, err := s.store.CreateGrants(r.Context(), who, grants)
		if err != nil {
			return nil, err
		}
		return map[string]any{"ids": ids}, nil
	}
	state, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	for i, g := range grants {
		switch _, err := state.Issue(who.ID, g); {
		case errors.Is(err, access.ErrNotFound): // 받을 사람이 보이지 않으면 다른 것도 알려 주지 않는다
			return nil, err
		case errors.Is(err, access.ErrDenied):
			items[i].Result = "forbidden"
		case err != nil:
			items[i].Result = "invalid"
		}
	}
	return map[string]any{"items": items}, nil
}

// me 는 내 권한과, 줄 수 있는 권한의 설명이다. 누가 줬는지는 들어 있지 않다.
// terminalSessions 는 내 최근 터미널이다 (kubectl, 노드 셸, Pod 터미널: 대상, 시작과 끝, 친 명령 수, 바꾼 요청 수).
func (s *Server) terminalSessions(r *http.Request, who store.Actor) (any, error) {
	out, err := s.store.TerminalSessions(r.Context(), who.ID, 20)
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []store.TerminalSession{}
	}
	return map[string]any{"sessions": out}, nil
}

// terminalSessionLines 는 내 세션 하나에서 친 명령과 바꾼·막힌 요청이다. 남의 세션은 빈 목록이다.
func (s *Server) terminalSessionLines(r *http.Request, who store.Actor) (any, error) {
	id := r.PathValue("id")
	if id == "" || !plain(id, 100) {
		return nil, access.ErrInvalid
	}
	out, err := s.store.TerminalSessionLines(r.Context(), who.ID, id)
	if err != nil {
		return nil, err
	}
	if out == nil {
		out = []store.SessionLine{}
	}
	return map[string]any{"lines": out}, nil
}

func (s *Server) me(r *http.Request, who store.Actor) (any, error) {
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	type item struct {
		ID         access.Permission   `json:"id"`
		Label      string              `json:"label"`
		Management bool                `json:"management"`
		Keyed      bool                `json:"keyed"`
		Cluster    bool                `json:"cluster"`
		Change     bool                `json:"change"` // 만료를 꼭 정한다
		Ready      bool                `json:"ready"`
		Resources  []string            `json:"resources"`
		Implies    []access.Permission `json:"implies"`
		Explicit   bool                `json:"explicit"`    // 최고 관리자도 받아야 한다 (Secret)
		Request    bool                `json:"requestOnly"` // 요청과 승인으로만 받는다
		MaxMinutes int                 `json:"maxMinutes,omitempty"`
		Help       string              `json:"help"`
		Use        bool                `json:"use"`     // 사람을 관리하지 않는, 기능을 쓰는 권한
		Top        bool                `json:"top"`     // 맨 위 영역에만 준다
		Channel    bool                `json:"channel"` // 채널 하나에 줄 수 있다
		Alerts     bool                `json:"alerts"`  // 채널의 알림 범위를 붙일 수 있다
	}
	catalog := []item{}
	for id, v := range access.Catalog {
		catalog = append(catalog, item{id, v.Label, v.Management, v.Keyed, v.Role != "", v.Change, v.Ready,
			append([]string{}, v.Resources...), append([]access.Permission{}, v.Implies...), v.Explicit, v.RequestOnly, v.MaxMinutes,
			v.Help, v.Use, v.Top, v.Channel, v.Alerts})
	}
	slices.SortFunc(catalog, func(a, b item) int { return strings.Compare(string(a.ID), string(b.ID)) })
	mine, err := s.withStates(r.Context(), st, st.Effective(who.ID), who.ID)
	if err != nil {
		return nil, err
	}
	slices.SortFunc(mine, func(a, b grantJSON) int { return strings.Compare(string(a.Permission), string(b.Permission)) })
	return map[string]any{"id": who.ID, "name": who.Name, "root": st.Root(who.ID), "grants": mine, "catalog": catalog, "live": s.Live,
		"features": features(st, who.ID)}, nil
}

// features 는 화면이 메뉴와 단추를 정하는 데 쓰는, 지금 쓸 수 있는 기능 권한이다 (채널은 채널마다 따로 준다).
func features(st *access.State, user string) []access.Permission {
	out := []access.Permission{}
	for p, info := range access.Catalog {
		if info.Top && st.CanTop(user, p) || p == access.AuditView && st.Audits(user) {
			out = append(out, p)
		}
	}
	slices.Sort(out)
	return out
}

func (s *Server) directory(r *http.Request, who store.Actor) (any, error) {
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	linked, err := s.store.Linked(r.Context(), s.local)
	if err != nil {
		return nil, err
	}
	activity, err := s.store.Activity(r.Context(), s.local)
	if err != nil {
		return nil, err
	}
	d := st.Directory(who.ID)
	grants, err := s.withStates(r.Context(), st, d.Grants, "")
	if err != nil {
		return nil, err
	}
	return map[string]any{"units": objects(d.Units, func(u access.Unit) any {
		return map[string]any{"id": u.ID, "parent": u.Parent, "top": st.Top(u.ID), "name": u.Name, "can": st.UnitCan(who.ID, u.ID)}
	}), "users": objects(d.Users, func(u access.User) any {
		out := map[string]any{"id": u.ID, "unit": u.Unit, "name": u.Name, "root": u.Root, "disabled": u.Disabled, "linked": linked[u.ID], "sessions": 0}
		if a, ok := activity[u.ID]; ok {
			out["sessions"], out["seenAt"] = a.Sessions, a.SeenAt.UTC()
		}
		return out
	}), "groups": objects(d.Groups, func(g access.Group) any {
		return map[string]any{"id": g.ID, "unit": g.Unit, "name": g.Name}
	}), "members": objects(d.Members, func(m access.Member) any {
		return map[string]any{"group": m.Group, "user": m.User}
	}), "grants": grants, "roles": rolesJSON(st, who.ID), "assignments": assignmentsJSON(st, who.ID)}, nil
}

func objects[T any](in []T, f func(T) any) []any {
	out := make([]any, 0, len(in))
	for _, v := range in {
		out = append(out, f(v))
	}
	return out
}

const auditPage = 100

func (s *Server) binder(r *http.Request, who store.Actor) (any, error) {
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	if !st.Root(who.ID) { // 전체 바인딩 수가 들어 있다
		return nil, access.ErrDenied
	}
	return s.store.BinderStatus(r.Context())
}

// auditScope 는 user 가 볼 수 있는 감사 기록이다. 하나도 없으면 ErrDenied.
func auditScope(st *access.State, user string) (store.AuditScope, error) {
	if !st.Audits(user) {
		return store.AuditScope{}, access.ErrDenied
	}
	people, _ := st.AuditPeople(user)
	return store.AuditScope{People: people, NoChat: !st.CanTop(user, access.AuditQuestions)}, nil
}

func (s *Server) audit(r *http.Request, who store.Actor) (any, error) {
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	scope, err := auditScope(st, who.ID)
	if err != nil {
		return nil, err
	}
	q := r.URL.Query()
	f := store.AuditFilter{Type: q.Get("type"), Outcome: q.Get("outcome"), Query: q.Get("q"), Actor: q.Get("actor"), Session: q.Get("session"), Limit: auditPage + 1, AuditScope: scope}
	if v := q.Get("before"); v != "" {
		if f.Before, err = strconv.ParseInt(v, 10, 64); err != nil || f.Before <= 0 {
			return nil, access.ErrInvalid
		}
	}
	for name, at := range map[string]*time.Time{"from": &f.From, "to": &f.To} {
		if v := q.Get(name); v != "" {
			if *at, err = time.Parse(time.RFC3339, v); err != nil {
				return nil, access.ErrInvalid
			}
		}
	}
	if _, ok := store.AuditTypes[f.Type]; f.Type != "" && !ok || !slices.Contains([]string{"", "allowed", "denied"}, f.Outcome) ||
		len(f.Query) > 200 || !utf8.ValidString(f.Query) || strings.ContainsRune(f.Query, 0) ||
		len(f.Actor) > 200 || !utf8.ValidString(f.Actor) || strings.ContainsRune(f.Actor, 0) || len(f.Session) > 64 || strings.Trim(f.Session, "0123456789abcdefABCDEF") != "" {
		return nil, access.ErrInvalid
	}
	items, err := s.store.Audit(r.Context(), f)
	if err != nil {
		return nil, err
	}
	var next int64
	if len(items) > auditPage {
		items = items[:auditPage]
		next = items[auditPage-1].Seq
	}
	if items == nil {
		items = []store.AuditEntry{}
	}
	return map[string]any{"items": items, "next": next}, nil
}

// auditSummary 는 기간 안의 감사 기록 요약이다: 종류별·시간별 수, 많이 남긴 사람, 눈여겨볼 기록. 보는 사람에게 허용된 기록만 센다.
func (s *Server) auditSummary(r *http.Request, who store.Actor) (any, error) {
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	scope, err := auditScope(st, who.ID)
	if err != nil {
		return nil, err
	}
	from := time.Now().Add(-24 * time.Hour)
	if v := r.URL.Query().Get("from"); v != "" {
		if from, err = time.Parse(time.RFC3339, v); err != nil || time.Since(from) > 92*24*time.Hour || time.Until(from) > 0 {
			return nil, access.ErrInvalid
		}
	}
	return s.store.AuditSummaryFrom(r.Context(), from, scope)
}

// questionAudit 는 챗봇에게 한 질문과 챗봇이 그걸로 한 일(비용, 호출, 시간, 도구)이다. audit.questions.view 가 있어야 한다.
func (s *Server) questionAudit(r *http.Request, who store.Actor) (any, error) {
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	if !st.CanTop(who.ID, access.AuditQuestions) {
		return nil, access.ErrDenied
	}
	q := r.URL.Query()
	f := store.QuestionFilter{Query: q.Get("q"), Limit: auditPage + 1}
	if v := q.Get("before"); v != "" {
		if f.Before, err = strconv.ParseInt(v, 10, 64); err != nil || f.Before <= 0 {
			return nil, access.ErrInvalid
		}
	}
	for name, at := range map[string]*time.Time{"from": &f.From, "to": &f.To} {
		if v := q.Get(name); v != "" {
			if *at, err = time.Parse(time.RFC3339, v); err != nil {
				return nil, access.ErrInvalid
			}
		}
	}
	if len(f.Query) > 200 || !utf8.ValidString(f.Query) || strings.ContainsRune(f.Query, 0) {
		return nil, access.ErrInvalid
	}
	items, err := s.store.QuestionAudits(r.Context(), f)
	if err != nil {
		return nil, err
	}
	var next int64
	if len(items) > auditPage {
		items = items[:auditPage]
		next = items[auditPage-1].Seq
	}
	return map[string]any{"items": items, "next": next}, nil
}

// checkItem 은 동작 하나를 할 수 있는지와 그 근거다.
type checkItem struct {
	Permission access.Permission `json:"permission"`
	Allowed    bool              `json:"allowed"`
	// Partial 은 키를 정하지 않고 물었을 때 일부 키만 되는 것이다.
	Partial bool        `json:"partial,omitempty"`
	Via     []grantJSON `json:"via"`
	Hidden  int         `json:"hidden,omitempty"` // 근거 가운데 묻는 사람이 볼 수 없는 권한의 수
	// Kubernetes 는 이 동작에 쿠버네티스 권한(RBAC)이 필요할 때, 근거 가운데 가장 잘 연결된 상태다.
	Kubernetes string `json:"kubernetes,omitempty"`
}

// check 는 사용자가 한 대상에서 무엇을 할 수 있는지 미리 본다 (권한의 dry-run). 바꾸는 것은 없다.
// 묻는 사람이 볼 수 있는 사용자만 물을 수 있고, 근거도 묻는 사람이 볼 수 있는 권한만 보여 준다.
func (s *Server) check(r *http.Request, who store.Actor) (any, error) {
	var in struct {
		User  string
		Scope access.Scope
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	sc := in.Scope
	if sc.Unit != "" || sc.Resource == "" || sc.Resource == access.Any || sc.Group == access.Any || strings.Contains(sc.Namespace, access.Any) ||
		strings.Contains(sc.Name, access.Any) || sc.Owner != "" {
		return nil, access.ErrInvalid // 하나의 대상을 묻는다
	}
	if sc.Name == "" {
		sc.Name = access.Any // 이름을 비우면 그 종류의 모든 것
	}
	st, err := s.store.LoadAccess(r.Context())
	if err != nil {
		return nil, err
	}
	if in.User != who.ID {
		if _, err := st.User(who.ID, in.User, access.UserView); err != nil {
			return nil, err
		}
	}
	visible := map[string]bool{}
	for _, g := range st.Directory(who.ID).Grants {
		visible[g.ID] = true
	}
	items := []checkItem{}
	for p, info := range access.Catalog {
		if info.Management || info.Role != "" || !info.Ready || !access.Fits(p, sc.Group+"/"+sc.Resource) {
			continue
		}
		at := sc
		if info.Keyed && at.Key == "" {
			at.Key = access.Any
		}
		item := checkItem{Permission: p, Via: []grantJSON{}}
		via := st.Explain(in.User, p, at)
		if len(via) == 0 && info.Keyed && sc.Key == "" {
			// 모든 키는 아니어도, 어떤 키는 될 수 있다.
			for _, g := range st.Effective(in.User) {
				if g.Scope.Key != "" && g.Scope.Key != access.Any && len(st.Explain(in.User, p, access.Scope{Namespace: sc.Namespace, Group: sc.Group, Resource: sc.Resource, Name: sc.Name, Key: g.Scope.Key})) > 0 {
					item.Partial = true
					via = st.Explain(in.User, p, access.Scope{Namespace: sc.Namespace, Group: sc.Group, Resource: sc.Resource, Name: sc.Name, Key: g.Scope.Key})
					break
				}
			}
		}
		rootHas := st.Root(in.User) && access.RootHas(p)
		item.Allowed = rootHas || len(via) > 0 && !item.Partial
		var shown []access.Grant
		for _, g := range via {
			if visible[g.ID] {
				shown = append(shown, g)
			} else {
				item.Hidden++
			}
		}
		if len(shown) > 0 {
			if item.Via, err = s.withStates(r.Context(), st, shown, ""); err != nil {
				return nil, err
			}
		}
		if len(access.RolesFor(p, sc.Group, sc.Resource)) > 0 && sc.Namespace != "" {
			item.Kubernetes = "none"
			for _, g := range item.Via {
				if g.Cluster != "" && slices.Index(bindingOrder, g.Cluster) > slices.Index(bindingOrder, item.Kubernetes) {
					item.Kubernetes = g.Cluster
				}
			}
			if rootHas {
				item.Kubernetes = store.BindingApplied // 최고 관리자는 관리기가 모든 곳에 연결한다
			}
		}
		items = append(items, item)
	}
	slices.SortFunc(items, func(a, b checkItem) int { return strings.Compare(string(a.Permission), string(b.Permission)) })
	return map[string]any{"root": st.Root(in.User), "items": items}, nil
}

// requests 는 내가 한 요청과 내가 결정할 수 있는 요청이다.
func (s *Server) requests(r *http.Request, who store.Actor) (any, error) {
	items, err := s.store.Requests(r.Context(), who)
	if err != nil {
		return nil, err
	}
	return map[string]any{"items": items, "ttlHours": int(store.RequestTTL.Hours())}, nil
}

// request 는 나에게 줄 권한을 요청한다. 정해진 시간이 지나면 사라지는 권한만 요청할 수 있다.
func (s *Server) request(r *http.Request, who store.Actor) (any, error) {
	var in struct {
		Permission access.Permission
		Scope      access.Scope
		Minutes    int
		Reason     string
	}
	if err := decode(r, &in); err != nil {
		return nil, err
	}
	id, err := s.store.CreateRequest(r.Context(), who, store.RequestInput{Permission: in.Permission, Scope: in.Scope, Minutes: in.Minutes, Reason: in.Reason})
	if err != nil {
		return nil, err
	}
	return map[string]string{"id": id}, nil
}

func (s *Server) decide(approve bool) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Note string }
		if r.ContentLength != 0 {
			if err := decode(r, &in); err != nil {
				return nil, err
			}
		}
		return nil, s.store.DecideRequest(r.Context(), who, r.PathValue("id"), approve, in.Note)
	}
}

// clientError 는 그대로 알릴 수 있는 까닭이 있는 거절이다 (상태 코드, 화면이 가를 code, 사람이 읽을 글).
type clientError struct {
	status    int
	code, msg string
}

func (e *clientError) Error() string { return e.code + ": " + e.msg }
