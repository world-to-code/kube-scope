package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 수정안: 챗봇(kube-chatops 같은 외부 프로그램)이 원인을 고치려고 낸 설정·코드 변경이다. KubeScope 는 만들거나 고치지 않고
// 받은 것을 보여 주기만 한다. 상태가 바뀔 때마다 받는 곳(/hooks/fixes)으로 통째로 오고, 같은 id 는 한 줄을 고친다.
//
// 보는 권한은 따로 두지 않는다: 그 수정안의 진행 글(place = 채널 글의 key)이 들어간 채널을 볼 수 있으면 본다.
// 진행 글이 채널에 없으면 (KubeScope 에 스레드 첫 글이 없어 답글이 버려진 옛 수정안) 같은 Slack 스레드의 보고서 카드가 있는 채널로 본다.
// 그 채널의 스레드 답글에서 이미 같은 바뀌는 줄을 보는 사람과 같은 범위다. 버튼도 그 진행 글의 버튼(channel.act)을 쓴다.

const (
	fixDiffMax    = 64 << 10
	fixHistoryMax = 100
	fixListMax    = 200
)

var (
	fixID      = regexp.MustCompile(`^[0-9a-f]{8,40}$`)
	fixState   = regexp.MustCompile(`^[a-z_]{1,30}$`)
	fixRepo    = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$`)
	fixKindRe  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]{0,62}$`)
	fixNameRe  = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$`)
	fixBranch  = regexp.MustCompile(`^[A-Za-z0-9_./-]{1,200}$`)
	fixCreator = regexp.MustCompile(`^([UW][A-Z0-9]{4,20}|kubescope:[0-9a-f-]{36})$`)
)

// FixTarget 은 수정안이 고치려는 리소스다 (조사가 본 것).
type FixTarget struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

// FixStep 은 수정안의 상태가 바뀐 기록 하나다. By 는 받을 때 `kubescope:<사용자 ID>` 나 Slack 사용자 ID 이고,
// 내보낼 때는 사람이 읽는 이름("dev", "Slack 사용자")으로 바꾼다.
type FixStep struct {
	At   time.Time `json:"at"`
	From string    `json:"from"`
	To   string    `json:"to"`
	Note string    `json:"note,omitempty"`
	By   string    `json:"by,omitempty"`
}

// FixIncoming 은 받는 곳에 들어오는 수정안이다.
type FixIncoming struct {
	ID         string      `json:"id"`
	State      string      `json:"state"`
	Label      string      `json:"label"`
	Terminal   bool        `json:"terminal"`
	Kind       string      `json:"kind"` // config | code
	Incident   *int64      `json:"incident"`
	Title      string      `json:"title"`
	Reason     string      `json:"reason"`
	Hypothesis string      `json:"hypothesis"`
	Repo       string      `json:"repo"`
	Path       string      `json:"path"`
	Branch     string      `json:"branch"`
	PR         *int        `json:"pr"`
	Attempts   int         `json:"attempts"`
	Error      string      `json:"error"`
	Targets    []FixTarget `json:"targets"`
	Changes    []string    `json:"changes"`
	Impact     []string    `json:"impact"`
	Diff       string      `json:"diff"`
	History    []FixStep   `json:"history"`
	Place      string      `json:"place"`  // 진행 글의 key (채널 글 fingerprint)
	Thread     string      `json:"thread"` // 진행 글이 달린 Slack 스레드 (그 스레드의 보고서 카드가 있는 채널에서도 보인다)
	CreatedBy  string      `json:"created_by"`
	CreatedAt  *time.Time  `json:"created_at"`
}

func clipRunes(s string, n int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n-1]) + "…"
}

func clipList(xs []string, n, w int) []string {
	out := []string{}
	for _, x := range xs {
		if len(out) == n {
			break
		}
		if x = clipRunes(x, w); x != "" {
			out = append(out, x)
		}
	}
	return out
}

// dotPart 는 "owner/repo" 의 한쪽이 . 이나 .. 인지다 (.github 같은 이름은 된다).
func dotPart(repo string) bool {
	for _, p := range strings.Split(repo, "/") {
		if p == "." || p == ".." {
			return true
		}
	}
	return false
}

// Clean 은 모양을 확인하고 길이를 줄인다. 틀린 모양(id, 상태, 저장소)이면 ErrInvalid.
func (f *FixIncoming) Clean() error {
	if !fixID.MatchString(f.ID) || !fixState.MatchString(f.State) || (f.Kind != "config" && f.Kind != "code") {
		return access.ErrInvalid
	}
	if f.Repo != "" && (!fixRepo.MatchString(f.Repo) || dotPart(f.Repo)) || f.Branch != "" && (!fixBranch.MatchString(f.Branch) || strings.Contains(f.Branch, "..")) || len(f.Place) > 100 || len(f.Thread) > 100 {
		return access.ErrInvalid
	}
	if f.PR != nil && *f.PR <= 0 || f.Attempts < 0 || f.Attempts > 100 {
		return access.ErrInvalid
	}
	if f.CreatedBy != "" && !fixCreator.MatchString(f.CreatedBy) {
		f.CreatedBy = ""
	}
	f.Label, f.Title, f.Reason = clipRunes(f.Label, 100), clipRunes(f.Title, 200), clipRunes(f.Reason, 300)
	f.Hypothesis, f.Error, f.Path = clipRunes(f.Hypothesis, 300), clipRunes(f.Error, 600), clipRunes(f.Path, 300)
	var targets []FixTarget
	for _, t := range f.Targets {
		if len(targets) < 5 && fixKindRe.MatchString(t.Kind) && fixNameRe.MatchString(t.Name) && (t.Namespace == "" || fixNameRe.MatchString(t.Namespace)) && len(t.Namespace) <= 63 {
			targets = append(targets, t)
		}
	}
	f.Targets = targets
	f.Changes, f.Impact = clipList(f.Changes, 50, 300), clipList(f.Impact, 10, 200)
	if len(f.Diff) > fixDiffMax {
		cut := fixDiffMax
		for cut > 0 && !utf8.RuneStart(f.Diff[cut]) {
			cut--
		}
		f.Diff = f.Diff[:cut] + "\n… (잘림)"
	}
	if len(f.History) > fixHistoryMax {
		f.History = f.History[len(f.History)-fixHistoryMax:]
	}
	for i := range f.History {
		h := &f.History[i]
		h.Note = clipRunes(h.Note, 300)
		if !fixCreator.MatchString(h.By) {
			h.By = ""
		}
		if !fixState.MatchString(h.To) || h.From != "" && !fixState.MatchString(h.From) {
			h.From, h.To = "", ""
		}
	}
	return nil
}

// SaveFix 는 받은 수정안을 저장한다. 같은 id 면 고친다. 채널에 묶인 받는 토큰은 넣지 못한다 (챗봇만).
func (s *Store) SaveFix(ctx context.Context, h Hook, f FixIncoming) error {
	if h.Channel != "" {
		return access.ErrDenied
	}
	if err := f.Clean(); err != nil {
		return err
	}
	j := func(v any) string { raw, _ := json.Marshal(v); return string(raw) }
	created := time.Now()
	if f.CreatedAt != nil {
		created = *f.CreatedAt
	}
	targets, changes, impact, history := f.Targets, f.Changes, f.Impact, f.History
	if targets == nil {
		targets = []FixTarget{}
	}
	if history == nil {
		history = []FixStep{}
	}
	_, err := s.pool.Exec(ctx, `
insert into fix_proposal (id, state, label, terminal, kind, incident, title, reason, hypothesis, repo, path, branch, pr, attempts, error,
  targets, changes, impact, diff, history, place, created_by, created_at, thread)
values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18::jsonb,$19,$20::jsonb,$21,$22,$23,$24)
on conflict (id) do update set state = excluded.state, label = excluded.label, terminal = excluded.terminal, kind = excluded.kind,
  incident = excluded.incident, title = excluded.title, reason = excluded.reason, hypothesis = excluded.hypothesis, repo = excluded.repo,
  path = excluded.path, branch = excluded.branch, pr = excluded.pr, attempts = excluded.attempts, error = excluded.error,
  targets = excluded.targets, changes = excluded.changes, impact = excluded.impact,
  diff = case when excluded.diff = '' then fix_proposal.diff else excluded.diff end, history = excluded.history,
  place = case when excluded.place = '' then fix_proposal.place else excluded.place end,
  thread = case when excluded.thread = '' then fix_proposal.thread else excluded.thread end,
  created_by = case when fix_proposal.created_by = '' then excluded.created_by else fix_proposal.created_by end, updated_at = now()`,
		f.ID, f.State, f.Label, f.Terminal, f.Kind, f.Incident, f.Title, f.Reason, f.Hypothesis, f.Repo, f.Path, f.Branch, f.PR, f.Attempts, f.Error,
		j(targets), j(changes), j(impact), f.Diff, j(history), f.Place, f.CreatedBy, created, f.Thread)
	if err != nil {
		return fmt.Errorf("수정안 저장: %w", err)
	}
	return nil
}

// Fix 는 화면에 보이는 수정안이다. Message 는 진행 글 (볼 수 있는 채널의 것, 버튼과 누른 표시가 여기에 있다).
type Fix struct {
	ID          string      `json:"id"`
	State       string      `json:"state"`
	Label       string      `json:"label"`
	Terminal    bool        `json:"terminal"`
	Kind        string      `json:"kind"`
	Incident    *int64      `json:"incident,omitempty"`
	Title       string      `json:"title"`
	Reason      string      `json:"reason,omitempty"`
	Hypothesis  string      `json:"hypothesis,omitempty"`
	Repo        string      `json:"repo,omitempty"`
	Path        string      `json:"path,omitempty"`
	Branch      string      `json:"branch,omitempty"`
	PR          *int        `json:"pr,omitempty"`
	Attempts    int         `json:"attempts"`
	Error       string      `json:"error,omitempty"`
	Targets     []FixTarget `json:"targets"`
	Changes     []string    `json:"changes"`
	Impact      []string    `json:"impact"`
	Diff        string      `json:"diff,omitempty"`
	History     []FixStep   `json:"history"`
	CreatedBy   string      `json:"createdBy"`  // 사람이 읽는 이름 (KubeScope 사용자 이름, "Slack 사용자")
	CreatedVia  string      `json:"createdVia"` // kubescope | slack | ""
	CreatedAt   time.Time   `json:"createdAt"`
	UpdatedAt   time.Time   `json:"updatedAt"`
	Channel     string      `json:"channel,omitempty"`
	ChannelName string      `json:"channelName,omitempty"`
	Message     *Message    `json:"message,omitempty"`
}

// FixFilter 는 목록 거르기다. Namespace·Kind·Name 은 대상 하나가 모두 맞아야 한다. Open 이면 끝나지 않은 것만.
type FixFilter struct {
	Namespace string
	Kind      string
	Name      string
	Open      bool
	Limit     int
}

const fixCols = `f.id, f.state, f.label, f.terminal, f.kind, f.incident, f.title, f.reason, f.hypothesis, f.repo, f.path, f.branch, f.pr, f.attempts,
  f.error, f.targets, f.changes, f.impact, f.history, f.created_by, coalesce(u.name, ''), f.created_at, f.updated_at`

func scanFix(r pgx.Row, more ...any) (Fix, error) {
	var f Fix
	var targets, changes, impact, history []byte
	var by, name string
	err := r.Scan(append([]any{&f.ID, &f.State, &f.Label, &f.Terminal, &f.Kind, &f.Incident, &f.Title, &f.Reason, &f.Hypothesis, &f.Repo, &f.Path,
		&f.Branch, &f.PR, &f.Attempts, &f.Error, &targets, &changes, &impact, &history, &by, &name, &f.CreatedAt, &f.UpdatedAt}, more...)...)
	_ = json.Unmarshal(targets, &f.Targets)
	_ = json.Unmarshal(changes, &f.Changes)
	_ = json.Unmarshal(impact, &f.Impact)
	_ = json.Unmarshal(history, &f.History)
	if f.Targets == nil {
		f.Targets = []FixTarget{}
	}
	if f.Changes == nil {
		f.Changes = []string{}
	}
	if f.Impact == nil {
		f.Impact = []string{}
	}
	if f.History == nil {
		f.History = []FixStep{}
	}
	switch {
	case strings.HasPrefix(by, "kubescope:"):
		f.CreatedVia, f.CreatedBy = "kubescope", name
		if name == "" {
			f.CreatedBy = "KubeScope 사용자"
		}
	case by != "":
		f.CreatedVia, f.CreatedBy = "slack", "Slack 사용자"
	}
	return f, err
}

// nameSteps 는 기록의 누른 사람 ID 를 사람이 읽는 이름으로 바꾼다 (ID 는 내보내지 않는다).
func (s *Store) nameSteps(ctx context.Context, fixes []Fix) error {
	ids := []string{}
	for _, f := range fixes {
		for _, h := range f.History {
			if id, ok := strings.CutPrefix(h.By, "kubescope:"); ok {
				ids = append(ids, id)
			}
		}
	}
	names := map[string]string{}
	if len(ids) > 0 {
		rows, err := s.pool.Query(ctx, `select id::text, name from access_user where id::text = any($1)`, ids)
		if err != nil {
			return fmt.Errorf("기록의 이름: %w", err)
		}
		for rows.Next() {
			var id, name string
			if err := rows.Scan(&id, &name); err != nil {
				rows.Close()
				return fmt.Errorf("기록의 이름: %w", err)
			}
			names[id] = name
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return fmt.Errorf("기록의 이름: %w", err)
		}
	}
	for i := range fixes {
		for j := range fixes[i].History {
			h := &fixes[i].History[j]
			switch id, ok := strings.CutPrefix(h.By, "kubescope:"); {
			case ok && names[id] != "":
				h.By = names[id]
			case ok:
				h.By = "KubeScope 사용자"
			case h.By != "":
				h.By = "Slack 사용자"
			}
		}
	}
	return nil
}

// visibleChannels 는 볼 수 있는 채널 ID 와 이름, "기타 알림" 을 볼 수 있는지다.
func (s *Store) visibleChannels(ctx context.Context, who Actor) ([]string, map[string]string, bool, error) {
	chans, err := s.Channels(ctx, who)
	if err != nil {
		return nil, nil, false, err
	}
	ids, names, unsorted := []string{}, map[string]string{}, false
	for _, c := range chans {
		names[c.ID] = c.Name
		if c.ID == UnsortedChannel {
			unsorted = true
		} else {
			ids = append(ids, c.ID)
		}
	}
	return ids, names, unsorted, nil
}

// 진행 글이 볼 수 있는 채널에 있는 수정안. 진행 글은 그 채널의 첫 것 (채널 ID 순).
const fixVisible = `
from fix_proposal f
left join access_user u on f.created_by = 'kubescope:' || u.id::text
join lateral (
  select coalesce(m.channel_id::text, '` + UnsortedChannel + `') ch, case when m.fingerprint = f.place then m.id else 0 end mid from channel_message m
  where m.kind = 'bot' and (m.fingerprint = f.place and f.place <> '' or m.thread = f.thread and f.thread <> '' and m.parent = '')
    and (m.channel_id::text = any($1) or ($2 and m.channel_id is null))
  order by m.fingerprint = f.place desc, m.channel_id nulls last, m.id limit 1) v on true`

// Fixes 는 볼 수 있는 수정안을 최근에 바뀐 것부터 준다 (diff 는 빼고).
func (s *Store) Fixes(ctx context.Context, who Actor, filter FixFilter) ([]Fix, error) {
	ids, names, unsorted, err := s.visibleChannels(ctx, who)
	if err != nil {
		return nil, err
	}
	if filter.Limit <= 0 || filter.Limit > fixListMax {
		filter.Limit = fixListMax
	}
	rows, err := s.pool.Query(ctx, `select `+fixCols+`, v.ch `+fixVisible+`
where (($3 = '' and $6 = '' and $7 = '') or exists (select 1 from jsonb_array_elements(f.targets) t
  where ($3 = '' or t->>'namespace' = $3) and ($6 = '' or t->>'kind' = $6) and ($7 = '' or t->>'name' = $7)))
  and (not $4 or not f.terminal)
order by f.updated_at desc limit $5`, ids, unsorted, filter.Namespace, filter.Open, filter.Limit, filter.Kind, filter.Name)
	if err != nil {
		return nil, fmt.Errorf("수정안 목록: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Fix, error) {
		var ch string
		f, err := scanFix(r, &ch)
		f.Channel, f.ChannelName = ch, names[ch]
		return f, err
	})
	if err != nil {
		return nil, fmt.Errorf("수정안 목록: %w", err)
	}
	if err := s.nameSteps(ctx, out); err != nil {
		return nil, err
	}
	return out, nil
}

// FixDetail 은 수정안 하나와 diff, 진행 글(버튼)이다. 볼 수 없으면 ErrNotFound.
func (s *Store) FixDetail(ctx context.Context, who Actor, id string) (Fix, error) {
	if !fixID.MatchString(id) {
		return Fix{}, access.ErrNotFound
	}
	ids, names, unsorted, err := s.visibleChannels(ctx, who)
	if err != nil {
		return Fix{}, err
	}
	var ch string
	var mid int64
	var diff string
	f, err := scanFix(s.pool.QueryRow(ctx, `select `+fixCols+`, v.ch, v.mid, f.diff `+fixVisible+` where f.id = $3`, ids, unsorted, id), &ch, &mid, &diff)
	if errors.Is(err, pgx.ErrNoRows) {
		return Fix{}, access.ErrNotFound
	}
	if err != nil {
		return Fix{}, fmt.Errorf("수정안 조회: %w", err)
	}
	f.Channel, f.ChannelName, f.Diff = ch, names[ch], diff
	one := []Fix{f}
	if err := s.nameSteps(ctx, one); err != nil {
		return Fix{}, err
	}
	f = one[0]
	m, err := scanMessage(s.pool.QueryRow(ctx, `select `+messageCols+` from channel_message where id = $1`, mid))
	if err == nil {
		f.Message = &m
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return Fix{}, fmt.Errorf("수정안 진행 글: %w", err)
	}
	return f, nil
}
