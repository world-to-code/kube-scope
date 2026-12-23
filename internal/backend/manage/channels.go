package manage

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

var dnsLabel = regexp.MustCompile(`^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$`)

// Channels 는 채널 API 가 쓰는 저장소다.
type Channels interface {
	Channels(ctx context.Context, who store.Actor) ([]store.Channel, error)
	BotState(ctx context.Context) (store.BotState, error)
	CreateChannel(ctx context.Context, who store.Actor, unit, name, description string) (string, error)
	UpdateChannel(ctx context.Context, who store.Actor, id, name, description string, routes []store.ChannelRoute) error
	DeleteChannel(ctx context.Context, who store.Actor, id string) error
	Messages(ctx context.Context, who store.Actor, channel string, before int64, limit int, firing bool) ([]store.Message, error)
	MarkRead(ctx context.Context, who store.Actor, channel string, lastID int64) error
	CreateHook(ctx context.Context, who store.Actor, channel, name string, ttl time.Duration) (string, store.ChannelHook, error)
	Hooks(ctx context.Context, who store.Actor, channel string) ([]store.ChannelHook, error)
	RevokeHook(ctx context.Context, who store.Actor, id string) error
	HookFor(ctx context.Context, token string, now time.Time) (store.Hook, error)
	Deliver(ctx context.Context, items []store.Incoming) (int, error)
	Ask(ctx context.Context, who store.Actor, channel, thread, text string, about *store.About) (int64, error)
	AskHeld(ctx context.Context, who store.Actor, channel, thread, text string, about *store.About, outside []string) (int64, error)
	ChannelRoutesOf(ctx context.Context, channel string) ([]store.ChannelRoute, error)
	PreviewRoutes(ctx context.Context, who store.Actor, channel string, routes []store.ChannelRoute, days int) (store.RoutePreview, error)
	WidenQuestion(ctx context.Context, who store.Actor, channel string, id int64, wide bool) error
	TakeQuestions(ctx context.Context, h store.Hook, limit int) ([]store.Question, error)
	Act(ctx context.Context, who store.Actor, channel string, message int64, action string) error
	TakeActions(ctx context.Context, h store.Hook, limit int) ([]store.ActionRequest, error)
	AboutPod(ctx context.Context, who store.Actor, namespace, pod string, from, to time.Time, limit int) ([]store.PodMessage, error)
	Proposals(ctx context.Context, who store.Actor, cluster string, since time.Time, limit int) ([]store.Proposal, error)
	MayAsk(ctx context.Context, who store.Actor) (bool, error)
	RoomFor(ctx context.Context, cluster, uid string) (store.RoomTarget, error)
	Room(ctx context.Context, who store.Actor, t store.RoomTarget) (string, error)
	QuestionToken(ctx context.Context, user, namespace string, question int64, now time.Time) (string, error)
	NamespaceNames(ctx context.Context, cluster string) ([]string, error)
}

// ChannelRoutes 는 채널 엔드포인트를 단다. 화면용은 로그인 세션, /hooks/ 는 받는 토큰으로 들어온다.
func (s *Server) ChannelRoutes(mux *http.ServeMux, c Channels) {
	for pattern, h := range map[string]handler{
		"GET /api/v1/channels":                              s.channels(c),
		"POST /api/v1/channels":                             s.createChannel(c),
		"PUT /api/v1/channels/{id}":                         s.updateChannel(c),
		"POST /api/v1/channels/{id}/routes/preview":         s.previewRoutes(c),
		"DELETE /api/v1/channels/{id}":                      s.remove(c.DeleteChannel),
		"GET /api/v1/channels/{id}/messages":                s.messages(c),
		"POST /api/v1/channels/{id}/read":                   s.markRead(c),
		"POST /api/v1/channels/{id}/ask":                    s.ask(c),
		"POST /api/v1/channels/{id}/questions/{qid}/scope":  s.questionScope(c),
		"POST /api/v1/channels/{id}/messages/{message}/act": s.act(c),
		"GET /api/v1/channel-messages":                      s.aboutPod(c),
		"GET /api/v1/proposals":                             s.proposals(c),
		"GET /api/v1/rooms/access":                          s.roomAccess(c),
		"POST /api/v1/rooms/ask":                            s.roomAsk(c),
		"GET /api/v1/channels/{id}/hooks":                   s.hooks(c, true),
		"POST /api/v1/channels/{id}/hooks":                  s.createHook(c, true),
		"GET /api/v1/channel-hooks":                         s.hooks(c, false),
		"POST /api/v1/channel-hooks":                        s.createHook(c, false),
		"DELETE /api/v1/channel-hooks/{id}":                 s.remove(c.RevokeHook),
	} {
		mux.Handle(pattern, s.wrap(h))
	}
	mux.Handle("POST "+auth.HookPath+"alertmanager", s.hook(c, alertmanager))
	mux.Handle("POST "+auth.HookPath+"messages", s.hook(c, chatops))
	mux.Handle("GET "+auth.HookPath+"questions", s.questions(c))
}

func list[T any](items []T, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []T{}
	}
	return map[string]any{"items": items}, nil
}

func (s *Server) createChannel(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Unit, Name, Description string }
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		id, err := c.CreateChannel(r.Context(), who, in.Unit, in.Name, in.Description)
		if err != nil {
			return nil, err
		}
		return map[string]string{"id": id}, nil
	}
}

func (s *Server) updateChannel(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct {
			Name, Description string
			Routes            []store.ChannelRoute
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return nil, c.UpdateChannel(r.Context(), who, r.PathValue("id"), in.Name, in.Description, in.Routes)
	}
}

// previewRoutes 는 저장 전에 연결 조건을 지난 7일의 글에 대어 본 수를 준다.
func (s *Server) previewRoutes(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Routes []store.ChannelRoute }
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		return c.PreviewRoutes(r.Context(), who, r.PathValue("id"), in.Routes, 7)
	}
}

func (s *Server) messages(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		q := r.URL.Query()
		var before int64
		if v := q.Get("before"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n < 0 {
				return nil, access.ErrInvalid
			}
			before = n
		}
		const page = 100
		items, err := c.Messages(r.Context(), who, r.PathValue("id"), before, page+1, q.Get("firing") == "true")
		if err != nil {
			return nil, err
		}
		var next int64
		if len(items) > page {
			items = items[:page]
			next = items[page-1].ID
		}
		if items == nil {
			items = []store.Message{}
		}
		return map[string]any{"items": items, "next": next}, nil
	}
}

// aboutPod 는 파드 하나를 가리키는 알림·챗봇 글이다 (볼 수 있는 채널에서). 격리된 파드의 경과를 그릴 때 쓴다.
func (s *Server) aboutPod(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		q := r.URL.Query()
		ns, pod := q.Get("namespace"), q.Get("pod")
		if !dnsLabel.MatchString(ns) || !dnsLabel.MatchString(pod) {
			return nil, access.ErrInvalid
		}
		from, err1 := time.Parse(time.RFC3339, q.Get("from"))
		to, err2 := time.Parse(time.RFC3339, q.Get("to"))
		if err1 != nil || err2 != nil || !from.Before(to) || to.Sub(from) > 8*24*time.Hour {
			return nil, access.ErrInvalid
		}
		return list(c.AboutPod(r.Context(), who, ns, pod, from, to, 50))
	}
}

// proposals 는 볼 수 있는 채널의 제안 글(정책 제안 등)을 번호마다 하나씩, 최근 days 일(기본 90, 최대 365).
func (s *Server) proposals(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		days := 90
		if v := r.URL.Query().Get("days"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 || n > 365 {
				return nil, access.ErrInvalid
			}
			days = n
		}
		return list(c.Proposals(r.Context(), who, s.Cluster, time.Now().AddDate(0, 0, -days), 100))
	}
}

func (s *Server) markRead(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ LastID int64 }
		if err := decode(r, &in); err != nil || in.LastID < 0 {
			return nil, access.ErrInvalid
		}
		return nil, c.MarkRead(r.Context(), who, r.PathValue("id"), in.LastID)
	}
}

func (s *Server) ask(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct {
			Thread, Text string
			About        *store.About
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		outside := s.outsideOf(r.Context(), c, who, r.PathValue("id"), in.Text)
		id, err := c.AskHeld(r.Context(), who, r.PathValue("id"), in.Thread, in.Text, in.About, outside)
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": id, "outside": outside}, nil
	}
}

// channelLimit 은 네임스페이스에 묶인 채널의 네임스페이스들이다. 묶이지 않았거나 알 수 없으면 bound=false.
func (s *Server) channelLimit(ctx context.Context, c Channels, channel string, names []string) ([]string, bool) {
	if channel == "" || channel == store.UnsortedChannel {
		return nil, false
	}
	routes, err := c.ChannelRoutesOf(ctx, channel)
	if err != nil {
		s.log.Warn("채널 연결 조건을 읽지 못했다", "channel", channel, "error", err)
		return nil, false
	}
	return store.ChannelNamespaces(routes, names)
}

// nsWord 는 글 속의 네임스페이스 이름 자리다 (앞뒤가 이름 글자가 아니어야 한다).
var nsWord = regexp.MustCompile(`[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?`)

// outsideOf 는 질문 글에 낱말로 나온 네임스페이스 가운데, 네임스페이스에 묶인 채널의 밖이면서 묻는 사람이 볼 수 있는 것이다.
// 있으면 그 질문은 묻는 사람이 고를 때까지 챗봇에 넘기지 않는다. 볼 수 없는 곳은 넓혀도 못 보므로 묻지 않는다.
func (s *Server) outsideOf(ctx context.Context, c Channels, who store.Actor, channel, text string) []string {
	if s.Scopes == nil {
		return nil
	}
	names, err := c.NamespaceNames(ctx, s.Cluster)
	if err != nil {
		return nil
	}
	limit, bound := s.channelLimit(ctx, c, channel, names)
	if !bound {
		return nil
	}
	var mentioned []string
	for _, w := range nsWord.FindAllString(strings.ToLower(text), -1) {
		if slices.Contains(names, w) && !slices.Contains(limit, w) && !slices.Contains(mentioned, w) {
			mentioned = append(mentioned, w)
		}
	}
	if len(mentioned) == 0 {
		return nil
	}
	sc, err := s.Scopes.ScopeFor(ctx, who.ID, "")
	if err != nil {
		return nil
	}
	var out []string
	for _, ns := range mentioned {
		if sc.Sees(store.View, "Pod", ns, "") {
			out = append(out, ns)
		}
	}
	return out
}

// questionScope 는 확인을 기다리는 질문을 넘긴다: wide 면 내 권한으로, 아니면 채널 안에서만.
func (s *Server) questionScope(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Wide bool }
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		id, err := strconv.ParseInt(r.PathValue("qid"), 10, 64)
		if err != nil || id <= 0 {
			return nil, access.ErrInvalid
		}
		if err := c.WidenQuestion(r.Context(), who, r.PathValue("id"), id, in.Wide); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, access.ErrNotFound
			}
			return nil, err
		}
		return nil, nil
	}
}

func (s *Server) roomAccess(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		ok, err := c.MayAsk(r.Context(), who)
		return map[string]bool{"canAsk": ok && s.Scopes != nil}, err
	}
}

// roomAsk 는 보고 있던 리소스에 대해 묻는다. 그 리소스의 그래프(맨 위 소유자)마다 묻는 사람만 보는 질문방이 저절로 생기고,
// 같은 그래프면 그 방을 다시 쓴다. 리소스는 묻는 사람이 볼 수 있어야 한다.
func (s *Server) roomAsk(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct {
			Text  string
			About *store.About
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		if in.About == nil || s.Scopes == nil {
			return nil, access.ErrInvalid
		}
		sc, err := s.Scopes.ScopeFor(r.Context(), who.ID, "")
		if err != nil {
			return nil, err
		}
		target, err := c.RoomFor(store.WithScope(r.Context(), sc), s.Cluster, in.About.UID)
		if errors.Is(err, store.ErrNotFound) {
			return nil, access.ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		room, err := c.Room(r.Context(), who, target)
		if err != nil {
			return nil, err
		}
		id, err := c.Ask(r.Context(), who, room, "", in.Text, in.About)
		if err != nil {
			return nil, err
		}
		return map[string]any{"channel": room, "id": id}, nil
	}
}

// delegate 는 챗봇이 이 질문에 답하는 동안 쓸 권한을 붙인다: 묻는 사람 이름의 짧은 토큰과, 다른 도구에서 지킬 범위.
// 무엇이든 실패하면 빈 범위만 붙인다 (챗봇은 묻는 사람의 권한을 넘어서 읽지 않는다).
// 질문방은 그 네임스페이스, 네임스페이스에 묶인 채널은 그 채널의 네임스페이스들로 줄인다 (묻는 사람이 넓히기를 고른 질문은 빼고).
func (s *Server) delegate(ctx context.Context, c Channels, q *store.Question) {
	empty := store.AgentScope{Namespaces: []string{}, Logs: []string{}, Metrics: []string{}, Limit: q.Namespace}
	q.Scope = &empty
	if s.Scopes == nil || q.User == "" {
		return
	}
	names, err := c.NamespaceNames(ctx, s.Cluster)
	if err != nil {
		s.log.Warn("네임스페이스를 읽지 못했다", "question", q.ID, "error", err)
		return
	}
	limit := q.Namespace
	if limit == "" && !q.Wide {
		if only, bound := s.channelLimit(ctx, c, q.Channel, names); bound {
			if len(only) == 0 {
				return // 채널이 가리키는 네임스페이스가 지금 클러스터에 없다: 아무것도 보지 않는다
			}
			limit = strings.Join(only, ",")
			empty.Limit = limit
		}
	}
	sc, err := s.Scopes.ScopeFor(ctx, q.User, limit)
	if err != nil {
		s.log.Warn("질문한 사람의 범위를 정하지 못했다", "question", q.ID, "error", err)
		return
	}
	token, err := c.QuestionToken(ctx, q.User, limit, q.ID, time.Now())
	if err != nil {
		s.log.Warn("질문 토큰을 만들지 못했다", "question", q.ID, "error", err)
		return
	}
	scope := store.NewAgentScope(sc, names, limit)
	q.Scope, q.Token = &scope, token
}

func (s *Server) act(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Action string }
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		message, err := strconv.ParseInt(r.PathValue("message"), 10, 64)
		if err != nil || message <= 0 || in.Action == "" {
			return nil, access.ErrInvalid
		}
		return nil, c.Act(r.Context(), who, r.PathValue("id"), message, in.Action)
	}
}

func (s *Server) hooks(c Channels, scoped bool) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		channel := ""
		if scoped {
			channel = r.PathValue("id")
		}
		return list(c.Hooks(r.Context(), who, channel))
	}
}

func (s *Server) createHook(c Channels, scoped bool) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct {
			Name string
			Days int
		}
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		channel := ""
		if scoped {
			channel = r.PathValue("id")
		}
		token, info, err := c.CreateHook(r.Context(), who, channel, in.Name, time.Duration(in.Days)*24*time.Hour)
		if err != nil {
			return nil, err
		}
		return map[string]any{"token": token, "info": info}, nil
	}
}

// ── 받기 ─────────────────────────────────────────────────────────────────────

const hookBodyMax = 1 << 20

type parser func(raw []byte) ([]store.Incoming, error)

// hookStore 는 받는 토큰을 확인하는 저장소다.
type hookStore interface {
	HookFor(ctx context.Context, token string, now time.Time) (store.Hook, error)
}

// hookFor 는 받는 토큰을 확인한다. 실패하면 답을 쓰고 false.
func (s *Server) hookFor(ctx context.Context, w http.ResponseWriter, r *http.Request, c hookStore) (store.Hook, bool) {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		reply(w, http.StatusUnauthorized, problem("unauthenticated", "받는 토큰이 필요합니다"))
		return store.Hook{}, false
	}
	h, err := c.HookFor(ctx, strings.TrimSpace(token), time.Now())
	if errors.Is(err, store.ErrNotFound) {
		reply(w, http.StatusUnauthorized, problem("unauthenticated", "토큰이 없거나 만료됐습니다"))
		return store.Hook{}, false
	}
	if err != nil {
		s.log.Error("받는 토큰 확인 실패", "error", err)
		reply(w, http.StatusServiceUnavailable, problem("unavailable", "토큰을 확인하지 못했습니다"))
		return store.Hook{}, false
	}
	return h, true
}

// hook 은 받는 토큰으로 글을 받는다. 채널에 묶인 토큰이면 연결 조건 대신 그 채널에만 넣는다.
// 질문에 대한 답(reply_to)은 채널에 묶이지 않은 토큰만 넣는다 (질문을 가져가는 쪽과 같은 토큰).
func (s *Server) hook(c Channels, parse parser) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		h, ok := s.hookFor(ctx, w, r, c)
		if !ok {
			return
		}
		raw, err := io.ReadAll(io.LimitReader(r.Body, hookBodyMax+1))
		if err != nil || len(raw) > hookBodyMax {
			reply(w, http.StatusRequestEntityTooLarge, problem("too_large", "너무 큽니다"))
			return
		}
		items, err := parse(raw)
		if err != nil {
			reply(w, http.StatusBadRequest, problem("bad_request", "형식이 맞지 않습니다"))
			return
		}
		for i := range items {
			if h.Channel != "" { // 버튼·답·고치기는 챗봇(조건 토큰)만
				items[i].Channel = h.Channel
				items[i].ReplyTo = 0
				items[i].Actions, items[i].Origin, items[i].UpdateOnly, items[i].Parent = nil, nil, false, ""
				if items[i].Kind == "bot" {
					items[i].Fingerprint = ""
				}
			}
		}
		n, err := c.Deliver(ctx, items)
		if err != nil {
			s.log.Error("채널에 넣기 실패", "hook", h.ID, "error", err)
			reply(w, http.StatusServiceUnavailable, problem("unavailable", "저장하지 못했습니다"))
			return
		}
		reply(w, http.StatusOK, map[string]int{"delivered": n})
	})
}

// questionsWaitMax 는 질문을 기다리는 가장 긴 시간이다 (서버의 응답 쓰기 제한 30초보다 짧게).
const questionsWaitMax = 20 * time.Second

// questions 는 챗봇(chat-gateway)이 채널의 질문과 눌린 버튼을 가져간다. 둘 다 없으면 wait 초(최대 20)까지 기다렸다가 빈 목록을 준다.
func (s *Server) questions(c Channels) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		wait := time.Duration(0)
		if v := r.URL.Query().Get("wait"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 0 {
				reply(w, http.StatusBadRequest, problem("bad_request", "wait 는 초"))
				return
			}
			wait = min(time.Duration(n)*time.Second, questionsWaitMax)
		}
		ctx, cancel := context.WithTimeout(r.Context(), wait+10*time.Second)
		defer cancel()
		h, ok := s.hookFor(ctx, w, r, c)
		if !ok {
			return
		}
		deadline := time.Now().Add(wait)
		for {
			items, err := c.TakeQuestions(ctx, h, 5)
			var acts []store.ActionRequest
			if err == nil {
				acts, err = c.TakeActions(ctx, h, 5)
			}
			if errors.Is(err, access.ErrDenied) {
				reply(w, http.StatusForbidden, problem("forbidden", "채널에 묶인 토큰으로는 질문을 가져갈 수 없습니다"))
				return
			}
			if err != nil {
				s.log.Error("질문 가져가기 실패", "hook", h.ID, "error", err)
				reply(w, http.StatusServiceUnavailable, problem("unavailable", "질문을 읽지 못했습니다"))
				return
			}
			if len(items) > 0 || len(acts) > 0 || !time.Now().Before(deadline) {
				for i := range items {
					s.delegate(ctx, c, &items[i])
				}
				if items == nil {
					items = []store.Question{}
				}
				if acts == nil {
					acts = []store.ActionRequest{}
				}
				reply(w, http.StatusOK, map[string]any{"items": items, "actions": acts})
				return
			}
			select {
			case <-ctx.Done():
				reply(w, http.StatusOK, map[string]any{"items": []store.Question{}, "actions": []store.ActionRequest{}})
				return
			case <-time.After(time.Second):
			}
		}
	})
}

// alertmanager 는 Alertmanager webhook (version 4) 을 읽는다. annotations 는 summary, description, runbook_url 만 쓴다.
func alertmanager(raw []byte) ([]store.Incoming, error) {
	var in struct {
		Version string `json:"version"`
		Alerts  []struct {
			Status      string            `json:"status"`
			Labels      map[string]string `json:"labels"`
			Annotations map[string]string `json:"annotations"`
			StartsAt    time.Time         `json:"startsAt"`
			EndsAt      time.Time         `json:"endsAt"`
			Fingerprint string            `json:"fingerprint"`
		} `json:"alerts"`
	}
	if err := json.Unmarshal(raw, &in); err != nil || len(in.Alerts) == 0 || len(in.Alerts) > 1000 {
		return nil, access.ErrInvalid
	}
	out := make([]store.Incoming, 0, len(in.Alerts))
	for _, a := range in.Alerts {
		if a.Fingerprint == "" || (a.Status != "firing" && a.Status != "resolved") {
			return nil, access.ErrInvalid
		}
		title := a.Labels["alertname"]
		if s := a.Annotations["summary"]; s != "" {
			title = s
		}
		item := store.Incoming{
			Source: "alertmanager", Kind: "alert", Fingerprint: a.Fingerprint, Status: a.Status,
			Severity: a.Labels["severity"], Title: title, Body: a.Annotations["description"], Labels: a.Labels,
		}
		if u := a.Annotations["runbook_url"]; u != "" {
			item.Links = []store.Link{{Label: "런북", URL: u}}
		}
		if !a.StartsAt.IsZero() {
			t := a.StartsAt
			item.StartsAt = &t
		}
		if a.Status == "resolved" && !a.EndsAt.IsZero() {
			t := a.EndsAt
			item.EndsAt = &t
		}
		out = append(out, item)
	}
	return out, nil
}

// chatops 는 챗봇(kube-chatops)이 보내는 글이다: 조사 결과, 선조치 알림, 질문에 대한 답(reply_to, key).
func chatops(raw []byte) ([]store.Incoming, error) {
	var in struct {
		Kind    string `json:"kind"` // bot | answer
		ReplyTo int64  `json:"reply_to"`
		Key     string `json:"key"` // 같은 key 면 한 줄을 고친다 (답: 같은 질문 안, 챗봇 글: Slack 글 하나)
		// 챗봇 글의 버튼과 원래 Slack 글, 고치기만 (조건 토큰만 쓴다)
		Actions    []store.BotAction `json:"actions"`
		Origin     json.RawMessage   `json:"origin"`
		UpdateOnly bool              `json:"update_only"`
		// Parent 는 챗봇 글의 스레드 답글일 때 위 글의 key (Slack 스레드)
		Parent   string            `json:"parent"`
		Thread   string            `json:"thread"`
		Severity string            `json:"severity"`
		Title    string            `json:"title"`
		Text     string            `json:"text"`
		Labels   map[string]string `json:"labels"`
		Links    []store.Link      `json:"links"`
		// Run 은 질문에 대한 마지막 답에만: 챗봇이 이 답을 위해 한 일 (비용, 호출, 시간, 도구). 감사 기록에 남긴다.
		Run json.RawMessage `json:"run"`
	}
	d := json.NewDecoder(strings.NewReader(string(raw)))
	d.DisallowUnknownFields()
	if err := d.Decode(&in); err != nil || strings.TrimSpace(in.Title) == "" {
		return nil, access.ErrInvalid
	}
	if in.Kind == "" {
		in.Kind = "bot"
	}
	if in.Kind != "bot" && in.Kind != "answer" || in.ReplyTo < 0 || len(in.Key) > 100 || len(in.Parent) > 100 {
		return nil, access.ErrInvalid
	}
	if in.Parent != "" && (in.Kind != "bot" || in.Key == "" || in.ReplyTo != 0 || in.UpdateOnly) {
		return nil, access.ErrInvalid
	}
	item := store.Incoming{Source: "chatops", Kind: in.Kind, Thread: in.Thread, Severity: in.Severity, Title: in.Title, Body: in.Text, Labels: in.Labels, Links: in.Links,
		Fingerprint: in.Key, Parent: in.Parent, Actions: in.Actions, Origin: in.Origin, UpdateOnly: in.UpdateOnly}
	if in.ReplyTo > 0 {
		item.Kind, item.ReplyTo, item.Actions, item.Origin, item.UpdateOnly = "answer", in.ReplyTo, nil, nil, false
		if len(in.Run) > 0 && string(in.Run) != "null" {
			run, err := store.ParseRun(in.Run)
			if err != nil {
				return nil, access.ErrInvalid
			}
			item.Run = run
		}
	} else if in.Kind != "bot" {
		item.Fingerprint, item.Actions, item.Origin, item.UpdateOnly = "", nil, nil, false
	}
	return []store.Incoming{item}, nil
}

// channels 는 볼 수 있는 채널과 챗봇 연결 상태다. 챗봇 상태를 읽지 못해도 채널은 보인다 (bot 이 빈다).
func (s *Server) channels(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		items, err := c.Channels(r.Context(), who)
		if err != nil {
			return nil, err
		}
		if items == nil {
			items = []store.Channel{}
		}
		out := map[string]any{"items": items}
		if bot, err := c.BotState(r.Context()); err != nil {
			s.log.Warn("챗봇 상태를 읽지 못함", "error", err)
		} else {
			out["bot"] = bot
		}
		return out, nil
	}
}
