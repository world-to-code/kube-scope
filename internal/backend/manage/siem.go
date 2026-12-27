package manage

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// SIEM 은 보안 관제의 저장소다 (store.Store).
type SIEM interface {
	SIEMAlerts(ctx context.Context, f store.AlertFilter) ([]store.SIEMAlert, error)
	SIEMAlertDetail(ctx context.Context, id int64) (store.SIEMAlert, []store.SecurityEvent, error)
	SIEMAlertPosts(ctx context.Context, id int64) ([]store.AlertPost, error)
	SetSIEMAlert(ctx context.Context, who store.Actor, id int64, status, note string) (store.SIEMAlert, error)
	SecurityEvents(ctx context.Context, f store.SecurityFilter) ([]store.SecurityEvent, error)
	SIEMRules(ctx context.Context) ([]store.RuleState, error)
	SIEMSummaryCounts(ctx context.Context) (store.SIEMSummary, error)
	SetSIEMRule(ctx context.Context, who store.Actor, id string, u store.RuleUpdate) error
	CreateSIEMRule(ctx context.Context, who store.Actor, d store.RuleDef, l store.RuleLimits) (string, error)
	DeleteSIEMRule(ctx context.Context, who store.Actor, id string) error
	PreviewSIEMRule(ctx context.Context, d store.RuleDef, l store.RuleLimits) (store.RulePreview, error)
	SIEMRuleFields(ctx context.Context) (store.RuleFields, error)
	SIEMSettingsWith(ctx context.Context, def string) (store.SIEMSettings, error)
	SetSIEMNotifyMin(ctx context.Context, who store.Actor, min string) error
	Deliver(ctx context.Context, items []store.Incoming) (int, error)
}

const siemPage = 100

var (
	severities = []string{"", "info", "low", "medium", "high", "critical"}
	siemSrc    = []string{"", "kubescope", "k8s-audit", "k8s-event"}
	categories = []string{"", "auth", "access", "read", "change", "exec", "runtime"}
	outcomes   = []string{"", "allowed", "denied", "failed"}
)

func plain(v string, max int) bool {
	return len(v) <= max && utf8.ValidString(v) && !strings.ContainsRune(v, 0)
}

// topOnly 는 맨 위 영역에서 p 를 받은 사람(과 최고 관리자)만 부를 수 있는 핸들러로 감싼다.
func (s *Server) topOnly(p access.Permission, h handler) http.Handler {
	return s.wrap(func(r *http.Request, who store.Actor) (any, error) {
		if err := s.needTop(r, who, p); err != nil {
			return nil, err
		}
		return h(r, who)
	})
}

// siemRoutes 는 보안 관제 엔드포인트를 단다 (Routes 가 SIEM 이 있을 때 부른다). 경보·이벤트·규칙마다 siem.* 권한이 있어야 한다.
func (s *Server) siemRoutes(mux *http.ServeMux, c SIEM) {
	notFound := func(err error) error {
		if errors.Is(err, store.ErrNotFound) {
			return access.ErrNotFound
		}
		return err
	}
	mux.Handle("GET /api/v1/siem/alerts", s.topOnly(access.SIEMAlertView, func(r *http.Request, _ store.Actor) (any, error) {
		q := r.URL.Query()
		f := store.AlertFilter{Status: q.Get("status"), Severity: q.Get("severity"), Limit: siemPage + 1}
		if !slices.Contains([]string{"", "active", "open", "ack", "closed"}, f.Status) || !slices.Contains(severities, f.Severity) {
			return nil, access.ErrInvalid
		}
		if v := q.Get("before"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n <= 0 {
				return nil, access.ErrInvalid
			}
			f.Before = n
		}
		items, err := c.SIEMAlerts(r.Context(), f)
		if err != nil {
			return nil, err
		}
		var next int64
		if len(items) > siemPage {
			items = items[:siemPage]
			next = items[siemPage-1].ID
		}
		return map[string]any{"items": items, "next": next}, nil
	}))
	mux.Handle("GET /api/v1/siem/alerts/{id}", s.topOnly(access.SIEMAlertView, func(r *http.Request, _ store.Actor) (any, error) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || id <= 0 {
			return nil, access.ErrNotFound
		}
		a, ev, err := c.SIEMAlertDetail(r.Context(), id)
		if err != nil {
			return nil, notFound(err)
		}
		posts, err := c.SIEMAlertPosts(r.Context(), id)
		if err != nil {
			return nil, err
		}
		return map[string]any{"alert": a, "events": ev, "posts": posts}, nil
	}))
	mux.Handle("POST /api/v1/siem/alerts/{id}", s.topOnly(access.SIEMAlertManage, func(r *http.Request, who store.Actor) (any, error) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || id <= 0 {
			return nil, access.ErrNotFound
		}
		var in struct {
			Status string `json:"status"`
			Note   string `json:"note"`
		}
		if err := decode(r, &in); err != nil || !slices.Contains([]string{"open", "ack", "closed"}, in.Status) || !plain(in.Note, 2000) {
			return nil, access.ErrInvalid
		}
		a, err := c.SetSIEMAlert(r.Context(), who, id, in.Status, in.Note)
		if err != nil {
			return nil, notFound(err)
		}
		if a.Status == "closed" {
			// 채널의 경보 줄을 "해결됨" 으로 바꾼다. 보내지 못해도 닫은 것은 그대로다.
			in := store.SIEMIncoming(store.SIEMNotice{ID: a.ID, Rule: a.Rule, Title: a.Title, Severity: a.Severity, Actor: a.Actor, Count: a.Count, Resolved: true}, s.PublicURL)
			if _, err := c.Deliver(context.WithoutCancel(r.Context()), []store.Incoming{in}); err != nil {
				s.log.Warn("경보 해결 알림 실패", "id", a.ID, "error", err)
			}
		}
		return a, nil
	}))
	mux.Handle("GET /api/v1/siem/events", s.topOnly(access.SIEMEventView, func(r *http.Request, _ store.Actor) (any, error) {
		q := r.URL.Query()
		f := store.SecurityFilter{Query: q.Get("q"), Actor: q.Get("actor"), Namespace: q.Get("namespace"), Source: q.Get("source"),
			Category: q.Get("category"), Outcome: q.Get("outcome"), Severity: q.Get("severity"), Limit: siemPage + 1}
		if !plain(f.Query, 200) || !plain(f.Actor, 300) || !plain(f.Namespace, 253) || !slices.Contains(siemSrc, f.Source) ||
			!slices.Contains(categories, f.Category) || !slices.Contains(outcomes, f.Outcome) || !slices.Contains(severities, f.Severity) {
			return nil, access.ErrInvalid
		}
		if v := q.Get("before"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n <= 0 {
				return nil, access.ErrInvalid
			}
			f.Before = n
		}
		for name, at := range map[string]*time.Time{"from": &f.From, "to": &f.To} {
			if v := q.Get(name); v != "" {
				t, err := time.Parse(time.RFC3339, v)
				if err != nil {
					return nil, access.ErrInvalid
				}
				*at = t
			}
		}
		items, err := c.SecurityEvents(r.Context(), f)
		if err != nil {
			return nil, err
		}
		var next int64
		if len(items) > siemPage {
			items = items[:siemPage]
			next = items[siemPage-1].Seq
		}
		return map[string]any{"items": items, "next": next}, nil
	}))
	mux.Handle("GET /api/v1/siem/summary", s.topOnly(access.SIEMAlertView, func(r *http.Request, _ store.Actor) (any, error) {
		return c.SIEMSummaryCounts(r.Context())
	}))
	mux.Handle("GET /api/v1/siem/rules", s.topOnly(access.SIEMAlertView, func(r *http.Request, _ store.Actor) (any, error) {
		rules, err := c.SIEMRules(r.Context())
		if err != nil {
			return nil, err
		}
		return map[string]any{"items": rules}, nil
	}))
	// 규칙 입력: 조건(def)과 기준(threshold, windowSeconds, severity)
	type ruleIn struct {
		store.RuleDef
		store.RuleLimits
	}
	invalid := func(err error) error {
		switch {
		case errors.Is(err, store.ErrInvalidRule):
			return access.ErrInvalid
		case errors.Is(err, store.ErrTooMany):
			return &clientError{http.StatusConflict, "too_many", "규칙은 50개까지 만들 수 있습니다. 쓰지 않는 규칙을 지우세요"}
		}
		return notFound(err)
	}
	mux.Handle("POST /api/v1/siem/rules", s.topOnly(access.SIEMRuleManage, func(r *http.Request, who store.Actor) (any, error) {
		var in ruleIn
		if err := decode(r, &in); err != nil {
			return nil, access.ErrInvalid
		}
		id, err := c.CreateSIEMRule(r.Context(), who, in.RuleDef, in.RuleLimits)
		if err != nil {
			return nil, invalid(err)
		}
		return map[string]any{"id": id}, nil
	}))
	mux.Handle("GET /api/v1/siem/settings", s.topOnly(access.SIEMAlertView, func(r *http.Request, _ store.Actor) (any, error) {
		return c.SIEMSettingsWith(r.Context(), cmp.Or(s.SIEMNotify, "medium"))
	}))
	mux.Handle("POST /api/v1/siem/settings", s.topOnly(access.SIEMRuleManage, func(r *http.Request, who store.Actor) (any, error) {
		var in struct {
			NotifyMin *string `json:"notifyMin"`
		}
		if err := decode(r, &in); err != nil || in.NotifyMin == nil {
			return nil, access.ErrInvalid
		}
		if err := c.SetSIEMNotifyMin(r.Context(), who, *in.NotifyMin); err != nil {
			return nil, invalid(err)
		}
		return c.SIEMSettingsWith(r.Context(), cmp.Or(s.SIEMNotify, "medium"))
	}))
	mux.Handle("GET /api/v1/siem/rules/fields", s.topOnly(access.SIEMRuleManage, func(r *http.Request, _ store.Actor) (any, error) {
		return c.SIEMRuleFields(r.Context())
	}))
	mux.Handle("POST /api/v1/siem/rules/preview", s.topOnly(access.SIEMRuleManage, func(r *http.Request, _ store.Actor) (any, error) {
		var in ruleIn
		if err := decode(r, &in); err != nil {
			return nil, access.ErrInvalid
		}
		p, err := c.PreviewSIEMRule(r.Context(), in.RuleDef, in.RuleLimits)
		if err != nil {
			return nil, invalid(err)
		}
		return p, nil
	}))
	mux.Handle("POST /api/v1/siem/rules/{id}", s.topOnly(access.SIEMRuleManage, func(r *http.Request, who store.Actor) (any, error) {
		var in struct {
			Enabled *bool             `json:"enabled"`
			Limits  *store.RuleLimits `json:"limits"`
			Def     *store.RuleDef    `json:"def"`
			Reset   bool              `json:"reset"`
		}
		if err := decode(r, &in); err != nil || in.Enabled == nil && in.Limits == nil && in.Def == nil && !in.Reset {
			return nil, access.ErrInvalid
		}
		u := store.RuleUpdate{Enabled: in.Enabled, Limits: in.Limits, Def: in.Def, Reset: in.Reset}
		if err := c.SetSIEMRule(r.Context(), who, r.PathValue("id"), u); err != nil {
			return nil, invalid(err)
		}
		return map[string]any{"id": r.PathValue("id")}, nil
	}))
	mux.Handle("DELETE /api/v1/siem/rules/{id}", s.topOnly(access.SIEMRuleManage, func(r *http.Request, who store.Actor) (any, error) {
		if err := c.DeleteSIEMRule(r.Context(), who, r.PathValue("id")); err != nil {
			return nil, invalid(err)
		}
		return map[string]any{"id": r.PathValue("id")}, nil
	}))
}
