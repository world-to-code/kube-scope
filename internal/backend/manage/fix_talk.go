package manage

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// FixTalker 는 PR 을 올리기 전 초안의 논의다: 초대, 댓글, 고른 댓글로 다시 쓰기.
type FixTalker interface {
	FixTalk(ctx context.Context, who store.Actor, id string) (store.FixTalk, error)
	FixPeople(ctx context.Context, who store.Actor, id, q string) ([]store.FixPerson, error)
	InviteFix(ctx context.Context, who store.Actor, id, user string) error
	UninviteFix(ctx context.Context, who store.Actor, id, user string) error
	CommentFix(ctx context.Context, who store.Actor, id string, in store.NewFixComment) error
	ResolveFixComment(ctx context.Context, who store.Actor, id string, comment int64, resolved bool) error
	DeleteFixComment(ctx context.Context, who store.Actor, id string, comment int64) error
	ReviseFix(ctx context.Context, who store.Actor, id string, comments []int64) error
	FixNews(ctx context.Context, who store.Actor) (int, error)
	SeeFix(ctx context.Context, who store.Actor, id string, comment int64, round int) error
}

func (s *Server) fixTalkRoutes(mux *http.ServeMux, c FixTalker) {
	for pattern, h := range fixTalkHandlers(c) {
		mux.Handle(pattern, s.wrap(h))
	}
}

func fixTalkHandlers(c FixTalker) map[string]handler {
	return map[string]handler{
		"GET /api/v1/fixes/news": func(r *http.Request, who store.Actor) (any, error) {
			n, err := c.FixNews(r.Context(), who)
			return map[string]int{"fixes": n}, err
		},
		"PUT /api/v1/fixes/{id}/seen": func(r *http.Request, who store.Actor) (any, error) {
			var in struct {
				Comment int64 `json:"comment"`
				Round   int32 `json:"round"`
			}
			if err := decode(r, &in); err != nil {
				return nil, err
			}
			return nil, c.SeeFix(r.Context(), who, r.PathValue("id"), in.Comment, int(in.Round))
		},
		"GET /api/v1/fixes/{id}/talk": func(r *http.Request, who store.Actor) (any, error) {
			return c.FixTalk(r.Context(), who, r.PathValue("id"))
		},
		"GET /api/v1/fixes/{id}/people": func(r *http.Request, who store.Actor) (any, error) {
			return list(c.FixPeople(r.Context(), who, r.PathValue("id"), r.URL.Query().Get("q")))
		},
		"PUT /api/v1/fixes/{id}/members/{user}": func(r *http.Request, who store.Actor) (any, error) {
			return nil, talkErr(c.InviteFix(r.Context(), who, r.PathValue("id"), r.PathValue("user")))
		},
		"DELETE /api/v1/fixes/{id}/members/{user}": func(r *http.Request, who store.Actor) (any, error) {
			return nil, talkErr(c.UninviteFix(r.Context(), who, r.PathValue("id"), r.PathValue("user")))
		},
		"POST /api/v1/fixes/{id}/comments": func(r *http.Request, who store.Actor) (any, error) {
			var in store.NewFixComment
			if err := decode(r, &in); err != nil {
				return nil, err
			}
			return nil, talkErr(c.CommentFix(r.Context(), who, r.PathValue("id"), in))
		},
		"PUT /api/v1/fixes/{id}/comments/{comment}/resolved": func(r *http.Request, who store.Actor) (any, error) {
			var in struct {
				Resolved *bool `json:"resolved"`
			}
			if err := decode(r, &in); err != nil {
				return nil, err
			}
			n, err := strconv.ParseInt(r.PathValue("comment"), 10, 64)
			if err != nil || in.Resolved == nil {
				return nil, access.ErrInvalid
			}
			return nil, talkErr(c.ResolveFixComment(r.Context(), who, r.PathValue("id"), n, *in.Resolved))
		},
		"DELETE /api/v1/fixes/{id}/comments/{comment}": func(r *http.Request, who store.Actor) (any, error) {
			n, err := strconv.ParseInt(r.PathValue("comment"), 10, 64)
			if err != nil {
				return nil, access.ErrInvalid
			}
			return nil, talkErr(c.DeleteFixComment(r.Context(), who, r.PathValue("id"), n))
		},
		"POST /api/v1/fixes/{id}/revise": func(r *http.Request, who store.Actor) (any, error) {
			var in struct {
				Comments []int64 `json:"comments"`
			}
			if err := decode(r, &in); err != nil {
				return nil, err
			}
			return nil, talkErr(c.ReviseFix(r.Context(), who, r.PathValue("id"), in.Comments))
		},
	}
}

func talkErr(err error) error {
	switch {
	case errors.Is(err, store.ErrDraftChanged):
		return &clientError{http.StatusConflict, "draft_changed", "그 사이 초안이 바뀌었습니다. 새 초안에서 다시 달아 주세요"}
	case errors.Is(err, store.ErrPickChanged):
		return &clientError{http.StatusConflict, "pick_changed", "고른 댓글이 그 사이 해결됐거나 지워졌습니다. 다시 골라 주세요"}
	case errors.Is(err, store.ErrPickTooLong):
		return &clientError{http.StatusRequestEntityTooLarge, "pick_too_long", "고른 댓글이 너무 깁니다. 나눠서 다시 쓰게 해 주세요"}
	case errors.Is(err, store.ErrTalkClosed):
		return &clientError{http.StatusConflict, "talk_closed", "PR 을 올렸거나 끝난 수정안이라 초안 논의가 닫혔습니다"}
	}
	return err
}
