package github

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

// PullReview 는 PR 화면에 쓰는 것이다: 바뀐 파일(patch), 줄 댓글 스레드, 일의 차례.
type PullReview struct {
	Repo    string      `json:"repo"`
	Number  int         `json:"number"`
	HeadSHA string      `json:"headSha"`
	Files   []PullFile  `json:"files"`
	Threads []Thread    `json:"threads"`
	Events  []PullEvent `json:"events"`
	// NoThreads 는 스레드를 읽지 못했다는 뜻이다 (GraphQL 거절 등). 파일과 차례는 그대로 보인다.
	NoThreads bool      `json:"noThreads,omitempty"`
	ReadAt    time.Time `json:"readAt"`
}

// PullFile 은 바뀐 파일 하나다. Patch 가 비고 Truncated 면 GitHub 이 diff 를 주지 않은 것이다 (너무 크거나 이진 파일).
type PullFile struct {
	Path      string `json:"path"`
	PrevPath  string `json:"prevPath,omitempty"`
	Status    string `json:"status"` // added | removed | modified | renamed | copied | changed | unchanged
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	Patch     string `json:"patch,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}

// Thread 는 줄 댓글 스레드 하나다. Line 이 0 이면 지금 diff 에서 그 줄을 찾을 수 없다 (낡음).
type Thread struct {
	ID        string    `json:"id"`
	Path      string    `json:"path"`
	Line      int       `json:"line"`
	StartLine int       `json:"startLine,omitempty"`
	Side      string    `json:"side"` // LEFT | RIGHT
	Resolved  bool      `json:"resolved"`
	Outdated  bool      `json:"outdated"`
	Comments  []Comment `json:"comments"`
}

// Comment 는 댓글 하나다. Body 는 Markdown 그대로다 (화면이 HTML 없이 그린다).
type Comment struct {
	ID     int64     `json:"id"`
	Author string    `json:"author"`
	Body   string    `json:"body"`
	At     time.Time `json:"at"`
	URL    string    `json:"url"`
}

// PullEvent 는 PR 에서 일어난 일 하나다.
// Kind: opened | committed | reviewed | commented | merged | closed | reopened | ready | draft | force_pushed | review_requested.
type PullEvent struct {
	Kind   string    `json:"kind"`
	Actor  string    `json:"actor,omitempty"`
	At     time.Time `json:"at"`
	State  string    `json:"state,omitempty"` // reviewed: APPROVED | CHANGES_REQUESTED | COMMENTED | DISMISSED
	Text   string    `json:"text,omitempty"`  // 커밋 제목, 리뷰·댓글 본문
	SHA    string    `json:"sha,omitempty"`
	Target string    `json:"target,omitempty"` // review_requested: 요청받은 사람
	URL    string    `json:"url,omitempty"`
}

const (
	reviewFilesMax  = 300
	reviewPatchMax  = 64 << 10 // 파일 하나의 patch
	reviewPatchsMax = 1 << 20  // 모든 patch 합
	reviewBodyMax   = 8000
	reviewEventsMax = 300
)

type reviewSeen struct {
	review *PullReview
	at     time.Time
}

// Review 는 PR 하나의 파일·스레드·차례를 읽는다. 1분 동안 기억한다. 읽을 수 없으면 nil.
func (l *Linker) Review(ctx context.Context, repo string, number int) *PullReview {
	if l == nil || l.creds == nil || !repoShape.MatchString(repo) || number <= 0 {
		return nil
	}
	apps := l.creds(ctx)
	if len(apps) == 0 {
		return nil
	}
	key, now := repo+"#"+strconv.Itoa(number), l.client.Now()
	l.mu.Lock()
	l.resetFor(apps)
	if s, ok := l.reviews[key]; ok && now.Sub(s.at) < pullKeep {
		l.mu.Unlock()
		return s.review
	}
	l.mu.Unlock()

	r, err := l.fetchReview(ctx, apps, repo, number)
	if err != nil && !errors.Is(err, ErrRefused) {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.reviews == nil || len(l.reviews) >= cacheMax {
		l.reviews = map[string]reviewSeen{}
	}
	l.reviews[key] = reviewSeen{review: r, at: now}
	return r
}

func (l *Linker) fetchReview(ctx context.Context, apps []AppKey, repo string, number int) (*PullReview, error) {
	tok, err := l.tokenFor(ctx, apps, repo)
	if err != nil || tok == "" {
		return nil, err
	}
	n := strconv.Itoa(number)
	var pull struct {
		CreatedAt time.Time `json:"created_at"`
		HTMLURL   string    `json:"html_url"`
		Body      string    `json:"body"`
		User      *struct {
			Login string `json:"login"`
		} `json:"user"`
		Head struct {
			SHA string `json:"sha"`
		} `json:"head"`
	}
	if err := l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/pulls/"+n, tok, nil, &pull); err != nil {
		return nil, err
	}
	r := &PullReview{Repo: repo, Number: number, HeadSHA: pull.Head.SHA, Files: []PullFile{}, Threads: []Thread{}, Events: []PullEvent{}, ReadAt: l.client.Now()}
	if !shaShape.MatchString(r.HeadSHA) {
		r.HeadSHA = ""
	}
	opened := PullEvent{Kind: "opened", At: pull.CreatedAt.UTC(), Text: clip(pull.Body, reviewBodyMax), URL: pull.HTMLURL}
	if pull.User != nil {
		opened.Actor = pull.User.Login
	}
	r.Events = append(r.Events, opened)

	if err := l.reviewFiles(ctx, tok, repo, n, r); err != nil {
		return nil, err
	}
	if err := l.reviewThreads(ctx, tok, repo, number, r); err != nil {
		r.NoThreads = true
	}
	l.reviewEvents(ctx, tok, repo, n, r)
	return r, nil
}

func (l *Linker) reviewFiles(ctx context.Context, tok, repo, n string, r *PullReview) error {
	total := 0
	for page := 1; page <= reviewFilesMax/100; page++ {
		var files []struct {
			Filename         string `json:"filename"`
			PreviousFilename string `json:"previous_filename"`
			Status           string `json:"status"`
			Additions        int    `json:"additions"`
			Deletions        int    `json:"deletions"`
			Patch            string `json:"patch"`
		}
		if err := l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/pulls/"+n+"/files?per_page=100&page="+strconv.Itoa(page), tok, nil, &files); err != nil {
			if page == 1 {
				return err
			}
			return nil
		}
		for _, f := range files {
			pf := PullFile{Path: clip(f.Filename, 500), PrevPath: clip(f.PreviousFilename, 500), Status: f.Status, Additions: f.Additions, Deletions: f.Deletions}
			switch {
			case f.Patch == "":
				pf.Truncated = f.Additions+f.Deletions > 0
			case len(f.Patch) > reviewPatchMax || total+len(f.Patch) > reviewPatchsMax:
				pf.Truncated = true
			default:
				pf.Patch = f.Patch
				total += len(f.Patch)
			}
			r.Files = append(r.Files, pf)
		}
		if len(files) < 100 {
			return nil
		}
	}
	return nil
}

const threadsQuery = `query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{
id isResolved isOutdated path line startLine diffSide originalLine originalStartLine
comments(first:50){nodes{databaseId author{login} body createdAt url}}}}}}}`

func (l *Linker) reviewThreads(ctx context.Context, tok, repo string, number int, r *PullReview) error {
	owner, name, _ := strings.Cut(repo, "/")
	var out struct {
		Data *struct {
			Repository *struct {
				PullRequest *struct {
					ReviewThreads struct {
						Nodes []struct {
							ID         string `json:"id"`
							IsResolved bool   `json:"isResolved"`
							IsOutdated bool   `json:"isOutdated"`
							Path       string `json:"path"`
							Line       *int   `json:"line"`
							StartLine  *int   `json:"startLine"`
							DiffSide   string `json:"diffSide"`
							Comments   struct {
								Nodes []struct {
									DatabaseID int64 `json:"databaseId"`
									Author     *struct {
										Login string `json:"login"`
									} `json:"author"`
									Body      string    `json:"body"`
									CreatedAt time.Time `json:"createdAt"`
									URL       string    `json:"url"`
								} `json:"nodes"`
							} `json:"comments"`
						} `json:"nodes"`
					} `json:"reviewThreads"`
				} `json:"pullRequest"`
			} `json:"repository"`
		} `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	body := map[string]any{"query": threadsQuery, "variables": map[string]any{"o": owner, "r": name, "n": number}}
	if err := l.client.do(ctx, http.MethodPost, "/graphql", tok, body, &out); err != nil {
		return err
	}
	if len(out.Errors) > 0 || out.Data == nil || out.Data.Repository == nil || out.Data.Repository.PullRequest == nil {
		return fmt.Errorf("%w: GraphQL 스레드", ErrRefused)
	}
	for _, t := range out.Data.Repository.PullRequest.ReviewThreads.Nodes {
		th := Thread{ID: clip(t.ID, 100), Path: clip(t.Path, 500), Side: t.DiffSide, Resolved: t.IsResolved, Outdated: t.IsOutdated, Comments: []Comment{}}
		if th.Side != "LEFT" {
			th.Side = "RIGHT"
		}
		if t.Line != nil {
			th.Line = *t.Line
		}
		if t.StartLine != nil && th.Line > 0 && *t.StartLine < th.Line {
			th.StartLine = *t.StartLine
		}
		for _, c := range t.Comments.Nodes {
			cm := Comment{ID: c.DatabaseID, Body: clip(c.Body, reviewBodyMax), At: c.CreatedAt.UTC(), URL: c.URL}
			if c.Author != nil {
				cm.Author = c.Author.Login
			}
			th.Comments = append(th.Comments, cm)
		}
		r.Threads = append(r.Threads, th)
	}
	return nil
}

// reviewEvents 는 이슈 타임라인에서 사람이 볼 일만 골라 시각 순으로 붙인다. 못 읽으면 열림만 남는다.
func (l *Linker) reviewEvents(ctx context.Context, tok, repo, n string, r *PullReview) {
	type login struct {
		Login string `json:"login"`
	}
	var items []struct {
		Event     string     `json:"event"`
		Actor     *login     `json:"actor"`
		User      *login     `json:"user"`
		CreatedAt *time.Time `json:"created_at"`
		Submitted *time.Time `json:"submitted_at"`
		State     string     `json:"state"`
		Body      string     `json:"body"`
		HTMLURL   string     `json:"html_url"`
		SHA       string     `json:"sha"`
		CommitID  string     `json:"commit_id"`
		Message   string     `json:"message"`
		Author    *struct {
			Name string     `json:"name"`
			Date *time.Time `json:"date"`
		} `json:"author"`
		Reviewer *login `json:"requested_reviewer"`
	}
	if err := l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/issues/"+n+"/timeline?per_page=100", tok, nil, &items); err != nil {
		return
	}
	who := func(ls ...*login) string {
		for _, x := range ls {
			if x != nil && x.Login != "" {
				return x.Login
			}
		}
		return ""
	}
	at := func(ts ...*time.Time) time.Time {
		for _, t := range ts {
			if t != nil && !t.IsZero() {
				return t.UTC()
			}
		}
		return time.Time{}
	}
	for _, it := range items {
		e := PullEvent{Actor: who(it.Actor, it.User), At: at(it.CreatedAt, it.Submitted), URL: it.HTMLURL}
		switch it.Event {
		case "committed":
			e.Kind, e.SHA = "committed", it.SHA
			e.Text = clip(strings.SplitN(it.Message, "\n", 2)[0], 200)
			if it.Author != nil {
				e.Actor, e.At = it.Author.Name, at(it.Author.Date)
			}
		case "reviewed":
			e.Kind, e.State, e.Text, e.At = "reviewed", strings.ToUpper(it.State), clip(it.Body, reviewBodyMax), at(it.Submitted, it.CreatedAt)
		case "commented":
			e.Kind, e.Text = "commented", clip(it.Body, reviewBodyMax)
		case "merged":
			e.Kind, e.SHA = "merged", it.CommitID
		case "closed", "reopened":
			e.Kind = it.Event
		case "ready_for_review":
			e.Kind = "ready"
		case "convert_to_draft":
			e.Kind = "draft"
		case "head_ref_force_pushed":
			e.Kind = "force_pushed"
		case "review_requested":
			e.Kind, e.Target = "review_requested", who(it.Reviewer)
		default:
			continue
		}
		if e.SHA != "" && !shaShape.MatchString(e.SHA) {
			e.SHA = ""
		}
		if e.At.IsZero() {
			continue
		}
		r.Events = append(r.Events, e)
		if len(r.Events) >= reviewEventsMax {
			break
		}
	}
	sort.SliceStable(r.Events, func(i, j int) bool { return r.Events[i].At.Before(r.Events[j].At) })
}
