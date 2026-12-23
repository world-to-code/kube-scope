package store

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// ErrInvalidRule 은 규칙의 조건이나 기준이 맞지 않는다는 뜻이다.
var ErrInvalidRule = errors.New("invalid rule")

// 관리자가 만들 수 있는 규칙의 수
const maxCustomRules = 50

// RuleDef 는 관리자가 화면에서 만든 규칙의 조건이다. 같은 칸의 값은 "또는", 칸끼리는 "그리고" 다.
// 값은 SQL 로 붙이지 않고 인자로 넘긴다. Actions 는 끝이 * 면 앞부분이 같은 것이다 (pod.exec*).
type RuleDef struct {
	Title       string   `json:"title"`
	Description string   `json:"description,omitempty"`
	Sources     []string `json:"sources,omitempty"`
	Categories  []string `json:"categories,omitempty"`
	Outcomes    []string `json:"outcomes,omitempty"`
	ActorKinds  []string `json:"actorKinds,omitempty"`
	Actions     []string `json:"actions,omitempty"`
	Namespaces  []string `json:"namespaces,omitempty"`
	Kinds       []string `json:"kinds,omitempty"`
	Actors      []string `json:"actors,omitempty"`
	// MinSeverity 는 근거 이벤트의 심각도가 이 이상인 것만 센다.
	MinSeverity string `json:"minSeverity,omitempty"`
	// GroupBy 는 경보를 묶는 열쇠다: actor, source_ip, namespace, resource, node, action.
	GroupBy string `json:"groupBy"`
}

// RuleLimits 는 규칙의 기준이다. 기본 규칙은 이것만 바꿀 수 있다.
type RuleLimits struct {
	Threshold     int    `json:"threshold"`
	WindowSeconds int    `json:"windowSeconds"`
	Severity      string `json:"severity"`
}

var (
	ruleSources    = []string{"kubescope", "k8s-audit", "k8s-event"}
	ruleCategories = []string{"auth", "access", "read", "change", "exec", "runtime"}
	ruleOutcomes   = []string{"allowed", "denied", "failed"}
	ruleActorKinds = []string{"user", "serviceaccount", "system", "chatbot"}
	ruleSeverities = []string{"info", "low", "medium", "high", "critical"}
)

// groupKeys 는 묶는 열쇠의 SQL 이다 (입력은 이 이름만 받는다).
var groupKeys = map[string]string{
	"actor":     `e.actor`,
	"source_ip": `coalesce(nullif(e.source_ip, ''), e.actor)`,
	"namespace": `e.namespace`,
	"resource":  `concat_ws(' ', nullif(e.kind, ''), nullif(concat_ws('/', nullif(e.namespace, ''), nullif(e.name, '')), ''))`,
	"node":      `e.node`,
	"action":    `e.action`,
}

func plainText(v string, max int) bool {
	return utf8.RuneCountInString(v) <= max && utf8.ValidString(v) && !strings.ContainsRune(v, 0) && !strings.ContainsAny(v, "\n\r")
}

func checkList(vals []string, allowed []string, max int) bool {
	if len(vals) > 20 {
		return false
	}
	for _, v := range vals {
		if v == "" || !plainText(v, max) || (allowed != nil && !slices.Contains(allowed, v)) {
			return false
		}
	}
	return true
}

// CheckLimits 는 기준이 쓸 만한지 본다. 기본 규칙의 "판단대로" 심각도는 빈 값이다.
func CheckLimits(l RuleLimits, allowEmptySeverity bool) error {
	if l.Threshold < 1 || l.Threshold > 1000 || l.WindowSeconds < 60 || l.WindowSeconds > 24*3600 {
		return ErrInvalidRule
	}
	if !(l.Severity == "" && allowEmptySeverity) && !slices.Contains(ruleSeverities, l.Severity) {
		return ErrInvalidRule
	}
	return nil
}

// CheckDef 는 규칙의 조건이 맞는지 본다. 조건이 하나도 없으면 모든 이벤트에 걸리므로 받지 않는다.
func CheckDef(d RuleDef) error {
	title := strings.TrimSpace(d.Title)
	if title == "" || !plainText(title, 80) || !plainText(d.Description, 200) || groupKeys[d.GroupBy] == "" ||
		!checkList(d.Sources, ruleSources, 20) || !checkList(d.Categories, ruleCategories, 20) || !checkList(d.Outcomes, ruleOutcomes, 20) ||
		!checkList(d.ActorKinds, ruleActorKinds, 20) || !checkList(d.Actions, nil, 100) || !checkList(d.Namespaces, nil, 253) ||
		!checkList(d.Kinds, nil, 100) || !checkList(d.Actors, nil, 300) ||
		(d.MinSeverity != "" && !slices.Contains(ruleSeverities, d.MinSeverity)) {
		return ErrInvalidRule
	}
	for _, a := range d.Actions {
		if strings.Contains(strings.TrimSuffix(a, "*"), "*") || a == "*" {
			return ErrInvalidRule
		}
	}
	if len(d.Sources)+len(d.Categories)+len(d.Outcomes)+len(d.ActorKinds)+len(d.Actions)+len(d.Namespaces)+len(d.Kinds)+len(d.Actors) == 0 &&
		SeverityRank(d.MinSeverity) < SeverityRank("medium") {
		return ErrInvalidRule
	}
	return nil
}

// compile 은 조건을 security_event e 에 대한 SQL 로 바꾼다. 값은 first 번부터의 자리표시자로 넘긴다.
func (d RuleDef) compile(first int) (match, key string, args []any) {
	var parts []string
	add := func(sqlf string, v any) {
		args = append(args, v)
		parts = append(parts, fmt.Sprintf(sqlf, first+len(args)-1))
	}
	for col, vals := range map[string][]string{"source": d.Sources, "category": d.Categories, "outcome": d.Outcomes,
		"actor_kind": d.ActorKinds, "namespace": d.Namespaces, "kind": d.Kinds, "actor": d.Actors} {
		if len(vals) > 0 {
			add("e."+col+" = any($%d::text[])", vals)
		}
	}
	if len(d.Actions) > 0 {
		var exact, prefix []string
		for _, a := range d.Actions {
			if p, ok := strings.CutSuffix(a, "*"); ok {
				prefix = append(prefix, escapeLike(p)+"%")
			} else {
				exact = append(exact, a)
			}
		}
		args = append(args, exact, prefix)
		parts = append(parts, fmt.Sprintf("(e.action = any($%d::text[]) or e.action like any($%d::text[]))", first+len(args)-2, first+len(args)-1))
	}
	if d.MinSeverity != "" {
		add("array_position(array['info','low','medium','high','critical'], e.severity) >= array_position(array['info','low','medium','high','critical'], $%d::text)", d.MinSeverity)
	}
	slices.Sort(parts) // map 순서와 상관없이 같은 SQL
	if len(parts) == 0 {
		parts = []string{"true"}
	}
	// 정렬로 자리표시자 순서가 섞여도 번호로 가리키므로 괜찮다.
	return strings.Join(parts, " and "), groupKeys[d.GroupBy], args
}

// ruleRow 는 siem_rule 한 줄이다.
type ruleRow struct {
	Rule
	Enabled bool
	seen    int64
	Changed bool
	Base    *RuleLimits
	By      string
	At      *time.Time
}

func builtinIDs() []string {
	out := make([]string, len(Rules))
	for i, r := range Rules {
		out[i] = r.ID
	}
	return out
}

// loadRules 는 기본 규칙(바꾼 기준을 얹어)과 관리자가 만든 규칙을 화면 순서대로 준다.
func loadRules(ctx context.Context, q querier) ([]ruleRow, error) {
	rows, err := q.Query(ctx, `
select id, enabled, seen, threshold, window_seconds, severity, def, updated_by, updated_at
from siem_rule order by created_at, id`)
	if err != nil {
		return nil, fmt.Errorf("규칙 조회: %w", err)
	}
	type stored struct {
		enabled   bool
		seen      int64
		threshold *int
		window    *int
		severity  *string
		def       *RuleDef
		by        string
		at        *time.Time
	}
	byID := map[string]stored{}
	var custom []string
	for rows.Next() {
		var id string
		var st stored
		if err := rows.Scan(&id, &st.enabled, &st.seen, &st.threshold, &st.window, &st.severity, &st.def, &st.by, &st.at); err != nil {
			rows.Close()
			return nil, fmt.Errorf("규칙 읽기: %w", err)
		}
		byID[id] = st
		if st.def != nil {
			custom = append(custom, id)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]ruleRow, 0, len(Rules)+len(custom))
	for _, r := range Rules {
		st, ok := byID[r.ID]
		row := ruleRow{Rule: r, Enabled: !ok || st.enabled, seen: st.seen, By: st.by, At: st.at}
		if st.threshold != nil || st.window != nil || st.severity != nil {
			row.Changed = true
			row.Base = &RuleLimits{Threshold: r.Threshold, WindowSeconds: int(r.Window.Seconds()), Severity: r.Severity}
			if st.threshold != nil {
				row.Threshold = *st.threshold
			}
			if st.window != nil {
				row.Window = time.Duration(*st.window) * time.Second
			}
			if st.severity != nil {
				row.Severity = *st.severity
			}
		}
		out = append(out, row)
	}
	for _, id := range custom {
		st := byID[id]
		d := *st.def
		match, key, args := d.compile(4) // detect 는 $1~$3 을 쓴다
		r := Rule{ID: id, Title: d.Title, Description: d.Description, Severity: "medium", Window: time.Minute, Threshold: 1,
			Match: match, Key: key, Custom: true, Def: &d, args: args}
		if st.threshold != nil {
			r.Threshold = *st.threshold
		}
		if st.window != nil {
			r.Window = time.Duration(*st.window) * time.Second
		}
		if st.severity != nil {
			r.Severity = *st.severity
		}
		out = append(out, ruleRow{Rule: r, Enabled: st.enabled, seen: st.seen, By: st.by, At: st.at})
	}
	return out, nil
}

// RuleState 는 규칙과 켜짐, 바꾼 기준, 최근 7일 경보 수다.
type RuleState struct {
	Rule
	Window    int         `json:"windowSeconds"`
	Enabled   bool        `json:"enabled"`
	Recent    int         `json:"recent"`
	Changed   bool        `json:"changed,omitempty"`
	Base      *RuleLimits `json:"base,omitempty"`
	UpdatedBy string      `json:"updatedBy,omitempty"`
	UpdatedAt *time.Time  `json:"updatedAt,omitempty"`
}

// SIEMRules 는 모든 규칙의 상태다. 아직 한 번도 돌지 않은 기본 규칙은 켜진 것으로 보인다.
func (s *Store) SIEMRules(ctx context.Context) ([]RuleState, error) {
	rules, err := loadRules(ctx, s.pool)
	if err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `select rule, count(*) from siem_alert where last_at > now() - interval '7 days' group by rule`)
	if err != nil {
		return nil, fmt.Errorf("규칙 경보 수: %w", err)
	}
	recent := map[string]int{}
	for rows.Next() {
		var id string
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			rows.Close()
			return nil, err
		}
		recent[id] = n
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]RuleState, 0, len(rules))
	for _, r := range rules {
		out = append(out, RuleState{Rule: r.Rule, Window: int(r.Window.Seconds()), Enabled: r.Enabled, Recent: recent[r.ID],
			Changed: r.Changed, Base: r.Base, UpdatedBy: r.By, UpdatedAt: r.At})
	}
	return out, nil
}

// RuleUpdate 는 규칙 바꾸기다. 빈 칸은 그대로 둔다. Reset 은 기본 규칙의 기준을 처음 값으로 돌린다.
type RuleUpdate struct {
	Enabled *bool
	Limits  *RuleLimits
	Def     *RuleDef
	Reset   bool
}

// SetSIEMRule 은 규칙을 켜고 끄거나 기준·조건을 바꾸고 감사 기록에 남긴다. 다시 켜거나 조건을 바꾸면 그때부터 본다.
func (s *Store) SetSIEMRule(ctx context.Context, who Actor, id string, u RuleUpdate) error {
	_, builtin := RuleByID(id)
	if u.Limits != nil {
		if err := CheckLimits(*u.Limits, builtin); err != nil {
			return err
		}
	}
	if u.Def != nil {
		if builtin {
			return ErrInvalidRule // 기본 규칙의 조건은 코드에 있다
		}
		if err := CheckDef(*u.Def); err != nil {
			return err
		}
	}
	return s.inTx(ctx, func(tx pgx.Tx) error {
		var custom bool
		err := tx.QueryRow(ctx, `select def is not null from siem_rule where id = $1 for update`, id).Scan(&custom)
		if errors.Is(err, pgx.ErrNoRows) && builtin {
			if _, err := tx.Exec(ctx, `insert into siem_rule (id, seen) values ($1, (select coalesce(max(seq), 0) from security_event))`, id); err != nil {
				return fmt.Errorf("규칙 등록: %w", err)
			}
		} else if errors.Is(err, pgx.ErrNoRows) || err == nil && !custom && !builtin {
			return ErrNotFound
		} else if err != nil {
			return fmt.Errorf("규칙 조회: %w", err)
		}
		detail := map[string]any{}
		set := []string{"updated_by = $2", "updated_at = now()"}
		args := []any{id, who.Name}
		arg := func(col string, v any) {
			args = append(args, v)
			set = append(set, fmt.Sprintf("%s = $%d", col, len(args)))
		}
		fromNow := `seen = (select coalesce(max(seq), 0) from security_event)`
		if u.Enabled != nil {
			arg("enabled", *u.Enabled)
			if *u.Enabled && u.Def == nil { // 조건을 바꾸면 아래에서 지금부터 본다
				set = append(set, `seen = case when siem_rule.enabled then siem_rule.seen else (select coalesce(max(seq), 0) from security_event) end`)
			}
			detail["enabled"] = *u.Enabled
		}
		if u.Reset {
			set = append(set, "threshold = null", "window_seconds = null", "severity = null")
			detail["reset"] = true
		} else if u.Limits != nil {
			arg("threshold", u.Limits.Threshold)
			arg("window_seconds", u.Limits.WindowSeconds)
			arg("severity", u.Limits.Severity) // 기본 규칙의 빈 값은 "근거 이벤트의 심각도대로" 다
			detail["threshold"], detail["windowSeconds"], detail["severity"] = u.Limits.Threshold, u.Limits.WindowSeconds, u.Limits.Severity
		}
		if u.Def != nil {
			d := *u.Def
			d.Title = strings.TrimSpace(d.Title)
			arg("def", d)
			set = append(set, fromNow)
			detail["title"] = d.Title
		}
		if _, err := tx.Exec(ctx, `update siem_rule set `+strings.Join(set, ", ")+` where id = $1`, args...); err != nil {
			return fmt.Errorf("규칙 바꾸기: %w", err)
		}
		return audit(ctx, tx, who, change{action: "siem.rule.update", target: id, detail: detail}, "allowed")
	})
}

// CreateSIEMRule 은 관리자의 규칙을 만든다. 만든 때부터 본다.
func (s *Store) CreateSIEMRule(ctx context.Context, who Actor, d RuleDef, l RuleLimits) (string, error) {
	if err := CheckDef(d); err != nil {
		return "", err
	}
	if err := CheckLimits(l, false); err != nil {
		return "", err
	}
	d.Title = strings.TrimSpace(d.Title)
	raw := make([]byte, 5)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	id := "custom-" + hex.EncodeToString(raw)
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `select count(*) from siem_rule where def is not null`).Scan(&n); err != nil {
			return fmt.Errorf("규칙 수: %w", err)
		}
		if n >= maxCustomRules {
			return ErrTooMany
		}
		if _, err := tx.Exec(ctx, `
insert into siem_rule (id, enabled, seen, threshold, window_seconds, severity, def, updated_by, updated_at)
values ($1, true, (select coalesce(max(seq), 0) from security_event), $2, $3, $4, $5, $6, now())`,
			id, l.Threshold, l.WindowSeconds, l.Severity, d, who.Name); err != nil {
			return fmt.Errorf("규칙 만들기: %w", err)
		}
		return audit(ctx, tx, who, change{action: "siem.rule.create", target: id,
			detail: map[string]any{"title": d.Title, "threshold": l.Threshold, "windowSeconds": l.WindowSeconds, "severity": l.Severity}}, "allowed")
	})
	return id, err
}

// DeleteSIEMRule 은 관리자의 규칙을 지운다. 그 규칙이 만든 경보는 남는다.
func (s *Store) DeleteSIEMRule(ctx context.Context, who Actor, id string) error {
	return s.inTx(ctx, func(tx pgx.Tx) error {
		var title string
		err := tx.QueryRow(ctx, `delete from siem_rule where id = $1 and def is not null returning def->>'title'`, id).Scan(&title)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("규칙 지우기: %w", err)
		}
		return audit(ctx, tx, who, change{action: "siem.rule.delete", target: id, detail: map[string]any{"title": title}}, "allowed")
	})
}

// RulePreview 는 조건을 지난 7일 이벤트에 대 본 결과다.
type RulePreview struct {
	Events int      `json:"events"`
	Keys   int      `json:"keys"`
	Alerts int      `json:"alerts"`
	Sample []string `json:"sample"`
}

// PreviewSIEMRule 은 조건과 기준이 지난 7일에 몇 번 걸렸을지 센다 (경보를 만들지는 않는다).
func (s *Store) PreviewSIEMRule(ctx context.Context, d RuleDef, l RuleLimits) (RulePreview, error) {
	if err := CheckDef(d); err != nil {
		return RulePreview{}, err
	}
	if err := CheckLimits(l, false); err != nil {
		return RulePreview{}, err
	}
	match, key, args := d.compile(3)
	var p RulePreview
	err := s.pool.QueryRow(ctx, `
with hits as (
  select e.ts, coalesce((`+key+`), '') as k from security_event e
  where e.ts > now() - interval '7 days' and (`+match+`)
  order by e.seq desc limit 20000
), counted as (
  select k, count(*) over (partition by k order by ts range between make_interval(secs => $1) preceding and current row) as n from hits where k <> ''
), alerting as (
  select k from counted where n >= $2 group by k order by max(n) desc
)
select (select count(*) from hits), (select count(distinct k) from hits where k <> ''),
  (select count(*) from alerting), coalesce((select array_agg(k) from (select k from alerting limit 5) x), '{}')`,
		append([]any{float64(l.WindowSeconds), l.Threshold}, args...)...).Scan(&p.Events, &p.Keys, &p.Alerts, &p.Sample)
	if err != nil {
		return p, fmt.Errorf("규칙 미리 보기: %w", err)
	}
	return p, nil
}

// RuleFields 는 규칙 조건 칸에 제안할 값이다: 지난 30일 보안 이벤트에 실제로 있던 행동, 네임스페이스, 종류.
type RuleFields struct {
	Actions    []string `json:"actions"`
	Namespaces []string `json:"namespaces"`
	Kinds      []string `json:"kinds"`
}

// SIEMRuleFields 는 조건 칸의 제안 값을 많이 나온 것부터 200개씩 준다.
func (s *Store) SIEMRuleFields(ctx context.Context) (RuleFields, error) {
	var f RuleFields
	err := s.pool.QueryRow(ctx, `
with recent as (select action, namespace, kind from security_event where ts > now() - interval '30 days' order by seq desc limit 50000)
select
  coalesce((select array_agg(v) from (select action as v from recent group by 1 order by count(*) desc limit 200) x), '{}'),
  coalesce((select array_agg(v) from (select namespace as v from recent where namespace <> '' group by 1 order by count(*) desc limit 200) x), '{}'),
  coalesce((select array_agg(v) from (select kind as v from recent where kind <> '' group by 1 order by count(*) desc limit 200) x), '{}')`).
		Scan(&f.Actions, &f.Namespaces, &f.Kinds)
	if err != nil {
		return f, fmt.Errorf("규칙 칸 값: %w", err)
	}
	return f, nil
}

// SIEMSettings 는 보안 관제 설정이다. NotifyMin 이 비면 Default(환경 변수)를 쓴다.
type SIEMSettings struct {
	NotifyMin string     `json:"notifyMin"`
	Default   string     `json:"default"`
	UpdatedBy string     `json:"updatedBy,omitempty"`
	UpdatedAt *time.Time `json:"updatedAt,omitempty"`
}

// SIEMSettingsWith 는 저장된 설정이다. def 는 환경 변수의 기본 심각도다.
func (s *Store) SIEMSettingsWith(ctx context.Context, def string) (SIEMSettings, error) {
	out := SIEMSettings{Default: def}
	var min *string
	err := s.pool.QueryRow(ctx, `select notify_min, updated_by, updated_at from siem_setting`).Scan(&min, &out.UpdatedBy, &out.UpdatedAt)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return out, fmt.Errorf("보안 관제 설정: %w", err)
	}
	if min != nil {
		out.NotifyMin = *min
	}
	return out, nil
}

// SetSIEMNotifyMin 은 채널로 알릴 가장 낮은 심각도를 바꾼다. 빈 값은 기본값으로 돌린다.
func (s *Store) SetSIEMNotifyMin(ctx context.Context, who Actor, min string) error {
	if min != "" && !slices.Contains(ruleSeverities, min) {
		return ErrInvalidRule
	}
	return s.inTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
insert into siem_setting (id, notify_min, updated_by, updated_at) values (true, nullif($1, ''), $2, now())
on conflict (id) do update set notify_min = excluded.notify_min, updated_by = excluded.updated_by, updated_at = now()`, min, who.Name); err != nil {
			return fmt.Errorf("보안 관제 설정 저장: %w", err)
		}
		return audit(ctx, tx, who, change{action: "siem.setting.update", target: "notify", detail: map[string]any{"notifyMin": min}}, "allowed")
	})
}
