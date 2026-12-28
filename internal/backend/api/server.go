package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/sync/singleflight"
	"log/slog"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/hubble"
	"github.com/world-to-code/kube-scope/internal/backend/incident"
	"github.com/world-to-code/kube-scope/internal/backend/prom"
	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/backend/tetragon"
)

// Reader 는 API 가 저장소에 요구하는 것이다.
type Reader interface {
	StateAt(ctx context.Context, cluster string, at time.Time) ([]store.ResourceRow, error)
	ResourceAt(ctx context.Context, cluster, uid string, at time.Time) (store.ResourceRow, error)
	History(ctx context.Context, cluster, uid string, until time.Time, limit int) ([]store.HistoryRow, error)
	Events(ctx context.Context, cluster string, f store.EventFilter) ([]store.EventRow, error)
	Changes(ctx context.Context, cluster string, f store.ChangeFilter) ([]store.ChangeRow, error)
	Owners(ctx context.Context, cluster string, uids []string) (map[string]store.OwnerRow, error)
	ProblemSince(ctx context.Context, cluster string, uids []string, at time.Time) (map[string]time.Time, error)
	ConfigChanges(ctx context.Context, cluster string, uids []string, from, to time.Time) ([]store.ConfigChange, error)
	Observations(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int) ([]store.ObservationRow, error)
	PolicyObservations(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int) ([]store.ObservationRow, error)
	RolloutObservations(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int) ([]store.ObservationRow, error)
	Timeline(ctx context.Context, cluster string, namespace *string, from, to time.Time, n int) ([]store.Bucket, error)
	WarningsByNamespace(ctx context.Context, cluster string, from, to time.Time) (map[string]int, error)
	Range(ctx context.Context, cluster string) (oldest, newest *time.Time, err error)
	PodUsage(ctx context.Context, cluster string, f store.UsageFilter) ([]store.PodUsage, bool, error)
	UsagePods(ctx context.Context, cluster string, f store.UsageFilter) ([]store.PodUsage, bool, error)
	CatalogKinds(ctx context.Context, cluster string) ([]store.CatalogKind, error)
	CatalogObjects(ctx context.Context, cluster string, f store.CatalogFilter) ([]store.CatalogObject, error)
	CatalogChanges(ctx context.Context, cluster string, from, to time.Time, limit int) ([]store.CatalogChange, error)
	Quarantines(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int) ([]store.QuarantineRow, error)
	Allowed(ctx context.Context, cluster, uid string, a store.Action) (bool, error)
	TerminalCommands(ctx context.Context, uid string, from, to time.Time, limit int) ([]store.TerminalCommand, error)
	ChangeActors(ctx context.Context, uids, configMaps []string, from, to time.Time) ([]store.ChangeActor, error)
	K8sAuditFor(ctx context.Context, cluster string, targets []store.K8sTarget, from, to time.Time) ([]store.K8sAudit, error)
	K8sAuditLastUse(ctx context.Context, cluster string, users []string, since time.Time) (store.K8sAuditUse, error)
	ProblemObservations(ctx context.Context, cluster string, f store.ProblemFilter) ([]incident.Obs, error)
	Creations(ctx context.Context, cluster string, from, to time.Time, limit int) ([]store.Creation, error)
	Warnings(ctx context.Context, cluster string, uids []string, from, to time.Time) ([]store.WarningSum, error)
	Subtree(ctx context.Context, cluster, root string, from, to time.Time) ([]store.ResourceRow, bool, error)
}

// Server 는 /api/v1 핸들러다.
type Server struct {
	store         Reader
	cluster       string
	retentionDays int
	log           *slog.Logger
	now           func() time.Time

	// Authz 는 요청한 사용자가 볼 수 있는 범위를 정한다. nil 이면 제한하지 않는다 (로그인을 쓰지 않을 때).
	Authz Authorizer
	// Tools 는 MCP 도구 호출을 감사 기록에 남긴다. 있을 때만 /mcp 를 연다.
	Tools ToolAuditor
	// Commits 는 배포 기록의 커밋을 GitHub 에서 읽어 설명한다 (저장소 연결). nil 이면 커밋 번호만 보인다.
	Commits CommitSource
	// PublicURL 은 MCP 결과에 붙이는 화면 링크의 앞부분이다.
	PublicURL string

	mu    sync.Mutex
	cache map[stateKey]*cached
	// stateFlight 는 같은 상태를 동시에 읽는 요청을 하나로 묶는다
	stateFlight singleflight.Group
	// live 는 범위마다 이어 쓰는 지금 상태다 (live.go). mu 로 지킨다
	live       map[liveKey]*liveBase
	liveFlight singleflight.Group

	usageMu sync.Mutex
	usage   map[nodeKey]NodeUsage // 클러스터와 노드 이름 → 가장 최근 사용량

	// peaks 는 비용 추천에 쓰는 Pod 마다의 최대 사용량이다 (Prometheus 질의가 무거워 잠깐 둔다)
	peakMu     sync.Mutex
	peaks      *podPeaks
	peakErr    error // 마지막 읽기가 실패했으면 그 오류와 시각
	peakErrAt  time.Time
	peakFlight singleflight.Group

	// costUse 는 클러스터마다의 24시간 사용량이다. 권한을 거르지 않은 값이다 (cost.go)
	costUseMu  sync.Mutex
	costUse    map[string]*podUse
	costFlight singleflight.Group

	// Prometheus 가 있으면 DB 에 남지 않은 기간의 사용량과 노드 추이를 거기서 읽는다.
	prom       *prom.Client
	tetragon   *tetragon.Client
	hubble     *hubble.Client
	hubbleLoki string
	istio      bool
	usageKeep  time.Duration // DB 에 사용량을 남기는 기간

	clusters Clusters
}

// WithPrometheus 는 사용량 추이를 Prometheus 에서도 읽게 한다. keep 은 DB 에 사용량을 남기는 기간이다.
func (s *Server) WithPrometheus(c *prom.Client, keep time.Duration) *Server {
	s.prom, s.usageKeep = c, keep
	return s
}

// NodeUsage 는 노드 하나의 현재 사용량이다.
type NodeUsage struct {
	Node        string    `json:"node"`
	CPUMilli    int64     `json:"cpuMilli"`
	MemoryBytes int64     `json:"memoryBytes"`
	At          time.Time `json:"at"`
}

// usageFresh 보다 오래된 표본은 "지금" 이 아니므로 돌려주지 않는다.
const usageFresh = 3 * time.Minute

// SetNodeUsage 는 에이전트가 보낸 최신 사용량을 클러스터마다 기억한다. 이력은 남기지 않는다.
func (s *Server) SetNodeUsage(cluster string, items []flusher.NodeUsage) {
	s.usageMu.Lock()
	defer s.usageMu.Unlock()
	if s.usage == nil {
		s.usage = map[nodeKey]NodeUsage{}
	}
	for _, u := range items {
		if u.Node != "" {
			s.usage[nodeKey{cluster, u.Node}] = NodeUsage{Node: u.Node, CPUMilli: u.CPUMilli, MemoryBytes: u.MemoryBytes, At: u.At.UTC()}
		}
	}
}

type nodeKey struct{ cluster, node string }

func (s *Server) nodeUsage(r *http.Request) (any, error) {
	scope := store.ScopeFrom(r.Context())
	cluster := s.cl(r.Context())
	now := s.now()
	s.usageMu.Lock()
	out := make([]NodeUsage, 0, len(s.usage))
	for k, u := range s.usage {
		if now.Sub(u.At) > usageFresh {
			delete(s.usage, k)
			continue
		}
		if k.cluster == cluster && scope.Sees(store.View, "Node", "", k.node) { // DB 를 거치지 않으므로 여기서 따로 확인한다
			out = append(out, u)
		}
	}
	s.usageMu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Node < out[j].Node })
	return map[string]any{"items": out}, nil
}

// Authorizer 는 요청한 사용자의 범위를 정한다. 정하지 못하면 오류를 돌려주고, 그 요청은 거절된다.
// 등록되지 않았거나 사용 중지된 사용자는 store.ErrNotFound 다.
type Authorizer interface {
	Scope(ctx context.Context) (*store.Scope, error)
}

// stateKey 에 범위를 넣어, 다른 권한으로 만든 상태를 돌려주지 않는다.
// liveShare 는 지금을 보는 요청들이 상태 하나를 함께 쓰는 칸의 길이다.
const liveShare = 2 * time.Second

type stateKey struct {
	at      int64 // 초 단위 시각
	scope   string
	cluster string
}

type cached struct {
	state   *State
	expires time.Time
}

// New 는 API 서버를 만든다.
func New(r Reader, cluster string, retentionDays int, log *slog.Logger) *Server {
	return &Server{store: r, cluster: cluster, retentionDays: retentionDays, log: log, now: time.Now, cache: map[stateKey]*cached{}}
}

// Routes 는 mux 에 엔드포인트를 단다.
func (s *Server) Routes(mux *http.ServeMux) {
	h := func(f func(*http.Request) (any, error)) http.Handler { return s.wrap(f) }
	// 조회는 묶음(batch) 안에서도 부를 수 있다
	read := http.NewServeMux()
	get := func(path string, f func(*http.Request) (any, error)) {
		mux.Handle("GET "+path, h(f))
		read.Handle("GET "+path, h(f))
	}
	get("/api/v1/meta", s.meta)
	get("/api/v1/namespaces", s.namespaces)
	get("/api/v1/resources", s.resources)
	get("/api/v1/resources/counts", s.resourceCounts)
	get("/api/v1/resources/{uid}", s.resource)
	get("/api/v1/resources/{uid}/story", s.story)
	get("/api/v1/resources/{uid}/scheduling", s.scheduling)
	get("/api/v1/resources/{uid}/paths", s.paths)
	get("/api/v1/manifest-hints", s.manifestHints)
	get("/api/v1/resources/{uid}/usage", s.resourceUsage)
	get("/api/v1/usage/pods", s.podUsageList)
	get("/api/v1/rollouts", s.rollouts)
	get("/api/v1/graph", s.graph)
	get("/api/v1/problems/context", s.problemContext)
	get("/api/v1/events", s.events)
	get("/api/v1/changes", s.changes)
	get("/api/v1/incidents", s.incidents)
	get("/api/v1/incidents/evidence", s.incidentEvidence)
	get("/api/v1/timeline", s.timeline)
	get("/api/v1/security", s.security)
	get("/api/v1/security/reach", s.reach)
	get("/api/v1/security/reach/check", s.reachCheck)
	get("/api/v1/security/reach/matrix", s.reachMatrix)
	mux.Handle("POST /api/v1/security/reach/test", h(s.reachTest))       // 계산만 한다
	mux.Handle("POST /api/v1/security/reach/preview", h(s.reachPreview)) // 계산만 한다. 저장하거나 클러스터에 보내지 않는다
	get("/api/v1/security/policy-changes", s.policyChangeList)
	get("/api/v1/security/policy-changes/impact", s.policyChangeImpact)
	get("/api/v1/quarantine", s.quarantines)
	get("/api/v1/quarantine/{uid}", s.quarantineStory)
	get("/api/v1/security/rbac", s.rbac)
	get("/api/v1/security/rbac/usage", s.rbacUsage)
	get("/api/v1/security/runtime", s.runtimeJudged)
	get("/api/v1/network/flows", s.networkFlows)
	get("/api/v1/integrations", s.integrations)
	get("/api/v1/cluster/info", s.clusterInfo)
	get("/api/v1/cost", s.costReport)
	get("/api/v1/usage/nodes", s.nodeUsage)
	get("/api/v1/usage/volumes", s.volumeUsage)
	get("/api/v1/usage/nodes/history", s.nodeHistory)
	get("/api/v1/catalog/kinds", s.catalogKinds)
	get("/api/v1/catalog/objects", s.catalogObjects)
	read.HandleFunc("/", notFound)
	mux.Handle("GET "+batchPath, s.batch(read))
	if s.Tools != nil {
		mux.HandleFunc(auth.MCPPath, s.mcp)
	}
	mux.HandleFunc("/api/", notFound)
}

func notFound(w http.ResponseWriter, _ *http.Request) {
	writeError(w, http.StatusNotFound, "not_found", "없는 경로다")
}

type apiError struct {
	status  int
	code    string
	message string
}

func (e *apiError) Error() string { return e.message }

func badRequest(format string, a ...any) error {
	return &apiError{http.StatusBadRequest, "bad_request", fmt.Sprintf(format, a...)}
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code, "message": msg}}) //nolint:errcheck
}

func (s *Server) wrap(f func(*http.Request) (any, error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		ctx, ae := s.prepare(ctx, r)
		if ae != nil {
			writeError(w, ae.status, ae.code, ae.message)
			return
		}
		out, err := f(r.WithContext(ctx))
		if err == nil {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			if err := json.NewEncoder(w).Encode(out); err != nil {
				s.log.Warn("응답 쓰기 실패", "path", r.URL.Path, "error", err)
			}
			return
		}
		if errors.Is(err, context.Canceled) {
			return // 클라이언트가 끊었다. 쓸 곳이 없다.
		}
		ae = s.publicError(r, err)
		writeError(w, ae.status, ae.code, ae.message)
	})
}

// prepare 는 요청한 사람이 볼 수 있는 범위와 클러스터를 ctx 에 넣는다. 못 하면 응답할 오류를 준다.
func (s *Server) prepare(ctx context.Context, r *http.Request) (context.Context, *apiError) {
	ctx, ae := s.scoped(ctx, r.URL.Path)
	if ae != nil {
		return nil, ae
	}
	cluster, err := s.pickCluster(ctx, r.URL.Query().Get("cluster"))
	if err != nil {
		var ae *apiError
		if errors.As(err, &ae) {
			return nil, ae
		}
		s.log.Error("클러스터 확인 실패", "error", err)
		return nil, &apiError{http.StatusServiceUnavailable, "unavailable", "클러스터를 확인하지 못했습니다"}
	}
	return context.WithValue(ctx, clusterKey{}, cluster), nil
}

// scoped 는 요청한 사람이 볼 수 있는 범위를 ctx 에 넣는다. 묶음 안의 조회는 묶음이 정한 범위를 쓴다.
func (s *Server) scoped(ctx context.Context, path string) (context.Context, *apiError) {
	if s.Authz != nil && !isScoped(ctx) {
		scope, err := s.Authz.Scope(ctx)
		if errors.Is(err, store.ErrNotFound) {
			return nil, &apiError{http.StatusForbidden, "not_registered", "KubeScope 사용자로 등록되지 않은 계정입니다"}
		}
		if err != nil || scope == nil {
			s.log.Error("권한 확인 실패", "path", path, "error", err)
			return nil, &apiError{http.StatusServiceUnavailable, "authz_unavailable", "볼 수 있는 범위를 확인하지 못했습니다"}
		}
		ctx = store.WithScope(ctx, scope)
	}
	return ctx, nil
}

// publicError 는 밖으로 내보낼 오류다. 내부 오류의 내용(SQL, 주소)은 내보내지 않고 로그에만 남긴다.
func (s *Server) publicError(r *http.Request, err error) *apiError {
	var ae *apiError
	switch {
	case errors.As(err, &ae):
		return ae
	case errors.Is(err, store.ErrNotFound):
		return &apiError{http.StatusNotFound, "not_found", "없는 리소스다"}
	default:
		s.log.Error("API 오류", "path", r.URL.Path, "query", r.URL.RawQuery, "error", err)
		return &apiError{http.StatusInternalServerError, "internal", "서버 오류"}
	}
}

// ── 인자 해석 ─────────────────────────────────────────────────────────────────

const clusterScope = "_cluster"

func (s *Server) parseAt(r *http.Request) (time.Time, error) {
	v := r.URL.Query().Get("at")
	now := s.now().UTC()
	if v == "" {
		return now, nil
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		return time.Time{}, badRequest("at 은 RFC 3339 시각이어야 한다: %q", v)
	}
	if t.After(now) {
		return now, nil
	}
	return t.UTC(), nil
}

func parseTime(r *http.Request, name string) (time.Time, error) {
	v := r.URL.Query().Get(name)
	if v == "" {
		return time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		return time.Time{}, badRequest("%s 는 RFC 3339 시각이어야 한다: %q", name, v)
	}
	return t.UTC(), nil
}

func parseNamespace(r *http.Request) *string {
	q := r.URL.Query()
	if !q.Has("namespace") || q.Get("namespace") == "" {
		return nil
	}
	ns := q.Get("namespace")
	if ns == clusterScope {
		ns = ""
	}
	return &ns
}

func parseSet(r *http.Request, name string, allowed []string) (map[string]bool, error) {
	v := r.URL.Query().Get(name)
	if v == "" {
		return nil, nil
	}
	ok := map[string]bool{}
	for _, a := range allowed {
		ok[a] = true
	}
	out := map[string]bool{}
	for _, p := range strings.Split(v, ",") {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		if !ok[p] {
			return nil, badRequest("%s 에 쓸 수 없는 값: %q", name, p)
		}
		out[p] = true
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

func keys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func parseLimit(r *http.Request) (int, error) { return parseLimitMax(r, 500) }

// parseLimitMax 는 상한을 따로 둔다. 리소스 목록은 메모리에 든 상태를 자르는 것이라 한 번에 많이 줘도 싸다.
func parseLimitMax(r *http.Request, max int) (int, error) {
	v := r.URL.Query().Get("limit")
	if v == "" {
		return 100, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 {
		return 0, badRequest("limit 은 1 이상의 정수여야 한다: %q", v)
	}
	if n > max {
		n = max
	}
	return n, nil
}

func (s *Server) filter(r *http.Request) (Filter, error) {
	kinds, err := parseSet(r, "kind", Kinds)
	if err != nil {
		return Filter{}, err
	}
	statuses, err := parseSet(r, "status", AllStatuses)
	if err != nil {
		return Filter{}, err
	}
	match, err := parseMatch(r)
	if err != nil {
		return Filter{}, err
	}
	return Filter{Namespace: parseNamespace(r), Kinds: kinds, Statuses: statuses, Query: strings.TrimSpace(r.URL.Query().Get("q")), Match: match}, nil
}

// 커서: 불투명한 문자열. 안에는 "시각|키" 가 들어 있다.
func encodeCursor(t time.Time, key string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(t.UTC().Format(time.RFC3339Nano) + "|" + key))
}

func decodeCursor(v string) (time.Time, string, error) {
	raw, err := base64.RawURLEncoding.DecodeString(v)
	if err != nil {
		return time.Time{}, "", badRequest("cursor 가 올바르지 않다")
	}
	ts, key, ok := strings.Cut(string(raw), "|")
	if !ok {
		return time.Time{}, "", badRequest("cursor 가 올바르지 않다")
	}
	t, err := time.Parse(time.RFC3339Nano, ts)
	if err != nil {
		return time.Time{}, "", badRequest("cursor 가 올바르지 않다")
	}
	return t, key, nil
}

// ── 상태 캐시 ─────────────────────────────────────────────────────────────────

// state 는 at 시각의 상태를 돌려준다. 같은 초의 요청은 한 번 읽은 것을 같이 쓴다:
// 화면 하나가 네임스페이스·목록·그래프를 한꺼번에 묻는다. 지금에 가까운 시각은 곧 바뀌므로 짧게, 과거는 길게 둔다.
func (s *Server) state(ctx context.Context, at time.Time) (*State, error) {
	key := stateKey{at: at.Unix(), scope: store.ScopeFrom(ctx).Key(), cluster: s.cl(ctx)}
	now := s.now()
	// 지금(LIVE)을 보는 요청은 초마다 시각이 달라 매번 상태 전체를 다시 만들었다 (벤치에서 한 번에 80ms).
	// 2초 칸으로 묶어 그 칸에서 처음 만든 상태를 함께 쓴다. 화면은 10초마다 갱신하므로 2초 늦은 것은 보이지 않는다.
	live := false
	if d := now.Sub(at); d >= 0 && d < liveShare {
		live = true
		key.at = at.Unix() / int64(liveShare/time.Second) * int64(liveShare/time.Second)
	}
	s.mu.Lock()
	if c, ok := s.cache[key]; ok && now.Before(c.expires) {
		s.mu.Unlock()
		return c.state, nil
	}
	s.mu.Unlock()

	// 화면 하나가 같은 시각을 여러 갈래로 동시에 묻는다. 한 번만 읽고 나눠 쓴다.
	// 먼저 온 요청이 끊겨도 함께 기다리는 요청은 끝까지 받게, 취소만 떼어 낸다 (권한 범위 같은 값은 그대로).
	shared := context.WithoutCancel(ctx)
	v, err, _ := s.stateFlight.Do(fmt.Sprintf("%d|%s|%s", key.at, key.scope, key.cluster), func() (any, error) {
		read := s.liveRows
		if !live {
			read = func(ctx context.Context, at time.Time) ([]store.ResourceRow, error) {
				return s.store.StateAt(ctx, s.cl(ctx), at)
			}
		}
		rows, err := read(shared, at)
		if err != nil {
			return nil, err
		}
		return NewState(at, rows), nil
	})
	if err != nil {
		return nil, err
	}
	st := v.(*State)
	ttl := 3 * time.Second
	if now.Sub(at) > time.Minute {
		ttl = 2 * time.Minute
	}
	s.mu.Lock()
	for k, c := range s.cache { // 지난 것을 치운다. 항목이 많아야 수십 개다.
		if now.After(c.expires) {
			delete(s.cache, k)
		}
	}
	if len(s.cache) < 64 {
		s.cache[key] = &cached{state: st, expires: now.Add(ttl)}
	}
	s.mu.Unlock()
	return st, nil
}

// ── 핸들러 ────────────────────────────────────────────────────────────────────

func (s *Server) meta(r *http.Request) (any, error) {
	oldest, newest, err := s.store.Range(r.Context(), s.cl(r.Context()))
	if err != nil {
		return nil, err
	}
	st, err := s.state(r.Context(), s.now().UTC())
	if err != nil {
		return nil, err
	}
	set := map[string]bool{}
	for _, row := range st.Rows {
		set[row.Namespace] = true
	}
	return map[string]any{"clusterId": s.cl(r.Context()), "oldest": utcPtr(oldest), "newest": utcPtr(newest),
		"retentionDays": s.retentionDays, "kinds": Kinds, "namespaces": keys(set), "usageMaxMinutes": s.usageMaxMinutes(r.Context()), "nodeHistory": s.promFor(r.Context()) != nil,
		"local": s.cl(r.Context()) == s.cluster}, nil
}

func utcPtr(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

func (s *Server) namespaces(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	warnings, err := s.store.WarningsByNamespace(r.Context(), s.cl(r.Context()), at.Add(-time.Hour), at)
	if err != nil {
		return nil, err
	}
	return map[string]any{"at": at, "items": st.Namespaces(warnings)}, nil
}

func (s *Server) resources(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	f, err := s.filter(r)
	if err != nil {
		return nil, err
	}
	limit, err := parseLimitMax(r, 5000)
	if err != nil {
		return nil, err
	}
	offset := 0
	if c := r.URL.Query().Get("cursor"); c != "" {
		// 목록은 메모리에서 정렬하므로 커서는 건너뛸 개수다
		if _, key, err := decodeCursor(c); err != nil {
			return nil, err
		} else if offset, err = strconv.Atoi(key); err != nil || offset < 0 {
			return nil, badRequest("cursor 가 올바르지 않다")
		}
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	all := st.List(f)
	total := len(all)
	if offset > total {
		offset = total
	}
	page := all[offset:]
	var next *string
	if len(page) > limit {
		page = page[:limit]
		c := encodeCursor(at, strconv.Itoa(offset+limit))
		next = &c
	}
	out := map[string]any{"at": at, "items": page, "nextCursor": next, "total": total}
	if r.URL.Query().Get("ancestors") == "1" {
		out["ancestors"] = st.ancestors(page)
	}
	return out, nil
}

// ancestors 는 목록에 없는 직속 소유자마다 그 위의 소유자들이다 (직속부터 최상위까지).
// 화면이 문제를 워크로드로 묶을 때 소유자마다 따로 묻지 않게 한다.
func (s *State) ancestors(items []Resource) map[string][]ResourceRef {
	listed := make(map[string]bool, len(items))
	for _, r := range items {
		listed[r.UID] = true
	}
	out := map[string][]ResourceRef{}
	for _, r := range items {
		if r.Owner == nil || listed[r.Owner.UID] || out[r.Owner.UID] != nil {
			continue
		}
		refs := []ResourceRef{}
		for _, o := range s.Owners(r.Owner.UID) {
			refs = append(refs, o.ResourceRef)
		}
		out[r.Owner.UID] = refs
	}
	return out
}

// kindCount 는 종류 하나의 수와 그 가운데 문제인 수다.
type kindCount struct {
	Total    int `json:"total"`
	Problems int `json:"problems"`
}

// resourceCounts 는 종류마다의 수다. 종류를 골랐으면 하나도 없는 종류도 0 으로 넣는다.
func (s *Server) resourceCounts(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	f, err := s.filter(r)
	if err != nil {
		return nil, err
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	out := map[string]kindCount{}
	for k := range f.Kinds {
		out[k] = kindCount{}
	}
	for _, row := range st.Rows {
		if !f.match(row) {
			continue
		}
		c := out[row.Kind]
		c.Total++
		if isProblem(row) {
			c.Problems++
		}
		out[row.Kind] = c
	}
	return map[string]any{"at": at, "items": out}, nil
}

type resourceDetail struct {
	Resource
	ResourceVersion string          `json:"resourceVersion"`
	Deleted         bool            `json:"deleted"`
	Truncated       bool            `json:"truncated"`
	Detail          json.RawMessage `json:"detail"`
}

type historyItem struct {
	ObservedAt time.Time `json:"observedAt"`
	Change     string    `json:"change"`
	Status     string    `json:"status"`
	Reason     string    `json:"reason"`
}

func (s *Server) resource(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	uid := r.PathValue("uid")
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	row, alive := st.Get(uid)
	if !alive {
		// at 시각에 살아 있지 않다: 지워졌거나 없는 uid 다
		if row, err = s.store.ResourceAt(r.Context(), s.cl(r.Context()), uid, at); err != nil {
			return nil, err
		}
	}
	res := resourceDetail{Resource: st.Resource(row), ResourceVersion: row.ResourceVersion, Deleted: row.Deleted,
		Truncated: row.Truncated, Detail: hideRefs(r.Context(), st, row)}
	if len(res.Detail) == 0 {
		res.Detail = json.RawMessage("null")
	}
	hist, err := s.store.History(r.Context(), s.cl(r.Context()), uid, at, 200)
	if err != nil {
		return nil, err
	}
	history := make([]historyItem, len(hist))
	for i, h := range hist {
		history[i] = historyItem{ObservedAt: h.ObservedAt.UTC(), Change: h.Change, Status: normStatus(h.Status), Reason: h.Reason}
	}
	evs, err := s.store.Events(r.Context(), s.cl(r.Context()), store.EventFilter{UID: uid, To: at, Limit: 100})
	if err != nil {
		return nil, err
	}
	owners, children, related := []Resource{}, []Resource{}, []Related{}
	if alive {
		if o := st.Owners(uid); o != nil {
			owners = o
		}
		children, related = st.Children(uid, 200), st.RelatedOf(uid, 200)
	}
	out := map[string]any{"at": at, "resource": res, "owners": owners, "children": children, "related": related,
		"history": history, "events": toEvents(evs)}
	// 어디서 왔나: 만들어질 때 적용돼 있던 Argo CD (없으면 Flux) 배포와 (저장소 연결이 있으면) 그 커밋·PR
	o := originOf(st, row)
	if o == nil && !fluxOwnerKind(row.Kind) {
		if _, anchor := anchorOf(st, row); !anchor.FirstSeenAt.IsZero() {
			o = s.fluxOrigin(r.Context(), st, row, anchor)
		}
	}
	if o != nil && row.Kind != "Application" {
		// 목록처럼 잠깐만 기다린다. 못 받았으면 describing 을 달아 화면이 곧 다시 묻게 한다 (조회는 뒤에서 마저 끝나 기억된다).
		one := []deploy{o.deploy}
		if !s.describeDeploysWithin(r.Context(), one, listDescribeWait) {
			out["describing"] = true
		}
		o.deploy = one[0]
		out["origin"] = o
	}
	return out, nil
}

func (s *Server) graph(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	f, err := s.filter(r)
	if err != nil {
		return nil, err
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	return st.Graph(f), nil
}

type eventItem struct {
	ID        string     `json:"id"`
	TS        time.Time  `json:"ts"`
	FirstTS   *time.Time `json:"firstTs"`
	Count     int64      `json:"count"`
	Severity  string     `json:"severity"`
	Reason    string     `json:"reason"`
	Message   string     `json:"message"`
	Component string     `json:"component"`
	// Expected 는 배포 중의 정상적인 실패다: starting(시작하는 동안), stopping(종료하는 동안). 그러면 경고가 아니라 정보다.
	Expected string      `json:"expected,omitempty"`
	Object   ResourceRef `json:"object"`
	// Root 는 GET /events 에서만 채운다.
	Root *ResourceRef `json:"root,omitempty"`
}

func toEvents(rows []store.EventRow) []eventItem {
	out := make([]eventItem, len(rows))
	for i, e := range rows {
		sev := e.Severity
		if sev != "WARN" {
			sev = "INFO"
		}
		out[i] = eventItem{ID: e.ID, TS: e.TS.UTC(), FirstTS: utcPtr(e.FirstTS), Count: e.Count, Severity: sev, Reason: e.Reason,
			Message: e.Message, Component: e.Component, Expected: e.Expected, Object: ResourceRef{UID: e.UID, Kind: e.Kind, Namespace: e.Namespace, Name: e.Name}}
	}
	return out
}

func (s *Server) events(r *http.Request) (any, error) {
	q := r.URL.Query()
	sev, err := parseSet(r, "severity", []string{"INFO", "WARN"})
	if err != nil {
		return nil, err
	}
	limit, err := parseLimit(r)
	if err != nil {
		return nil, err
	}
	f := store.EventFilter{Namespace: parseNamespace(r), UID: q.Get("uid"), Severities: keys(sev), Reason: q.Get("reason"),
		Query: strings.TrimSpace(q.Get("q")), Limit: limit + 1}
	if f.From, err = parseTime(r, "from"); err != nil {
		return nil, err
	}
	if f.To, err = parseTime(r, "to"); err != nil {
		return nil, err
	}
	if c := q.Get("cursor"); c != "" {
		if f.BeforeTS, f.BeforeID, err = decodeCursor(c); err != nil {
			return nil, err
		}
	}
	rows, err := s.store.Events(r.Context(), s.cl(r.Context()), f)
	if err != nil {
		return nil, err
	}
	var next *string
	if len(rows) > limit {
		rows = rows[:limit]
		c := encodeCursor(rows[limit-1].TS, rows[limit-1].ID)
		next = &c
	}
	items := toEvents(rows)
	uids := make([]string, len(items))
	for i, e := range items {
		uids[i] = e.Object.UID
	}
	roots, err := s.rootsOf(r.Context(), uids)
	if err != nil {
		return nil, err
	}
	for i := range items {
		items[i].Root = rootRef(roots, items[i].Object.UID)
	}
	return map[string]any{"items": items, "nextCursor": next}, nil
}

type changeItem struct {
	ID         string       `json:"id"`
	ObservedAt time.Time    `json:"observedAt"`
	Change     string       `json:"change"`
	Resource   ResourceRef  `json:"resource"`
	Status     string       `json:"status"`
	Reason     string       `json:"reason"`
	PrevStatus *string      `json:"prevStatus"`
	Root       *ResourceRef `json:"root,omitempty"`
	// Transient 는 장애가 아닌 상태 전환이다. Phase 가 갈래를 말한다: rollout(배포 과정), brief(잠깐 흔들림).
	Transient bool   `json:"transient,omitempty"`
	Phase     string `json:"phase,omitempty"`
}

func (s *Server) changes(r *http.Request) (any, error) {
	q := r.URL.Query()
	kinds, err := parseSet(r, "kind", Kinds)
	if err != nil {
		return nil, err
	}
	limit, err := parseLimit(r)
	if err != nil {
		return nil, err
	}
	f := store.ChangeFilter{Namespace: parseNamespace(r), UID: q.Get("uid"), Kinds: keys(kinds), OnlyStatus: q.Get("onlyStatus") == "true", Limit: limit + 1}
	if f.From, err = parseTime(r, "from"); err != nil {
		return nil, err
	}
	if f.To, err = parseTime(r, "to"); err != nil {
		return nil, err
	}
	if c := q.Get("cursor"); c != "" {
		var key string
		if f.BeforeTS, key, err = decodeCursor(c); err != nil {
			return nil, err
		}
		if f.BeforeSeq, err = strconv.ParseInt(key, 10, 64); err != nil {
			return nil, badRequest("cursor 가 올바르지 않다")
		}
	}
	rows, err := s.store.Changes(r.Context(), s.cl(r.Context()), f)
	if err != nil {
		return nil, err
	}
	var next *string
	if len(rows) > limit {
		rows = rows[:limit]
		c := encodeCursor(rows[limit-1].ObservedAt, strconv.FormatInt(rows[limit-1].Seq, 10))
		next = &c
	}
	uids := make([]string, len(rows))
	for i, c := range rows {
		uids[i] = c.UID
	}
	roots, err := s.rootsOf(r.Context(), uids)
	if err != nil {
		return nil, err
	}
	phases, err := s.changePhases(r.Context(), rows, roots)
	if err != nil {
		return nil, err
	}
	items := make([]changeItem, len(rows))
	for i, c := range rows {
		var prev *string
		if c.PrevStatus != nil {
			p := normStatus(*c.PrevStatus)
			prev = &p
		}
		items[i] = changeItem{ID: strconv.FormatInt(c.Seq, 10), ObservedAt: c.ObservedAt.UTC(), Change: c.Change,
			Resource: ResourceRef{UID: c.UID, Kind: c.Kind, Namespace: c.Namespace, Name: c.Name},
			Status:   normStatus(c.Status), Reason: c.Reason, PrevStatus: prev, Root: rootRef(roots, c.UID), Transient: phases[c.Seq] != "", Phase: phases[c.Seq]}
	}
	return map[string]any{"items": items, "nextCursor": next}, nil
}

type bucketItem struct {
	T        time.Time `json:"t"`
	Warnings int       `json:"warnings"`
	Events   int       `json:"events"`
	Changes  int       `json:"changes"`
	Bad      int       `json:"bad"`
}

func (s *Server) timeline(r *http.Request) (any, error) {
	now := s.now().UTC()
	from, err := parseTime(r, "from")
	if err != nil {
		return nil, err
	}
	to, err := parseTime(r, "to")
	if err != nil {
		return nil, err
	}
	if to.IsZero() || to.After(now) {
		to = now
	}
	if from.IsZero() {
		from = to.Add(-time.Hour)
	}
	if !from.Before(to) {
		return nil, badRequest("from 은 to 보다 앞서야 한다")
	}
	n := 120
	if v := r.URL.Query().Get("buckets"); v != "" {
		if n, err = strconv.Atoi(v); err != nil || n < 1 {
			return nil, badRequest("buckets 는 1 이상의 정수여야 한다: %q", v)
		}
		if n > 300 {
			n = 300
		}
	}
	// 칸 너비를 초 단위로 맞춘다 (최소 1초). 범위가 칸 수보다 짧으면 칸을 줄인다.
	width := to.Sub(from) / time.Duration(n)
	if width < time.Second {
		width = time.Second
	}
	width = width.Round(time.Second)
	n = int(to.Sub(from)/width) + 1
	end := from.Add(time.Duration(n) * width)
	rows, err := s.store.Timeline(r.Context(), s.cl(r.Context()), parseNamespace(r), from, end, n)
	if err != nil {
		return nil, err
	}
	buckets := make([]bucketItem, n)
	for i := range buckets {
		buckets[i].T = from.Add(time.Duration(i) * width)
	}
	for _, b := range rows {
		buckets[b.Index].Warnings, buckets[b.Index].Events = b.Warnings, b.Events
		buckets[b.Index].Changes, buckets[b.Index].Bad = b.Changes, b.Bad
	}
	// 나빠진 칸은 장애인 구간으로 센다: 배포 중 잠깐의 전환과, 문제가 이어지는 동안의 관측 수는 세지 않는다.
	ss, _, err := s.stretches(r.Context(), store.ProblemFilter{Namespace: parseNamespace(r), From: from, To: end})
	if err != nil {
		return nil, err
	}
	markBad(buckets, width, ss)
	return map[string]any{"from": from, "to": to, "bucketSeconds": int(width.Seconds()), "buckets": buckets}, nil
}

type clusterKey struct{}

// cl 은 요청이 고른 클러스터다. 고르지 않았으면 자기 클러스터.
func (s *Server) cl(ctx context.Context) string {
	if c, ok := ctx.Value(clusterKey{}).(string); ok && c != "" {
		return c
	}
	return s.cluster
}

// Clusters 는 등록한 다른 클러스터의 이름을 준다. nil 이면 자기 클러스터만 있다.
type Clusters func(ctx context.Context) ([]string, error)

// WithClusters 는 다른 클러스터도 고를 수 있게 한다.
func (s *Server) WithClusters(f Clusters) *Server {
	s.clusters = f
	return s
}

// pickCluster 는 ?cluster= 를 확인한다. 자기 클러스터가 아니면 등록돼 있어야 하고, 모든 클러스터를 볼 수 있는 사람(최고 관리자)만 고른다.
// 권한에는 아직 클러스터가 없어서, 다른 사람에게 다른 클러스터를 열면 같은 이름의 네임스페이스가 모두 열린다.
func (s *Server) pickCluster(ctx context.Context, want string) (string, error) {
	if want == "" || want == s.cluster {
		return s.cluster, nil
	}
	notFound := &apiError{http.StatusNotFound, "cluster_not_found", "없는 클러스터입니다"}
	if s.clusters == nil || !store.ScopeFrom(ctx).AllClusters() {
		return "", notFound
	}
	known, err := s.clusters(ctx)
	if err != nil {
		return "", err
	}
	if !slices.Contains(known, want) {
		return "", notFound
	}
	return want, nil
}
