package github

// 수정안 PR 에 사람이 자기 GitHub 계정(사용자 토큰)으로 쓰는 것들. 앱의 설치 토큰으로는 쓰지 않는다.

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"unicode/utf8"
)

// BodyMax 는 댓글·리뷰 글의 최대 길이(글자)다. GitHub 의 한도(65536)보다 작게 둔다.
const BodyMax = 20000

// NewComment 는 줄 댓글 하나다. Line 은 그 쪽(Side) 파일의 줄 번호, StartLine 이 있으면 여러 줄이다.
type NewComment struct {
	Path      string `json:"path"`
	Line      int    `json:"line"`
	Side      string `json:"side"` // LEFT | RIGHT
	StartLine int    `json:"startLine,omitempty"`
	StartSide string `json:"-"`
	Body      string `json:"body"`
}

// Valid 는 보낼 수 있는 모양인가.
func (c NewComment) Valid() bool {
	return c.Path != "" && len(c.Path) <= 1000 && c.Line > 0 && (c.Side == "LEFT" || c.Side == "RIGHT") &&
		(c.StartLine == 0 || (c.StartLine > 0 && c.StartLine < c.Line)) && validBody(c.Body)
}

func validBody(s string) bool {
	n := utf8.RuneCountInString(s)
	return n > 0 && n <= BodyMax && utf8.ValidString(s)
}

// ReviewEvents 는 리뷰를 마칠 때 고를 수 있는 판정이다.
var ReviewEvents = map[string]bool{"COMMENT": true, "APPROVE": true, "REQUEST_CHANGES": true}

// ErrInvalid 는 보낼 수 없는 모양이다 (빈 글, 너무 긴 글, 틀린 줄).
var ErrInvalid = errors.New("보낼 수 없는 모양이다")

func prPath(repo string, number int) (string, error) {
	if !repoShape.MatchString(repo) || number <= 0 {
		return "", ErrInvalid
	}
	return "/repos/" + repo + "/pulls/" + strconv.Itoa(number), nil
}

// CommentLine 은 head 커밋(commit)의 줄에 댓글 하나를 단다 (리뷰 없이 바로).
func (c *Client) CommentLine(ctx context.Context, token, repo string, number int, commit string, in NewComment) error {
	p, err := prPath(repo, number)
	if err != nil || !shaShape.MatchString(commit) || !in.Valid() {
		return ErrInvalid
	}
	if in.StartLine > 0 && in.StartSide == "" {
		in.StartSide = in.Side
	}
	body := map[string]any{"commit_id": commit, "path": in.Path, "line": in.Line, "side": in.Side, "body": in.Body}
	if in.StartLine > 0 {
		body["start_line"], body["start_side"] = in.StartLine, in.StartSide
	}
	return c.do(ctx, http.MethodPost, p+"/comments", token, body, nil)
}

// Reply 는 줄 댓글 스레드에 답한다 (스레드의 아무 댓글 번호).
func (c *Client) Reply(ctx context.Context, token, repo string, number int, comment int64, text string) error {
	p, err := prPath(repo, number)
	if err != nil || comment <= 0 || !validBody(text) {
		return ErrInvalid
	}
	return c.do(ctx, http.MethodPost, fmt.Sprintf("%s/comments/%d/replies", p, comment), token, map[string]string{"body": text}, nil)
}

// SubmitReview 는 리뷰를 마친다: 판정, 전체 의견, 모아 둔 줄 댓글을 한 번에.
func (c *Client) SubmitReview(ctx context.Context, token, repo string, number int, commit, event, text string, comments []NewComment) error {
	p, err := prPath(repo, number)
	if err != nil || !shaShape.MatchString(commit) || !ReviewEvents[event] || len(comments) > 50 {
		return ErrInvalid
	}
	// 수정 요청과 댓글만인 리뷰는 글이나 줄 댓글이 있어야 한다 (GitHub 도 그렇게 거절한다)
	if text != "" && !validBody(text) || event != "APPROVE" && text == "" && len(comments) == 0 {
		return ErrInvalid
	}
	list := make([]map[string]any, 0, len(comments))
	for _, cm := range comments {
		if !cm.Valid() {
			return ErrInvalid
		}
		item := map[string]any{"path": cm.Path, "line": cm.Line, "side": cm.Side, "body": cm.Body}
		if cm.StartLine > 0 {
			item["start_line"], item["start_side"] = cm.StartLine, cm.Side
		}
		list = append(list, item)
	}
	body := map[string]any{"commit_id": commit, "event": event, "comments": list}
	if text != "" {
		body["body"] = text
	}
	return c.do(ctx, http.MethodPost, p+"/reviews", token, body, nil)
}

// CommentPR 은 PR 의 대화에 글을 단다 (줄이 아닌 전체 댓글).
func (c *Client) CommentPR(ctx context.Context, token, repo string, number int, text string) error {
	if !repoShape.MatchString(repo) || number <= 0 || !validBody(text) {
		return ErrInvalid
	}
	return c.do(ctx, http.MethodPost, "/repos/"+repo+"/issues/"+strconv.Itoa(number)+"/comments", token, map[string]string{"body": text}, nil)
}

// ResolveThread 는 줄 댓글 스레드를 해결(또는 다시 열기)한다. GraphQL 만 된다.
func (c *Client) ResolveThread(ctx context.Context, token, thread string, resolve bool) error {
	if thread == "" || len(thread) > 100 {
		return ErrInvalid
	}
	name := "resolveReviewThread"
	if !resolve {
		name = "unresolveReviewThread"
	}
	q := "mutation($id:ID!){" + name + "(input:{threadId:$id}){thread{id isResolved}}}"
	var out struct {
		Errors []struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := c.do(ctx, http.MethodPost, "/graphql", token, map[string]any{"query": q, "variables": map[string]string{"id": thread}}, &out); err != nil {
		return err
	}
	if len(out.Errors) > 0 { // GraphQL 은 거절도 200 으로 준다
		status := http.StatusUnprocessableEntity
		if out.Errors[0].Type == "FORBIDDEN" {
			status = http.StatusForbidden
		} else if out.Errors[0].Type == "NOT_FOUND" {
			status = http.StatusNotFound
		}
		return &HTTPError{Method: http.MethodPost, Path: "/graphql", Status: status, Message: clip(out.Errors[0].Message, 200)}
	}
	return nil
}

// AppFor 는 저장소가 설치된 앱의 ID 다 (사람의 토큰을 고르려고). 설치되지 않았으면 0.
func (l *Linker) AppFor(ctx context.Context, repo string) (int64, error) {
	if l == nil || l.creds == nil || !repoShape.MatchString(repo) {
		return 0, nil
	}
	apps := l.creds(ctx)
	if len(apps) == 0 {
		return 0, nil
	}
	if _, err := l.tokenFor(ctx, apps, repo); err != nil {
		return 0, err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.installs[repo].app, nil
}

// Forget 은 PR 하나에 대해 기억한 것(상태, 파일·스레드·차례)을 버린다. 쓴 뒤 바로 다시 읽게.
func (l *Linker) Forget(repo string, number int) {
	if l == nil {
		return
	}
	key := repo + "#" + strconv.Itoa(number)
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.reviews, key)
	delete(l.pulls, key)
}

// Client 는 연결기가 쓰는 GitHub 다 (사람의 토큰으로 쓸 때).
func (l *Linker) Client() *Client { return l.client }
