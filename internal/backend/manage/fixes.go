package manage

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// fixHookBodyMax 는 수정안 하나의 본문 한도다 (diff 64KiB 와 기록을 담는다).
const fixHookBodyMax = 256 << 10

// Fixes 는 수정안을 저장하고 보여 준다.
type Fixes interface {
	hookStore
	SaveFix(ctx context.Context, h store.Hook, f store.FixIncoming) error
	Fixes(ctx context.Context, who store.Actor, filter store.FixFilter) ([]store.Fix, error)
	FixDetail(ctx context.Context, who store.Actor, id string) (store.Fix, error)
}

// FixRoutes 는 수정안 엔드포인트를 단다. 화면용은 로그인 세션, /hooks/fixes 는 채널에 묶이지 않은 받는 토큰(챗봇)으로 들어온다.
func (s *Server) FixRoutes(mux *http.ServeMux, c Fixes) {
	mux.Handle("GET /api/v1/fixes", s.wrap(func(r *http.Request, who store.Actor) (any, error) {
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		return list(c.Fixes(r.Context(), who, store.FixFilter{Namespace: q.Get("namespace"), Kind: q.Get("kind"), Name: q.Get("name"), Open: q.Get("open") == "true", Limit: limit}))
	}))
	mux.Handle("GET /api/v1/fixes/{id}", s.wrap(func(r *http.Request, who store.Actor) (any, error) {
		return c.FixDetail(r.Context(), who, r.PathValue("id"))
	}))
	mux.Handle("POST "+auth.HookPath+"fixes", s.fixHook(c))
}

func (s *Server) fixHook(c Fixes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		h, ok := s.hookFor(ctx, w, r, c)
		if !ok {
			return
		}
		raw, err := io.ReadAll(io.LimitReader(r.Body, fixHookBodyMax+1))
		if err != nil || len(raw) > fixHookBodyMax {
			reply(w, http.StatusRequestEntityTooLarge, problem("too_large", "너무 큽니다"))
			return
		}
		var in store.FixIncoming
		if err := strictJSON(raw, &in); err != nil {
			reply(w, http.StatusBadRequest, problem("bad_request", "형식이 맞지 않습니다"))
			return
		}
		switch err := c.SaveFix(ctx, h, in); {
		case errors.Is(err, access.ErrDenied):
			reply(w, http.StatusForbidden, problem("forbidden", "채널에 묶인 토큰으로는 수정안을 넣을 수 없습니다"))
		case errors.Is(err, access.ErrInvalid):
			reply(w, http.StatusBadRequest, problem("bad_request", "id, state, kind(config|code) 의 모양이 맞지 않습니다"))
		case err != nil:
			s.log.Error("수정안 저장 실패", "hook", h.ID, "error", err)
			reply(w, http.StatusServiceUnavailable, problem("unavailable", "저장하지 못했습니다"))
		default:
			reply(w, http.StatusOK, map[string]bool{"ok": true})
		}
	})
}
