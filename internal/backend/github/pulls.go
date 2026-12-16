package github

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"
)

// PullStatus 는 PR 하나의 지금 상태다: 열림·병합·닫힘, 리뷰, 검사(Checks).
type PullStatus struct {
	Repo     string     `json:"repo"`
	Number   int        `json:"number"`
	Title    string     `json:"title"`
	URL      string     `json:"url"`
	State    string     `json:"state"` // open | merged | closed
	Draft    bool       `json:"draft"`
	Author   string     `json:"author"`
	MergedAt *time.Time `json:"mergedAt,omitempty"`
	MergedBy string     `json:"mergedBy,omitempty"`
	Reviews  []Review   `json:"reviews"`
	Checks   []Check    `json:"checks"`
	// NoChecks 는 앱에 Checks 읽기 권한이 없어 검사를 읽지 못했다는 뜻이다 (연결 화면에서 권한을 더하면 보인다).
	NoChecks bool      `json:"noChecks,omitempty"`
	ReadAt   time.Time `json:"readAt"`
}

// Review 는 리뷰한 사람마다 마지막 판정이다.
type Review struct {
	Author string `json:"author"`
	State  string `json:"state"` // APPROVED | CHANGES_REQUESTED | COMMENTED | DISMISSED
}

// Check 는 head 커밋의 검사 하나다.
type Check struct {
	Name       string `json:"name"`
	Status     string `json:"status"`     // queued | in_progress | completed
	Conclusion string `json:"conclusion"` // success | failure | neutral | cancelled | skipped | timed_out | action_required | ""
	URL        string `json:"url"`
}

type pullSeen struct {
	pull *PullStatus
	at   time.Time
}

const pullKeep = time.Minute

// Pull 은 저장소의 PR 하나를 읽는다. 1분 동안 기억한다. 앱이 그 저장소에 설치되지 않았거나 GitHub 에 못 닿으면 nil.
func (l *Linker) Pull(ctx context.Context, repo string, number int) *PullStatus {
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
	if s, ok := l.pulls[key]; ok && now.Sub(s.at) < pullKeep {
		l.mu.Unlock()
		return s.pull
	}
	l.mu.Unlock()

	p, err := l.fetchPull(ctx, apps, repo, number)
	if err != nil && !errors.Is(err, ErrRefused) {
		return nil // 못 닿았다: 기억하지 않는다
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.pulls) >= cacheMax {
		l.pulls = map[string]pullSeen{}
	}
	l.pulls[key] = pullSeen{pull: p, at: now}
	return p
}

func (l *Linker) fetchPull(ctx context.Context, apps []AppKey, repo string, number int) (*PullStatus, error) {
	tok, err := l.tokenFor(ctx, apps, repo)
	if err != nil || tok == "" {
		return nil, err
	}
	n := strconv.Itoa(number)
	var raw struct {
		Number   int        `json:"number"`
		Title    string     `json:"title"`
		HTMLURL  string     `json:"html_url"`
		State    string     `json:"state"`
		Draft    bool       `json:"draft"`
		Merged   bool       `json:"merged"`
		MergedAt *time.Time `json:"merged_at"`
		User     *struct {
			Login string `json:"login"`
		} `json:"user"`
		MergedBy *struct {
			Login string `json:"login"`
		} `json:"merged_by"`
		Head struct {
			SHA string `json:"sha"`
		} `json:"head"`
	}
	if err := l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/pulls/"+n, tok, nil, &raw); err != nil {
		return nil, err
	}
	p := &PullStatus{Repo: repo, Number: raw.Number, Title: clip(raw.Title, 200), URL: raw.HTMLURL, State: raw.State, Draft: raw.Draft,
		MergedAt: raw.MergedAt, Reviews: []Review{}, Checks: []Check{}, ReadAt: l.client.Now()}
	if raw.Merged || raw.MergedAt != nil {
		p.State = "merged"
	}
	if raw.User != nil {
		p.Author = raw.User.Login
	}
	if raw.MergedBy != nil {
		p.MergedBy = raw.MergedBy.Login
	}

	// 리뷰: 사람마다 마지막 판정 (코멘트만 단 것은 판정이 있으면 덮지 않는다)
	var reviews []struct {
		State string `json:"state"`
		User  *struct {
			Login string `json:"login"`
		} `json:"user"`
	}
	if err := l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/pulls/"+n+"/reviews?per_page=100", tok, nil, &reviews); err == nil {
		last, order := map[string]string{}, []string{}
		for _, r := range reviews {
			if r.User == nil || r.State == "PENDING" {
				continue
			}
			who := r.User.Login
			if _, seen := last[who]; !seen {
				order = append(order, who)
			}
			if r.State == "COMMENTED" && last[who] != "" {
				continue
			}
			last[who] = r.State
		}
		for _, who := range order {
			p.Reviews = append(p.Reviews, Review{Author: who, State: last[who]})
		}
	}

	// 검사: Checks 읽기 권한이 없으면 403 → 없다고 표시
	if raw.Head.SHA != "" && shaShape.MatchString(raw.Head.SHA) {
		var runs struct {
			CheckRuns []struct {
				Name       string `json:"name"`
				Status     string `json:"status"`
				Conclusion string `json:"conclusion"`
				HTMLURL    string `json:"html_url"`
			} `json:"check_runs"`
		}
		switch err := l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/commits/"+raw.Head.SHA+"/check-runs?per_page=50", tok, nil, &runs); {
		case errors.Is(err, ErrRefused):
			p.NoChecks = true
		case err == nil:
			for _, r := range runs.CheckRuns {
				p.Checks = append(p.Checks, Check{Name: clip(r.Name, 100), Status: r.Status, Conclusion: r.Conclusion, URL: r.HTMLURL})
			}
		}
	}
	return p, nil
}
