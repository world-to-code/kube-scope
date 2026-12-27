package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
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
// 그 채널의 스레드 답글에서 이미 같은 바뀌는 줄을 보는 사람과 같은 범위다.
//
// 버튼은 수정안이 직접 갖는다 (챗봇이 상태마다 보내는 [PR 올리기]·[버리기] 같은 것). 그 채널의 챗봇 조치 승인(channel.act)이 있으면
// 수정안 화면에서 누른다. 누른 것은 채널 버튼과 같은 길(channel_action)로 챗봇에게 가고, 챗봇은 Slack 진행 글에서 누른 것처럼 처리한다.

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
	fixSlack   = regexp.MustCompile(`^[CDG][A-Z0-9]{4,20}$`)
)

// 수정안 버튼은 4개까지, 수정안 버튼 이름(act_fix_ 로 시작)만 받는다.
const fixActionsMax = 4

var fixActionID = regexp.MustCompile(`^act_fix_[a-z_]{1,30}$`)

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
	Slack      string      `json:"slack"`  // 진행 글이 있는 Slack 채널 ID (수정안 화면의 버튼을 그 글에서 누른 것처럼 넘긴다)
	Actions    []BotAction `json:"actions"`
	CreatedBy  string      `json:"created_by"`
	CreatedAt  *time.Time  `json:"created_at"`
	// 반영했는데 나아지지 않았을 때의 원인 분석, 다시 고치기로 이어진 앞(previous, 처음부터 차례로)과 뒤(next) 수정안
	Retro    *FixRetro `json:"retro"`
	Previous []string  `json:"previous"`
	Next     string    `json:"next"`
	// 조사 근거, 챗봇이 돌린 검사, 반영 확인 기준과 값 (화면이 문제 → 검사 → 반영 확인으로 보인다)
	Report *FixReport `json:"report"`
	// 댓글로 다시 쓴 결과: 몇 번째인지와 댓글마다 챗봇의 답 (fix_talk.go)
	Review *FixRewrite `json:"review"`
}

// FixReport 는 수정안이 무엇을 근거로 무엇을 검사했고, 반영 뒤 무엇으로 판정하는지다.
type FixReport struct {
	Subject  string     `json:"subject"`
	Category string     `json:"category"`
	Evidence []FixFact  `json:"evidence"`
	Frames   []string   `json:"frames"`
	Checks   []FixCheck `json:"checks"`
	Verify   *FixVerify `json:"verify,omitempty"`
}

// FixFact 는 수정안을 만들 때 본 조사 근거 하나다 (도구 이름, 요약, KST 시각).
type FixFact struct {
	Source  string `json:"source"`
	Summary string `json:"summary"`
	At      string `json:"at,omitempty"`
}

// FixCheck 는 챗봇이 PR 전에 돌린 검사 하나다. Result 는 pass · running · wait.
type FixCheck struct {
	Name   string `json:"name"`
	Detail string `json:"detail"`
	Result string `json:"result"`
}

// FixVerify 는 반영 확인 기준(PromQL, 비교, 기준값, 창)과 수정 전·반영 뒤 판정 줄이다.
type FixVerify struct {
	Query       string     `json:"query"`
	Op          string     `json:"op"`
	Threshold   float64    `json:"threshold"`
	Window      string     `json:"window"`
	WaitMinutes int        `json:"waitMinutes"`
	From        *time.Time `json:"from,omitempty"`
	Before      string     `json:"before,omitempty"`
	After       string     `json:"after,omitempty"`
}

var fixCheckResults = map[string]bool{"pass": true, "running": true, "wait": true, "fail": true}
var fixOps = map[string]bool{"<": true, "<=": true, ">": true, ">=": true}

// clean 은 길이를 줄이고 모르는 값은 뺀다. 남는 것이 없으면 nil.
func (r *FixReport) clean() *FixReport {
	if r == nil {
		return nil
	}
	out := FixReport{Subject: clipRunes(r.Subject, 200), Category: clipRunes(r.Category, 20), Evidence: []FixFact{}, Frames: clipList(r.Frames, 5, 200), Checks: []FixCheck{}}
	for _, e := range r.Evidence {
		if len(out.Evidence) < 8 && strings.TrimSpace(e.Summary) != "" {
			out.Evidence = append(out.Evidence, FixFact{Source: clipRunes(e.Source, 40), Summary: clipRunes(e.Summary, 300), At: clipRunes(e.At, 20)})
		}
	}
	for _, c := range r.Checks {
		if len(out.Checks) < 6 && fixCheckResults[c.Result] && strings.TrimSpace(c.Name) != "" {
			out.Checks = append(out.Checks, FixCheck{Name: clipRunes(c.Name, 60), Detail: clipRunes(c.Detail, 200), Result: c.Result})
		}
	}
	if v := r.Verify; v != nil && fixOps[v.Op] && strings.TrimSpace(v.Query) != "" {
		out.Verify = &FixVerify{Query: clipRunes(v.Query, 500), Op: v.Op, Threshold: v.Threshold, Window: clipRunes(v.Window, 10),
			WaitMinutes: max(0, min(v.WaitMinutes, 24*60)), From: v.From, Before: clipRunes(v.Before, 200), After: clipRunes(v.After, 200)}
	}
	return &out
}

// FixRetro 는 반영했는데 나아지지 않은 수정안의 원인 분석이다 (챗봇이 지표 전후·이벤트·로그로 쓴 것).
type FixRetro struct {
	Cause          string        `json:"cause"`
	CauseLabel     string        `json:"causeLabel"`
	Summary        string        `json:"summary"`
	Evidence       []FixEvidence `json:"evidence"`
	Recommend      string        `json:"recommend"`
	RecommendLabel string        `json:"recommendLabel"`
	NextHypothesis string        `json:"nextHypothesis,omitempty"`
	Before         string        `json:"before,omitempty"`
	After          string        `json:"after,omitempty"`
	CanRework      bool          `json:"canRework"`
	ReworkLeft     int           `json:"reworkLeft"`
}

// FixEvidence 는 원인 분석의 근거 하나다.
type FixEvidence struct {
	Source  string `json:"source"`
	Summary string `json:"summary"`
}

// UnmarshalJSON 은 챗봇이 보내는 snake_case 를 받는다 (화면에는 camelCase 로 낸다).
func (r *FixRetro) UnmarshalJSON(b []byte) error {
	var in struct {
		Cause          string        `json:"cause"`
		CauseLabel     string        `json:"cause_label"`
		Summary        string        `json:"summary"`
		Evidence       []FixEvidence `json:"evidence"`
		Recommend      string        `json:"recommend"`
		RecommendLabel string        `json:"recommend_label"`
		NextHypothesis string        `json:"next_hypothesis"`
		Before         string        `json:"before"`
		After          string        `json:"after"`
		CanRework      bool          `json:"can_rework"`
		ReworkLeft     int           `json:"rework_left"`
		// 저장해 둔 것을 다시 읽을 때 (camelCase)
		CauseLabel2     string `json:"causeLabel"`
		RecommendLabel2 string `json:"recommendLabel"`
		NextHypothesis2 string `json:"nextHypothesis"`
		CanRework2      bool   `json:"canRework"`
		ReworkLeft2     int    `json:"reworkLeft"`
	}
	if err := json.Unmarshal(b, &in); err != nil {
		return err
	}
	*r = FixRetro{Cause: in.Cause, CauseLabel: in.CauseLabel + in.CauseLabel2, Summary: in.Summary, Evidence: in.Evidence, Recommend: in.Recommend,
		RecommendLabel: in.RecommendLabel + in.RecommendLabel2, NextHypothesis: in.NextHypothesis + in.NextHypothesis2, Before: in.Before, After: in.After,
		CanRework: in.CanRework || in.CanRework2, ReworkLeft: in.ReworkLeft + in.ReworkLeft2}
	return nil
}

var fixCauses = map[string]bool{"hypothesis_wrong": true, "change_too_small": true, "not_effective": true, "measure_wrong": true, "other": true}
var fixRecommends = map[string]bool{"build_on": true, "undo": true, "revert": true}

// clean 은 모르는 갈래면 nil, 아니면 길이를 줄인 분석이다.
func (r *FixRetro) clean() *FixRetro {
	if r == nil || !fixCauses[r.Cause] || r.Recommend != "" && !fixRecommends[r.Recommend] {
		return nil
	}
	out := *r
	out.CauseLabel, out.Summary, out.RecommendLabel = clipRunes(r.CauseLabel, 40), clipRunes(r.Summary, 500), clipRunes(r.RecommendLabel, 60)
	out.NextHypothesis, out.Before, out.After = clipRunes(r.NextHypothesis, 300), clipRunes(r.Before, 200), clipRunes(r.After, 200)
	out.Evidence = []FixEvidence{}
	for _, e := range r.Evidence {
		if len(out.Evidence) < 5 && strings.TrimSpace(e.Summary) != "" {
			out.Evidence = append(out.Evidence, FixEvidence{Source: clipRunes(e.Source, 40), Summary: clipRunes(e.Summary, 300)})
		}
	}
	out.ReworkLeft = max(0, min(out.ReworkLeft, 10))
	return &out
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
	if f.Slack != "" && !fixSlack.MatchString(f.Slack) {
		return access.ErrInvalid
	}
	f.Actions = cleanFixActions(f.Actions, f.ID)
	f.Retro = f.Retro.clean()
	f.Report = f.Report.clean()
	f.Review = f.Review.clean()
	if f.Next != "" && !fixID.MatchString(f.Next) {
		f.Next = ""
	}
	prev := []string{}
	for _, p := range f.Previous {
		if len(prev) < 10 && fixID.MatchString(p) && p != f.ID {
			prev = append(prev, p)
		}
	}
	f.Previous = prev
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

// cleanFixActions 는 수정안 버튼만 남긴다: 이름이 맞고, 값이 그 수정안 id 이고, 같은 이름은 한 번. 문구는 줄인다.
func cleanFixActions(in []BotAction, id string) []BotAction {
	out := []BotAction{}
	seen := map[string]bool{}
	for _, a := range in {
		if len(out) == fixActionsMax || !fixActionID.MatchString(a.ID) || a.Value != id || seen[a.ID] {
			continue
		}
		seen[a.ID] = true
		a.Label = clipRunes(a.Label, 30)
		if a.Label == "" {
			continue
		}
		if a.Style != "primary" && a.Style != "danger" {
			a.Style = ""
		}
		if c := a.Confirm; c != nil {
			c.Title, c.Text, c.OK = clipRunes(c.Title, 60), clipRunes(c.Text, 300), clipRunes(c.OK, 20)
			if c.Text == "" {
				a.Confirm = nil
			}
		}
		out = append(out, a)
	}
	return out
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
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("수정안 저장: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	_, err = tx.Exec(ctx, `
insert into fix_proposal (id, state, label, terminal, kind, incident, title, reason, hypothesis, repo, path, branch, pr, attempts, error,
  targets, changes, impact, diff, history, place, created_by, created_at, thread, slack, actions, retro, previous, next_fix, report)
values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb,$18::jsonb,$19,$20::jsonb,$21,$22,$23,$24,$25,$26::jsonb,$27::jsonb,$28::jsonb,$29,$30::jsonb)
on conflict (id) do update set state = excluded.state, label = excluded.label, terminal = excluded.terminal, kind = excluded.kind,
  incident = excluded.incident, title = excluded.title, reason = excluded.reason, hypothesis = excluded.hypothesis, repo = excluded.repo,
  path = excluded.path, branch = excluded.branch, pr = excluded.pr, attempts = excluded.attempts, error = excluded.error,
  targets = excluded.targets, changes = excluded.changes, impact = excluded.impact,
  diff = case when excluded.diff = '' then fix_proposal.diff else excluded.diff end, history = excluded.history,
  place = case when excluded.place = '' then fix_proposal.place else excluded.place end,
  thread = case when excluded.thread = '' then fix_proposal.thread else excluded.thread end,
  slack = case when excluded.slack = '' then fix_proposal.slack else excluded.slack end, actions = excluded.actions,
  retro = coalesce(excluded.retro, fix_proposal.retro), report = coalesce(excluded.report, fix_proposal.report), previous = excluded.previous,
  next_fix = case when excluded.next_fix = '' then fix_proposal.next_fix else excluded.next_fix end,
  created_by = case when fix_proposal.created_by = '' then excluded.created_by else fix_proposal.created_by end, updated_at = now()`,
		f.ID, f.State, f.Label, f.Terminal, f.Kind, f.Incident, f.Title, f.Reason, f.Hypothesis, f.Repo, f.Path, f.Branch, f.PR, f.Attempts, f.Error,
		j(targets), j(changes), j(impact), f.Diff, j(history), f.Place, f.CreatedBy, created, f.Thread, f.Slack, j(f.Actions), retroJSON(f.Retro), j(f.Previous), f.Next, jsonOrNil(f.Report))
	if err != nil {
		return fmt.Errorf("수정안 저장: %w", err)
	}
	if err := saveRewrite(ctx, tx, f.ID, f.Review); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("수정안 저장: %w", err)
	}
	return nil
}

func jsonOrNil(r *FixReport) *string {
	if r == nil {
		return nil
	}
	raw, _ := json.Marshal(r)
	s := string(raw)
	return &s
}

func retroJSON(r *FixRetro) *string {
	if r == nil {
		return nil
	}
	raw, _ := json.Marshal(r)
	s := string(raw)
	return &s
}

// Fix 는 화면에 보이는 수정안이다. Actions 는 지금 누를 수 있는 버튼, Acting 은 누른 뒤 챗봇이 처리하는 중인 것이다.
// Message 는 진행 글 (볼 수 있는 채널에 있을 때).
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
	Actions     []BotAction `json:"actions"`
	Acting      *Acting     `json:"acting,omitempty"`
	Retro       *FixRetro   `json:"retro,omitempty"`
	Report      *FixReport  `json:"report,omitempty"`
	Previous    []string    `json:"previous"`
	Next        string      `json:"next,omitempty"`
	Message     *Message    `json:"message,omitempty"`
	Invited     bool        `json:"invited,omitempty"` // 초안 논의에 초대받았다 (채널을 못 봐도 이 수정안만 본다)
	News        int         `json:"news,omitempty"`    // 초안 논의의 새 글 수 (논의에 든 사람에게만)
	// 상세에만: 이 수정안의 근거인 조사. 진행 글이 달린 스레드의 첫 글(보고서 카드)과, 수정안을 만들기 전에 그 아래 달린 답글(상세 조사).
	Investigation []Message `json:"investigation,omitempty"`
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
  f.error, f.targets, f.changes, f.impact, f.history, f.created_by, coalesce(u.name, ''), f.created_at, f.updated_at,
  case when f.slack <> '' and f.place <> '' or coalesce(v.mid, 0) <> 0 then f.actions else '[]' end,
  (select jsonb_build_object('action', a.action_id, 'by', coalesce(au.name, ''), 'status', a.status, 'at', a.created_at)
   from channel_action a left join access_user au on au.id = a.user_id
   where a.fix_id = f.id and a.created_at > f.updated_at order by a.id desc limit 1),
  f.retro, f.previous, f.next_fix, f.report, fm.user_id is not null, coalesce(nw.n, 0)`

func scanFix(r pgx.Row, more ...any) (Fix, error) {
	var f Fix
	var targets, changes, impact, history, actions, acting, retro, previous, report []byte
	var by, name string
	err := r.Scan(append([]any{&f.ID, &f.State, &f.Label, &f.Terminal, &f.Kind, &f.Incident, &f.Title, &f.Reason, &f.Hypothesis, &f.Repo, &f.Path,
		&f.Branch, &f.PR, &f.Attempts, &f.Error, &targets, &changes, &impact, &history, &by, &name, &f.CreatedAt, &f.UpdatedAt, &actions, &acting,
		&retro, &previous, &f.Next, &report, &f.Invited, &f.News}, more...)...)
	if len(report) > 0 {
		f.Report = &FixReport{}
		if json.Unmarshal(report, f.Report) != nil {
			f.Report = nil
		}
	}
	if len(retro) > 0 {
		f.Retro = &FixRetro{}
		if json.Unmarshal(retro, f.Retro) != nil {
			f.Retro = nil
		}
	}
	_ = json.Unmarshal(previous, &f.Previous)
	if f.Previous == nil {
		f.Previous = []string{}
	}
	_ = json.Unmarshal(actions, &f.Actions)
	if f.Actions == nil {
		f.Actions = []BotAction{}
	}
	if len(acting) > 0 {
		f.Acting = &Acting{}
		_ = json.Unmarshal(acting, f.Acting)
	}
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

// visibleChannels 는 볼 수 있는 채널 ID 와 이름, "기타 알림" 을 볼 수 있는지, 채널마다 볼 수 있는 글의 범위다.
func (s *Store) visibleChannels(ctx context.Context, who Actor) ([]string, map[string]string, bool, channelView, error) {
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return nil, nil, false, channelView{}, err
	}
	chans, err := s.Channels(ctx, who)
	if err != nil {
		return nil, nil, false, channelView{}, err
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
	return ids, names, unsorted, viewOf(st, who.ID, access.ChannelView), nil
}

// 진행 글이 볼 수 있는 채널에 있거나, 초안 논의에 초대받은 수정안 ($3 = 보는 사람). 진행 글은 그 채널의 첫 것 (채널 ID 순).
// where 에 fixSeen 을 함께 쓴다.
// seen 은 채널 글의 범위(channelView.sql) 조건이다.
func fixVisible(seen string) string {
	return `
from fix_proposal f
left join access_user u on f.created_by = 'kubescope:' || u.id::text
left join fix_member fm on fm.fix_id = f.id and fm.user_id::text = $3
left join lateral (
  select coalesce(m.channel_id::text, '` + UnsortedChannel + `') ch, case when m.fingerprint = f.place then m.id else 0 end mid from channel_message m
  where m.kind = 'bot' and (m.fingerprint = f.place and f.place <> '' or m.thread = f.thread and f.thread <> '' and m.parent = '')
    and (m.channel_id::text = any($1) or ($2 and m.channel_id is null)) and ` + seen + `
  order by m.fingerprint = f.place desc, m.channel_id nulls last, m.id limit 1) v on true` + fixNews
}

const fixSeen = `(v.ch is not null or fm.user_id is not null)`

// Fixes 는 볼 수 있는 수정안을 최근에 바뀐 것부터 준다 (diff 는 빼고).
func (s *Store) Fixes(ctx context.Context, who Actor, filter FixFilter) ([]Fix, error) {
	ids, names, unsorted, view, err := s.visibleChannels(ctx, who)
	if err != nil {
		return nil, err
	}
	if filter.Limit <= 0 || filter.Limit > fixListMax {
		filter.Limit = fixListMax
	}
	rows, err := s.pool.Query(ctx, `select `+fixCols+`, coalesce(v.ch, '') `+fixVisible(view.sql("$9", "$3"))+`
where `+fixSeen+` and (($8 = '' and $6 = '' and $7 = '') or exists (select 1 from jsonb_array_elements(f.targets) t
  where ($8 = '' or t->>'namespace' = $8) and ($6 = '' or t->>'kind' = $6) and ($7 = '' or t->>'name' = $7)))
  and (not $4 or not f.terminal)
order by f.updated_at desc limit $5`, ids, unsorted, who.ID, filter.Open, filter.Limit, filter.Kind, filter.Name, filter.Namespace, view.arg())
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
	ids, names, unsorted, view, err := s.visibleChannels(ctx, who)
	if err != nil {
		return Fix{}, err
	}
	var ch string
	var mid int64
	var diff, thread string
	f, err := scanFix(s.pool.QueryRow(ctx, `select `+fixCols+`, coalesce(v.ch, ''), coalesce(v.mid, 0), f.diff, f.thread `+fixVisible(view.sql("$5", "$3"))+` where f.id = $4 and `+fixSeen, ids, unsorted, who.ID, id, view.arg()), &ch, &mid, &diff, &thread)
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
	m, err := scanMessage(s.pool.QueryRow(ctx, `select `+messageCols+` from channel_message m where id = $1`, mid))
	if err == nil {
		f.Message = &m
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return Fix{}, fmt.Errorf("수정안 진행 글: %w", err)
	}
	if f.Channel == "" { // 초대만 받았다: 채널의 조사 글은 채널을 볼 수 있는 사람의 것
		return f, nil
	}
	if f.Investigation, err = s.fixInvestigation(ctx, f, thread); err != nil {
		return Fix{}, err
	}
	return f, nil
}

const investigationMax = 20

// fixInvestigation 은 수정안이 보이는 채널에서 진행 글이 달린 스레드의 첫 글과, 수정안을 만들기 전에 달린 답글이다.
// 다른 수정안의 진행 글은 뺀다. 첫 글은 진행 글의 위 글(parent), 진행 글이 이 채널에 없으면 같은 Slack 스레드의 첫 글이다.
func (s *Store) fixInvestigation(ctx context.Context, f Fix, thread string) ([]Message, error) {
	var channel *string
	if f.Channel != UnsortedChannel {
		channel = &f.Channel
	}
	parent := ""
	if f.Message != nil {
		parent = f.Message.Parent
	}
	rows, err := s.pool.Query(ctx, `
with root as (
  select id, fingerprint, channel_id from channel_message
  where kind = 'bot' and parent = '' and channel_id is not distinct from $1::uuid
    and (fingerprint = $2 and $2 <> '' or thread = $3 and $3 <> '')
  order by fingerprint = $2 desc, id limit 1)
select `+messageCols+` from channel_message m where id in (
  select id from root
  union all
  select m.id from channel_message m join root r on m.parent = r.fingerprint and m.channel_id is not distinct from r.channel_id
  where m.kind = 'bot' and m.created_at < $4 and r.fingerprint <> ''
    and not exists (select 1 from fix_proposal p where p.place = m.fingerprint and p.place <> ''))
order by id limit $5`, channel, parent, thread, f.CreatedAt, investigationMax)
	if err != nil {
		return nil, fmt.Errorf("수정안 조사: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Message, error) { return scanMessage(r) })
	if err != nil {
		return nil, fmt.Errorf("수정안 조사: %w", err)
	}
	return out, nil
}

// ActFix 는 수정안 화면에서 버튼을 누른다. 수정안이 보이는 채널의 챗봇 조치 승인(channel.act, "기타 알림" 은 최고 관리자)이 있어야 한다.
// 채널 버튼과 같이 감사 기록에 남고, 챗봇이 가져가 Slack 진행 글에서 누른 것처럼 처리한다. 처리하면 수정안이 새 상태로 다시 온다.
func (s *Store) ActFix(ctx context.Context, who Actor, id, action string) error {
	if action == FixRewriteAction { // 댓글을 골라야 한다: ReviseFix
		return access.ErrInvalid
	}
	return s.pressFix(ctx, who, id, action, nil)
}

// pressFix 는 버튼을 누른 것으로 적는다. value 가 있으면 버튼의 값 대신 그것이 만든 값을 넘긴다.
func (s *Store) pressFix(ctx context.Context, who Actor, id, action string, value func(tx pgx.Tx, detail map[string]any) (string, error)) error {
	f, err := s.FixDetail(ctx, who, id) // 볼 수 없으면 ErrNotFound
	if err != nil {
		return err
	}
	c := change{action: "fix.act", target: f.Channel, detail: map[string]any{"fix": id, "action": action}}
	_, err = s.changeAccess(ctx, who, c, func(tx pgx.Tx, st *access.State) (string, error) {
		if !access.Catalog[access.ChannelAct].Ready {
			return "", access.ErrDenied
		}
		if err := mayActFix(ctx, tx, st, who.ID, f); err != nil {
			return "", err
		}
		var raw []byte
		var slack, place string
		err := tx.QueryRow(ctx, `select actions, slack, place from fix_proposal where id = $1 for update`, id).Scan(&raw, &slack, &place)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", access.ErrNotFound
		}
		if err != nil {
			return "", fmt.Errorf("수정안 조회: %w", err)
		}
		var actions []BotAction
		_ = json.Unmarshal(raw, &actions)
		var picked *BotAction
		for i := range actions {
			if actions[i].ID == action {
				picked = &actions[i]
			}
		}
		var message *int64
		if f.Message != nil {
			message = &f.Message.ID
		}
		if picked == nil || (slack == "" || place == "") && message == nil {
			return "", access.ErrInvalid // 버튼이 없어졌다 (이미 처리되어 상태가 바뀜), 또는 넘길 Slack 글을 모른다
		}
		c.detail["label"] = picked.Label
		send := picked.Value
		if value != nil {
			if send, err = value(tx, c.detail); err != nil {
				return "", err
			}
		}
		var recent bool
		if err := tx.QueryRow(ctx, `select exists (select 1 from channel_action where (fix_id = $1 or message_id = $2) and action_id = $3 and created_at > $4)`,
			id, message, action, time.Now().Add(-actRepeatWait)).Scan(&recent); err != nil {
			return "", fmt.Errorf("버튼 기록 조회: %w", err)
		}
		if recent {
			return "", ErrTooMany // 두 번 누름, 또는 다른 사람이 방금 누름 (채널 글에서 누른 것도 센다)
		}
		var aid int64
		if err := tx.QueryRow(ctx, `insert into channel_action (message_id, fix_id, action_id, value, user_id) values ($1, $2, $3, $4, $5) returning id`,
			message, id, action, send, who.ID).Scan(&aid); err != nil {
			return "", fmt.Errorf("버튼 기록 저장: %w", err)
		}
		return strconv.FormatInt(aid, 10), nil
	})
	return err
}
