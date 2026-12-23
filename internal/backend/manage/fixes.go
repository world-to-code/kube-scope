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
	"github.com/world-to-code/kube-scope/internal/backend/github"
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
	ActFix(ctx context.Context, who store.Actor, id, action string) error
	FixTalker
	AuditFixReview(ctx context.Context, who store.Actor, fix string, detail map[string]any, reason string) error
	FixRequester
}

// FixRequester 는 화면에서 시작한 수정안 요청을 버튼 대기열에 넣는다.
type FixRequester interface {
	RequestFix(ctx context.Context, who store.Actor, target access.Scope, kind string, handoff []byte) (int64, error)
}

// PullSource 는 저장소의 PR 하나를 읽는다. 읽을 수 없으면 nil.
type PullSource interface {
	Pull(ctx context.Context, repo string, number int) *github.PullStatus
}

// ReviewSource 는 PR 의 바뀐 파일·줄 댓글 스레드·차례를 읽는다. 읽을 수 없으면 nil.
type ReviewSource interface {
	Review(ctx context.Context, repo string, number int) *github.PullReview
}

// fixReview 는 수정안 PR 의 파일·스레드·차례다. Reason 은 fixPull 과 같다.
type fixReview struct {
	Review *github.PullReview `json:"review"`
	Reason string             `json:"reason,omitempty"`
}

// fixPull 은 수정안 PR 의 지금 상태다. Reason 은 Pull 이 없을 때의 까닭이다:
// no_pr(아직 PR 이 없다), not_linked(GitHub App 을 연결하지 않았다), unreadable(앱이 그 저장소에 설치되지 않았거나 GitHub 에 닿지 못했다).
type fixPull struct {
	Pull   *github.PullStatus `json:"pull"`
	Reason string             `json:"reason,omitempty"`
}

// FixRoutes 는 수정안 엔드포인트를 단다. 화면용은 로그인 세션, /hooks/fixes 는 채널에 묶이지 않은 받는 토큰(챗봇)으로 들어온다.
func (s *Server) FixRoutes(mux *http.ServeMux, c Fixes) {
	mux.Handle("POST /api/v1/fixes/request", s.wrap(s.fixRequest(c)))
	mux.Handle("GET /api/v1/fixes", s.wrap(func(r *http.Request, who store.Actor) (any, error) {
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		return list(c.Fixes(r.Context(), who, store.FixFilter{Namespace: q.Get("namespace"), Kind: q.Get("kind"), Name: q.Get("name"), Open: q.Get("open") == "true", Limit: limit}))
	}))
	mux.Handle("GET /api/v1/fixes/{id}", s.wrap(func(r *http.Request, who store.Actor) (any, error) {
		return c.FixDetail(r.Context(), who, r.PathValue("id"))
	}))
	mux.Handle("GET /api/v1/fixes/{id}/pull", s.wrap(func(r *http.Request, who store.Actor) (any, error) {
		f, err := c.FixDetail(r.Context(), who, r.PathValue("id")) // 볼 수 있는 수정안의 PR 만 읽는다
		if err != nil {
			return nil, err
		}
		return s.pullOf(r.Context(), f), nil
	}))
	mux.Handle("GET /api/v1/fixes/{id}/review", s.wrap(func(r *http.Request, who store.Actor) (any, error) {
		f, err := c.FixDetail(r.Context(), who, r.PathValue("id")) // 볼 수 있는 수정안의 PR 만 읽는다
		if err != nil {
			return nil, err
		}
		return s.reviewOf(r.Context(), f), nil
	}))
	// 수정안 버튼 ([PR 올리기]·[버리기] 등): 챗봇에게 넘기고 바로 돌아온다. 결과는 수정안이 새 상태로 다시 올 때 보인다.
	mux.Handle("POST /api/v1/fixes/{id}/act", s.wrap(func(r *http.Request, who store.Actor) (any, error) {
		var in struct{ Action string }
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		if in.Action == "" {
			return nil, access.ErrInvalid
		}
		return nil, c.ActFix(r.Context(), who, r.PathValue("id"), in.Action)
	}))
	// 수정안 PR 에 내 GitHub 계정으로 쓰기 (줄 댓글, 답글, 해결, 리뷰 마치기, 전체 댓글). 리뷰는 줄 댓글을 여럿 담아 크다.
	mux.Handle("POST /api/v1/fixes/{id}/review/{action}", s.wrapLimit(s.fixReviewWrite(c), 1<<20))
	s.fixTalkRoutes(mux, c)
	mux.Handle("POST "+auth.HookPath+"fixes", s.fixHook(c))
}

func (s *Server) pullOf(ctx context.Context, f store.Fix) fixPull {
	switch {
	case f.PR == nil || f.Repo == "":
		return fixPull{Reason: "no_pr"}
	case s.Pulls == nil:
		return fixPull{Reason: "not_linked"}
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if p := s.Pulls.Pull(ctx, f.Repo, *f.PR); p != nil {
		return fixPull{Pull: p}
	}
	return fixPull{Reason: "unreadable"}
}

func (s *Server) reviewOf(ctx context.Context, f store.Fix) fixReview {
	switch {
	case f.PR == nil || f.Repo == "":
		return fixReview{Reason: "no_pr"}
	case s.Reviews == nil:
		return fixReview{Reason: "not_linked"}
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if rv := s.Reviews.Review(ctx, f.Repo, *f.PR); rv != nil {
		return fixReview{Review: rv}
	}
	return fixReview{Reason: "unreadable"}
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
