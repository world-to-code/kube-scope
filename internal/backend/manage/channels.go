package manage

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Channels 는 채널 API 가 쓰는 저장소다.
type Channels interface {
	Channels(ctx context.Context, who store.Actor) ([]store.Channel, error)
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
}

// ChannelRoutes 는 채널 엔드포인트를 단다. 화면용은 로그인 세션, /hooks/ 는 받는 토큰으로 들어온다.
func (s *Server) ChannelRoutes(mux *http.ServeMux, c Channels) {
	for pattern, h := range map[string]handler{
		"GET /api/v1/channels":               func(r *http.Request, who store.Actor) (any, error) { return list(c.Channels(r.Context(), who)) },
		"POST /api/v1/channels":              s.createChannel(c),
		"PUT /api/v1/channels/{id}":          s.updateChannel(c),
		"DELETE /api/v1/channels/{id}":       s.remove(c.DeleteChannel),
		"GET /api/v1/channels/{id}/messages": s.messages(c),
		"POST /api/v1/channels/{id}/read":    s.markRead(c),
		"GET /api/v1/channels/{id}/hooks":    s.hooks(c, true),
		"POST /api/v1/channels/{id}/hooks":   s.createHook(c, true),
		"GET /api/v1/channel-hooks":          s.hooks(c, false),
		"POST /api/v1/channel-hooks":         s.createHook(c, false),
		"DELETE /api/v1/channel-hooks/{id}":  s.remove(c.RevokeHook),
	} {
		mux.Handle(pattern, s.wrap(h))
	}
	mux.Handle("POST "+auth.HookPath+"alertmanager", s.hook(c, alertmanager))
	mux.Handle("POST "+auth.HookPath+"messages", s.hook(c, chatops))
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

func (s *Server) markRead(c Channels) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ LastID int64 }
		if err := decode(r, &in); err != nil || in.LastID < 0 {
			return nil, access.ErrInvalid
		}
		return nil, c.MarkRead(r.Context(), who, r.PathValue("id"), in.LastID)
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

// hook 은 받는 토큰으로 글을 받는다. 채널에 묶인 토큰이면 연결 조건 대신 그 채널에만 넣는다.
func (s *Server) hook(c Channels, parse parser) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok {
			reply(w, http.StatusUnauthorized, problem("unauthenticated", "받는 토큰이 필요합니다"))
			return
		}
		h, err := c.HookFor(ctx, strings.TrimSpace(token), time.Now())
		if errors.Is(err, store.ErrNotFound) {
			reply(w, http.StatusUnauthorized, problem("unauthenticated", "토큰이 없거나 만료됐습니다"))
			return
		}
		if err != nil {
			s.log.Error("받는 토큰 확인 실패", "error", err)
			reply(w, http.StatusServiceUnavailable, problem("unavailable", "토큰을 확인하지 못했습니다"))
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
			if h.Channel != "" {
				items[i].Channel = h.Channel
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

// chatops 는 챗봇(kube-chatops)이 보내는 글이다: 조사 결과, 선조치 알림, 답.
func chatops(raw []byte) ([]store.Incoming, error) {
	var in struct {
		Kind     string            `json:"kind"` // bot | answer
		Thread   string            `json:"thread"`
		Severity string            `json:"severity"`
		Title    string            `json:"title"`
		Text     string            `json:"text"`
		Labels   map[string]string `json:"labels"`
		Links    []store.Link      `json:"links"`
	}
	d := json.NewDecoder(strings.NewReader(string(raw)))
	d.DisallowUnknownFields()
	if err := d.Decode(&in); err != nil || strings.TrimSpace(in.Title) == "" {
		return nil, access.ErrInvalid
	}
	if in.Kind == "" {
		in.Kind = "bot"
	}
	if in.Kind != "bot" && in.Kind != "answer" {
		return nil, access.ErrInvalid
	}
	return []store.Incoming{{Source: "chatops", Kind: in.Kind, Thread: in.Thread, Severity: in.Severity, Title: in.Title, Body: in.Text, Labels: in.Labels, Links: in.Links}}, nil
}
