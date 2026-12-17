package github

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Commit 은 배포된 커밋 하나와 그것을 넣은 PR 이다.
type Commit struct {
	Repo   string    `json:"repo"` // owner/name
	SHA    string    `json:"sha"`
	Title  string    `json:"title"` // 커밋 메시지의 첫 줄
	Author string    `json:"author"`
	At     time.Time `json:"at"`
	URL    string    `json:"url"`
	Pulls  []Pull    `json:"pulls"`
	// Issues 는 커밋 메시지에 적힌 이슈(#12)와 PR 이 닫는 이슈(Closes #12)다. 앱에 이슈 읽기 권한이 있을 때만 채워진다.
	Issues []Issue `json:"issues"`
	// Source 는 이 커밋의 제목이 가리키는 다른 커밋이다: 배포 저장소의 "이미지 갱신 a2b1ea0" 이 가리키는 앱 저장소의 커밋.
	// 제목에 커밋 번호가 있거나, 제목에 없으면 이 커밋이 새로 넣은 이미지 태그가 커밋 번호 모양일 때(image: app:3f2a…),
	// 앱이 읽을 수 있는 저장소에서 그 커밋을 찾았을 때만 있다.
	Source *Commit `json:"source,omitempty"`
	// added 는 이 커밋의 변경에서 새로 들어간 줄의 커밋 번호 모양 태그다 (제목에 번호가 없을 때 원본 후보). 내보내지 않는다.
	added []string
}

// Pull 은 커밋이 들어온 PR 이다.
type Pull struct {
	Number   int        `json:"number"`
	Title    string     `json:"title"`
	URL      string     `json:"url"`
	Author   string     `json:"author"`
	MergedAt *time.Time `json:"mergedAt,omitempty"`
}

// Issue 는 커밋이나 PR 이 가리키는 이슈다.
type Issue struct {
	Number int    `json:"number"`
	Title  string `json:"title"`
	URL    string `json:"url"`
	State  string `json:"state"` // open | closed
	Author string `json:"author"`
}

// AppKey 는 연결한 앱 하나의 ID 와 개인 키(원문)다.
type AppKey struct {
	ID  int64
	PEM string
}

// Credentials 는 연결한 앱들을 준다. 앱은 계정·조직마다 따로 만들 수 있다 (개인 계정의 앱은 조직 저장소에 설치할 수 없다).
type Credentials func(ctx context.Context) []AppKey

var (
	shaShape  = regexp.MustCompile(`^[a-f0-9]{7,40}$`)
	shaInText = regexp.MustCompile(`\b[a-f0-9]{7,40}\b`)
	// 이미지 태그·newTag 처럼 쓰인 커밋 번호: "app:3f2a9c1", "newTag: 3f2a9c1", "tag: \"3f2a9c1\"". 64자리 다이제스트(sha256:…)는 걸리지 않는다
	tagInLine = regexp.MustCompile(`(?:[:@]|(?i:tag)["']?\s*[:=]\s*["']?)([a-f0-9]{7,40})\b`)
	issueRef  = regexp.MustCompile(`(?:^|[\s(\[,:])#(\d{1,7})\b`)
	closesRef = regexp.MustCompile(`(?i)\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)[:\s]+#(\d{1,7})\b`)
	repoShape = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$`)
)

const (
	commitKeep  = 24 * time.Hour  // PR 까지 찾은 커밋. 커밋은 바뀌지 않는다
	pendingKeep = 5 * time.Minute // PR 이 아직 없는 커밋과 "읽을 수 없음". 곧 달라질 수 있다
	cacheMax    = 4000
)

// Linker 는 배포 기록의 (저장소, 커밋)을 GitHub 의 커밋·PR 로 잇는다. 설치된 저장소만 읽고, 결과를 기억한다.
// GitHub 에 못 닿거나 설치되지 않은 저장소면 nil 을 준다: 배포 기록은 그대로 보이고 커밋 설명만 빠진다.
type Linker struct {
	client *Client
	creds  Credentials

	mu       sync.Mutex
	commits  map[string]*Commit   // repo@sha → 커밋 (nil 이면 읽을 수 없었다)
	checked  map[string]time.Time // repo@sha → 확인한 때
	installs map[string]install   // repo → 설치
	tokens   map[int64]token
	app      string // 캐시를 만든 앱들(ID 를 이은 값). 앱이 바뀌면 다 버린다
	repos    []string
	reposAt  time.Time
	hints    map[string]string     // 배포 저장소 → 지난번에 원본 커밋을 찾은 저장소. 다음에는 거기부터 본다
	changes  map[string]string     // repo@sha:path → 그 시점에 그 경로를 마지막으로 바꾼 커밋 (바뀌지 않는 값이라 오래 둔다)
	pulls    map[string]pullSeen   // repo#n → PR 상태 (짧게 기억한다)
	reviews  map[string]reviewSeen // repo#n → 파일·스레드·차례 (짧게 기억한다)
}

type install struct {
	id  int64 // 0 이면 설치되지 않았다
	app int64 // 그 설치의 앱
	at  time.Time
}

type token struct {
	value string
	until time.Time
}

// NewLinker 는 Linker 를 만든다.
func NewLinker(c *Client, creds Credentials) *Linker {
	return &Linker{client: c, creds: creds, commits: map[string]*Commit{}, checked: map[string]time.Time{}, installs: map[string]install{}, tokens: map[int64]token{}, changes: map[string]string{}, pulls: map[string]pullSeen{}}
}

// RepoOf 는 git 주소에서 owner/name 을 뽑는다. 이 GitHub 의 주소가 아니면 빈 문자열.
// https://github.com/o/r(.git), git@github.com:o/r.git, ssh://git@github.com/o/r 을 안다.
func (c *Client) RepoOf(repoURL string) string {
	web, err := url.Parse(c.Web)
	if err != nil {
		return ""
	}
	raw := strings.TrimSpace(repoURL)
	var host, path string
	if u, err := url.Parse(raw); err == nil && u.Host != "" {
		host, path = u.Hostname(), u.Path
	} else if at := strings.Index(raw, "@"); at >= 0 && strings.Contains(raw[at:], ":") { // scp 모양
		rest := raw[at+1:]
		i := strings.Index(rest, ":")
		host, path = rest[:i], rest[i+1:]
	}
	if !strings.EqualFold(host, web.Hostname()) {
		return ""
	}
	repo := strings.TrimSuffix(strings.Trim(path, "/"), ".git")
	if !repoShape.MatchString(repo) {
		return ""
	}
	return repo
}

// Commit 은 그 저장소의 그 커밋이다. 읽을 수 없으면 nil.
func (l *Linker) Commit(ctx context.Context, repoURL, sha string) *Commit {
	if l == nil || l.creds == nil {
		return nil
	}
	repo := l.client.RepoOf(repoURL)
	if repo == "" || !shaShape.MatchString(sha) {
		return nil
	}
	apps := l.creds(ctx)
	if len(apps) == 0 {
		return nil
	}
	key, now := repo+"@"+sha, l.client.Now()
	l.mu.Lock()
	l.resetFor(apps)
	if at, seen := l.checked[key]; seen {
		c := l.commits[key]
		keep := pendingKeep
		if c != nil && (len(c.Pulls) > 0 || len(c.Issues) > 0 || (c.Source != nil && len(c.Source.Pulls)+len(c.Source.Issues) > 0)) {
			keep = commitKeep
		}
		if now.Sub(at) < keep {
			l.mu.Unlock()
			return c
		}
	}
	l.mu.Unlock()

	c, err := l.fetch(ctx, apps, repo, sha)
	if err != nil && !errors.Is(err, ErrRefused) {
		return nil // GitHub 에 닿지 못했다: 기억하지 않고 다음에 다시 묻는다
	}
	if c != nil {
		c.Source = l.source(ctx, apps, c)
	}
	if ctx.Err() != nil {
		return c // 시간이 다 돼 끝까지 찾지 못했다: 찾은 만큼만 주고, 기억하지 않아 다음에 마저 찾는다
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.checked) >= cacheMax {
		l.commits, l.checked = map[string]*Commit{}, map[string]time.Time{}
	}
	l.commits[key], l.checked[key] = c, now
	return c
}

// resetFor 는 앱을 더하거나 끊었으면 기억한 것을 모두 버린다: 어느 저장소를 누가 읽는지가 달라진다. l.mu 를 쥐고 부른다.
func (l *Linker) resetFor(apps []AppKey) {
	sig := ""
	for _, a := range apps {
		sig += strconv.FormatInt(a.ID, 10) + ","
	}
	if l.app != sig {
		l.app, l.commits, l.checked, l.installs, l.tokens = sig, map[string]*Commit{}, map[string]time.Time{}, map[string]install{}, map[int64]token{}
		l.repos, l.reposAt, l.hints, l.pulls, l.reviews = nil, time.Time{}, nil, map[string]pullSeen{}, map[string]reviewSeen{}
	}
}

// Changed 는 그 커밋 시점에 path 를 마지막으로 바꾼 커밋이다. 모르면 빈 문자열.
// Argo CD 는 저장소의 어느 커밋에든 동기화하므로, 배포 커밋이 그 앱과 상관없는 커밋일 수 있다 (다른 앱의 변경, 문서 수정).
func (l *Linker) Changed(ctx context.Context, repoURL, path, sha string) string {
	if l == nil || l.creds == nil {
		return ""
	}
	repo := l.client.RepoOf(repoURL)
	path = strings.Trim(path, "/")
	if repo == "" || path == "" || path == "." || !shaShape.MatchString(sha) {
		return ""
	}
	key := repo + "@" + sha + ":" + path
	l.mu.Lock()
	if v, ok := l.changes[key]; ok {
		l.mu.Unlock()
		return v
	}
	l.mu.Unlock()
	apps := l.creds(ctx)
	if len(apps) == 0 {
		return ""
	}
	tok, err := l.tokenFor(ctx, apps, repo)
	if err != nil || tok == "" {
		return ""
	}
	var list []struct {
		SHA string `json:"sha"`
	}
	q := url.Values{"sha": {sha}, "path": {path}, "per_page": {"1"}}
	if err := l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/commits?"+q.Encode(), tok, nil, &list); err != nil || len(list) == 0 {
		return ""
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.changes) >= cacheMax {
		l.changes = map[string]string{}
	}
	l.changes[key] = list[0].SHA
	return list[0].SHA
}

func (l *Linker) fetch(ctx context.Context, apps []AppKey, repo, sha string) (*Commit, error) {
	tok, err := l.tokenFor(ctx, apps, repo)
	if err != nil || tok == "" {
		return nil, err
	}
	var raw struct {
		SHA     string `json:"sha"`
		HTMLURL string `json:"html_url"`
		Commit  struct {
			Message string `json:"message"`
			Author  struct {
				Name string    `json:"name"`
				Date time.Time `json:"date"`
			} `json:"author"`
		} `json:"commit"`
		Author *struct {
			Login string `json:"login"`
		} `json:"author"`
		Files []patchFile `json:"files"`
	}
	var pulls []struct {
		Number   int        `json:"number"`
		Title    string     `json:"title"`
		HTMLURL  string     `json:"html_url"`
		MergedAt *time.Time `json:"merged_at"`
		Body     string     `json:"body"`
		User     struct {
			Login string `json:"login"`
		} `json:"user"`
	}
	// 커밋과 그 PR 을 함께 묻는다 (차례로 물으면 첫 조회가 그만큼 늦다). PR 을 못 읽어도 커밋은 보여 준다 (권한에 Pull requests 가 빠진 앱).
	pullsDone := make(chan error, 1)
	go func() {
		pullsDone <- l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/commits/"+sha+"/pulls?per_page=5", tok, nil, &pulls)
	}()
	err = l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/commits/"+sha, tok, nil, &raw)
	pullsErr := <-pullsDone
	if err != nil {
		return nil, err
	}
	title, _, _ := strings.Cut(raw.Commit.Message, "\n")
	c := &Commit{Repo: repo, SHA: raw.SHA, Title: clip(title, 200), Author: raw.Commit.Author.Name, At: raw.Commit.Author.Date.UTC(), URL: raw.HTMLURL, Pulls: []Pull{}, Issues: []Issue{}}
	if raw.Author != nil && raw.Author.Login != "" {
		c.Author = raw.Author.Login
	}
	c.added = addedTags(raw.SHA, raw.Files)
	if pullsErr == nil {
		for _, p := range pulls {
			c.Pulls = append(c.Pulls, Pull{Number: p.Number, Title: clip(p.Title, 200), URL: p.HTMLURL, Author: p.User.Login, MergedAt: p.MergedAt})
		}
	}
	// 이슈: 커밋 메시지의 #번호 전부와, PR 본문이 닫는다고 적은 번호. PR 자신의 번호는 뺀다 (squash 제목의 "(#12)").
	var refs []int
	add := func(text string, re *regexp.Regexp) {
		for _, m := range re.FindAllStringSubmatch(text, 8) {
			n, _ := strconv.Atoi(m[1])
			isPull := false
			for _, p := range c.Pulls {
				isPull = isPull || p.Number == n
			}
			if n > 0 && !isPull && !slices.Contains(refs, n) && len(refs) < 5 {
				refs = append(refs, n)
			}
		}
	}
	add(raw.Commit.Message, issueRef)
	for _, p := range pulls {
		add(p.Body, closesRef)
	}
	for _, n := range refs {
		var is struct {
			Number  int    `json:"number"`
			Title   string `json:"title"`
			HTMLURL string `json:"html_url"`
			State   string `json:"state"`
			User    struct {
				Login string `json:"login"`
			} `json:"user"`
			PullRequest *struct{} `json:"pull_request"`
		}
		// 이슈를 못 읽으면(권한 없음, 없는 번호) 그 번호만 건너뛴다
		if err := l.client.do(ctx, http.MethodGet, fmt.Sprintf("/repos/%s/issues/%d", repo, n), tok, nil, &is); err != nil {
			continue
		}
		if is.PullRequest != nil { // 번호가 PR 이다: 이 커밋을 넣은 PR 이 아니어도 참고로 보여 준다
			c.Pulls = append(c.Pulls, Pull{Number: is.Number, Title: clip(is.Title, 200), URL: is.HTMLURL, Author: is.User.Login})
			continue
		}
		c.Issues = append(c.Issues, Issue{Number: is.Number, Title: clip(is.Title, 200), URL: is.HTMLURL, State: is.State, Author: is.User.Login})
	}
	return c, nil
}

// source 는 커밋 제목에 적힌 다른 커밋을 찾는다. 같은 저장소를 먼저, 그다음 앱이 읽을 수 있는 다른 저장소를 본다 (다섯 곳까지).
// 배포 저장소의 커밋은 CI 가 만들어 PR 이 없고, 사람이 올린 PR 은 그 커밋이 가리키는 앱 저장소에 있다.
func (l *Linker) source(ctx context.Context, apps []AppKey, c *Commit) *Commit {
	ref := ""
	for _, m := range shaInText.FindAllString(c.Title, 4) {
		if !strings.HasPrefix(c.SHA, m) {
			ref = m
			break
		}
	}
	// 제목에 없으면 새로 넣은 이미지 태그 하나 (여러 개면 서로 다른 원본일 수 있어 따라가지 않는다)
	if ref == "" && len(c.added) == 1 {
		ref = c.added[0]
	}
	if ref == "" {
		return nil
	}
	l.mu.Lock()
	hint := l.hints[c.Repo]
	l.mu.Unlock()
	tried := map[string]bool{}
	try := func(repo string) *Commit {
		if repo == "" || tried[repo] || len(tried) >= 6 {
			return nil
		}
		tried[repo] = true
		src, err := l.fetch(ctx, apps, repo, ref)
		if err != nil || src == nil || src.SHA == c.SHA {
			return nil
		}
		l.mu.Lock()
		if l.hints == nil {
			l.hints = map[string]string{}
		}
		l.hints[c.Repo] = repo
		l.mu.Unlock()
		return src
	}
	// 지난번에 찾은 곳, 같은 저장소, 그다음 앱이 읽을 수 있는 나머지 순서로 본다
	for _, repo := range []string{hint, c.Repo} {
		if src := try(repo); src != nil {
			return src
		}
	}
	for _, repo := range l.readable(ctx, apps) {
		if src := try(repo); src != nil {
			return src
		}
	}
	return nil
}

// readable 은 앱이 읽을 수 있는 저장소들이다 (10분 기억).
func (l *Linker) readable(ctx context.Context, apps []AppKey) []string {
	now := l.client.Now()
	l.mu.Lock()
	if now.Sub(l.reposAt) < 10*time.Minute {
		defer l.mu.Unlock()
		return l.repos
	}
	l.mu.Unlock()
	var repos []string
	for _, a := range apps {
		list, err := l.client.Installations(ctx, a.ID, a.PEM)
		if err != nil {
			continue // 한 앱이 막혀도 다른 앱의 저장소는 본다
		}
		for _, in := range list {
			repos = append(repos, in.Repos...)
		}
	}
	if len(repos) == 0 {
		return nil
	}
	l.mu.Lock()
	l.repos, l.reposAt = repos, now
	l.mu.Unlock()
	return repos
}

// tokenFor 는 저장소가 속한 설치의 토큰이다. 어느 앱도 그 저장소에 설치되지 않았으면 빈 문자열.
func (l *Linker) tokenFor(ctx context.Context, apps []AppKey, repo string) (string, error) {
	now := l.client.Now()
	l.mu.Lock()
	in, known := l.installs[repo]
	l.mu.Unlock()
	if !known || now.Sub(in.at) > 10*time.Minute {
		in = install{at: now} // 모두 거절(404)하면 id 0: 설치되지 않았다
		for _, a := range apps {
			jwt, err := l.client.appJWT(a.ID, a.PEM)
			if err != nil {
				continue // 키가 깨진 앱: 다른 앱으로 본다
			}
			var raw struct {
				ID int64 `json:"id"`
			}
			err = l.client.do(ctx, http.MethodGet, "/repos/"+repo+"/installation", jwt, nil, &raw)
			if err != nil && !errors.Is(err, ErrRefused) {
				return "", err
			}
			if err == nil && raw.ID != 0 {
				in.id, in.app = raw.ID, a.ID
				break
			}
		}
		l.mu.Lock()
		l.installs[repo] = in
		l.mu.Unlock()
	}
	if in.id == 0 {
		return "", nil
	}
	l.mu.Lock()
	t, ok := l.tokens[in.id]
	l.mu.Unlock()
	if ok && t.until.After(now) {
		return t.value, nil
	}
	for _, a := range apps {
		if a.ID != in.app {
			continue
		}
		value, err := l.client.InstallationToken(ctx, a.ID, a.PEM, in.id)
		if err != nil {
			return "", err
		}
		l.mu.Lock()
		l.tokens[in.id] = token{value: value, until: now.Add(50 * time.Minute)}
		l.mu.Unlock()
		return value, nil
	}
	return "", nil
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// addedTags 는 변경(patch)에서 새로 들어간 줄의 커밋 번호 모양 태그를 겹치지 않게 모은다. 같은 번호의 짧은·긴 꼴은 하나로 본다.
type patchFile struct {
	Patch string `json:"patch"`
}

func addedTags(self string, files []patchFile) []string {
	var out []string
	for _, f := range files {
		for _, line := range strings.Split(f.Patch, "\n") {
			if !strings.HasPrefix(line, "+") || strings.HasPrefix(line, "+++") {
				continue
			}
			for _, m := range tagInLine.FindAllStringSubmatch(line, 4) {
				t := m[1]
				if strings.HasPrefix(self, t) || !hasLetterAndDigit(t) {
					continue
				}
				dup := false
				for i, o := range out {
					if strings.HasPrefix(o, t) || strings.HasPrefix(t, o) {
						dup = true
						if len(t) > len(o) {
							out[i] = t
						}
					}
				}
				if !dup {
					out = append(out, t)
				}
				if len(out) > 4 {
					return out
				}
			}
		}
	}
	return out
}

// hasLetterAndDigit 는 숫자만(포트 8080, 날짜 20261206)이거나 글자만(deadbeef 같은 낱말)인 것을 뺀다.
func hasLetterAndDigit(s string) bool {
	return strings.ContainsAny(s, "abcdef") && strings.ContainsAny(s, "0123456789")
}
