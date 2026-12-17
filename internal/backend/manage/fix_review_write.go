package manage

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// ReviewWriter 는 PR 이 있는 저장소의 앱을 고르고, 쓴 뒤 기억을 버린다.
type ReviewWriter interface {
	AppFor(ctx context.Context, repo string) (int64, error)
	Forget(repo string, number int)
	Client() *github.Client
}

// reviewWriteIn 은 쓰기 하나의 입력이다. action 마다 쓰는 칸이 다르다.
//
//	comment: head, comment   reply: replyTo, body   resolve·unresolve: thread
//	submit: head, event, body, comments   note: body (PR 대화의 전체 댓글)
type reviewWriteIn struct {
	Head     string              `json:"head"`
	Body     string              `json:"body"`
	Comment  *github.NewComment  `json:"comment"`
	ReplyTo  int64               `json:"replyTo"`
	Thread   string              `json:"thread"`
	Event    string              `json:"event"`
	Comments []github.NewComment `json:"comments"`
}

var reviewActions = map[string]bool{"comment": true, "reply": true, "resolve": true, "unresolve": true, "submit": true, "note": true}

// fixReviewWrite 는 수정안 PR 에 그 사람의 GitHub 계정으로 쓴다. 수정안을 볼 수 있어야 하고, 쓸 수 있는지는 GitHub 가 정한다.
func (s *Server) fixReviewWrite(c Fixes) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		action := r.PathValue("action")
		if !reviewActions[action] {
			return nil, access.ErrNotFound
		}
		var in reviewWriteIn
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		f, err := c.FixDetail(r.Context(), who, r.PathValue("id")) // 볼 수 있는 수정안에만
		if err != nil {
			return nil, err
		}
		if f.PR == nil || f.Repo == "" {
			return nil, &clientError{http.StatusConflict, "no_pr", "아직 PR 이 없습니다"}
		}
		if s.ReviewWrite == nil {
			return nil, &clientError{http.StatusConflict, "not_linked", "GitHub App 이 연결되지 않았습니다"}
		}
		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		app, err := s.ReviewWrite.AppFor(ctx, f.Repo)
		if err != nil {
			return nil, &clientError{http.StatusBadGateway, "github_unavailable", "GitHub 에 닿지 못했습니다. 잠시 뒤 다시 하세요"}
		}
		if app == 0 {
			return nil, &clientError{http.StatusConflict, "unreadable", "연결한 GitHub App 이 이 저장소에 설치되지 않았습니다"}
		}
		token, login, err := s.UserToken(ctx, who.ID, app)
		if err != nil {
			return nil, &clientError{http.StatusBadGateway, "github_unavailable", "GitHub 계정의 토큰을 갱신하지 못했습니다. 잠시 뒤 다시 하세요"}
		}
		if token == "" {
			return nil, &clientError{http.StatusConflict, "github_not_linked", "GitHub 계정을 이어야 씁니다 (권한 → 내 권한 → GitHub 계정)"}
		}
		head := in.Head
		if head == "" && (action == "comment" || action == "submit") && s.Reviews != nil {
			if rv := s.Reviews.Review(ctx, f.Repo, *f.PR); rv != nil {
				head = rv.HeadSHA
			}
		}
		gh := s.ReviewWrite.Client()
		detail := map[string]any{"action": action, "repo": f.Repo, "pr": *f.PR, "github": login}
		switch action {
		case "comment":
			if in.Comment == nil {
				return nil, github.ErrInvalid
			}
			detail["path"], detail["line"], detail["length"] = in.Comment.Path, in.Comment.Line, utf8.RuneCountInString(in.Comment.Body)
			err = gh.CommentLine(ctx, token, f.Repo, *f.PR, head, *in.Comment)
		case "reply":
			detail["replyTo"], detail["length"] = in.ReplyTo, utf8.RuneCountInString(in.Body)
			err = gh.Reply(ctx, token, f.Repo, *f.PR, in.ReplyTo, in.Body)
		case "resolve", "unresolve":
			detail["thread"] = in.Thread
			err = gh.ResolveThread(ctx, token, in.Thread, action == "resolve")
		case "submit":
			detail["event"], detail["comments"], detail["length"] = in.Event, len(in.Comments), utf8.RuneCountInString(in.Body)
			err = gh.SubmitReview(ctx, token, f.Repo, *f.PR, head, in.Event, strings.TrimSpace(in.Body), in.Comments)
		case "note":
			detail["length"] = utf8.RuneCountInString(in.Body)
			err = gh.CommentPR(ctx, token, f.Repo, *f.PR, in.Body)
		}
		if errors.Is(err, github.ErrInvalid) {
			return nil, &clientError{http.StatusBadRequest, "bad_request", "보낼 수 없는 모양입니다 (빈 글, 너무 긴 글, 틀린 줄)"}
		}
		out := reviewRefusal(err)
		reason := ""
		if out != nil {
			reason = out.code
		}
		if err == nil || out != nil {
			if aerr := c.AuditFixReview(r.Context(), who, f.ID, detail, reason); aerr != nil {
				s.log.Warn("수정안 리뷰 감사 기록", "error", aerr)
			}
		}
		if err != nil {
			if out == nil {
				s.log.Warn("수정안 리뷰 쓰기", "fix", f.ID, "action", action, "error", err)
				return nil, &clientError{http.StatusBadGateway, "github_unavailable", "GitHub 에 닿지 못했습니다. 잠시 뒤 다시 하세요"}
			}
			return nil, out
		}
		s.ReviewWrite.Forget(f.Repo, *f.PR)
		return nil, nil
	}
}

// reviewRefusal 은 GitHub 의 거절을 사람이 읽을 까닭으로 바꾼다. 거절이 아니면(닿지 못함 등) nil.
func reviewRefusal(err error) *clientError {
	var he *github.HTTPError
	if !errors.As(err, &he) {
		return nil
	}
	switch he.Status {
	case http.StatusUnauthorized:
		return &clientError{http.StatusConflict, "github_not_linked", "GitHub 계정의 허락이 끝났습니다. 다시 이으세요 (권한 → 내 권한 → GitHub 계정)"}
	case http.StatusForbidden, http.StatusNotFound:
		return &clientError{http.StatusForbidden, "github_forbidden", "GitHub 에서 이 저장소의 PR 에 쓸 권한이 없습니다"}
	default:
		msg := "GitHub 가 받지 않았습니다"
		if he.Message != "" {
			msg += ": " + he.Message
		}
		return &clientError{http.StatusBadRequest, "github_rejected", msg}
	}
}
