package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// 보안 관제(SIEM): 감사 기록, API 서버 감사, Warning 이벤트를 security_event 로 옮기고, 규칙으로 경보를 만든다.
// 옮기기와 규칙은 백엔드 하나만 한다 (advisory lock). 원천을 쓰는 코드는 건드리지 않는다.

// siemLook 은 원천을 다시 보는 구간이다. 이미 옮긴 줄은 ref 로 건너뛴다.
// 번호(seq)로 따라가면 늦게 커밋된 줄을 놓칠 수 있어 시각으로 본다.
const siemLook = time.Hour

const siemBatch = 5000

// SeverityRank 는 심각도의 순서다. 모르는 값은 0.
func SeverityRank(s string) int {
	switch s {
	case "low":
		return 1
	case "medium":
		return 2
	case "high":
		return 3
	case "critical":
		return 4
	}
	return 0
}

var siemSources = []struct{ name, sql string }{
	{"audit_log", `
insert into security_event (ts, source, ref, category, action, actor, actor_id, actor_kind, source_ip, namespace, kind, name, node, outcome, severity, summary, detail)
select a.ts, 'kubescope', 'audit_log:' || a.seq, c.category, a.action,
  coalesce(nullif(a.actor_login, ''), a.actor), a.actor_id,
  case when a.actor_login like 'chatbot:%' then 'chatbot' else 'user' end,
  coalesce(a.client->>'ip', ''),
  coalesce(a.detail->>'namespace', a.detail->>'ns',
    case when a.target like '%/%' and (a.action like 'pod.%' or a.action like 'configmap.%') then split_part(a.target, '/', 1) end, ''),
  coalesce(a.detail->>'kind', case when a.action like 'pod.%' then 'Pod' when a.action like 'configmap.%' then 'ConfigMap' end, ''),
  coalesce(a.detail->>'name', case when a.target like '%/%' and (a.action like 'pod.%' or a.action like 'configmap.%') then split_part(a.target, '/', 2) end, ''),
  case when a.action like 'node.%' then a.target else '' end,
  case when a.outcome = 'denied' then 'denied' when a.detail->>'phase' = 'failed' then 'failed' else 'allowed' end,
  case
    when a.action = 'pod.exec.flagged' then case when a.detail->>'level' = 'critical' then 'critical' else 'medium' end
    when a.action = 'node.shell' and a.detail->>'phase' = 'started' then 'high'
    when a.action like 'root.%' then 'high'
    when a.outcome = 'denied' or a.action = 'login.failed' then 'low'
    else 'info' end,
  left(a.action || ' ' || a.target, 300),
  jsonb_strip_nulls(jsonb_build_object('phase', a.detail->'phase', 'session', a.detail->'session', 'command', a.detail->'command',
    'reason', nullif(a.reason, ''), 'recipient', coalesce(a.detail->'recipient', a.detail->'user', a.detail->'group'),
    'level', a.detail->'level', 'score', a.detail->'score', 'method', a.detail->'method', 'path', a.detail->'path',
    'permission', a.detail->'permission', 'target', a.target))
from audit_log a
cross join lateral (select case
    when a.action in ('login', 'login.failed', 'logout', 'user.logout') or a.action like 'user.password.%' then 'auth'
    when a.action like 'grant.%' or a.action like 'role.%' or a.action like 'group.member.%' or a.action like 'root.%'
      or a.action like 'token.%' or a.action in ('user.invite', 'user.delete', 'user.link', 'user.unlink') then 'access'
    when a.action in ('configmap.value.view', 'pod.logs.view', 'node.logs.view', 'resource.yaml.view') then 'read'
    when a.action = 'pod.exec.flagged' then 'runtime'
    when a.action like 'pod.exec%' or a.action like 'terminal.%' or a.action like 'node.shell%' then 'exec'
    when a.action like 'workload.%' or a.action like 'resource.%' or a.action like 'cluster.%'
      or a.action in ('configmap.value.edit', 'pod.evict') then 'change'
  end as category) c
where a.ts > $1 and c.category is not null
  and not exists (select 1 from security_event e where e.ref = 'audit_log:' || a.seq)
order by a.seq limit $2
on conflict (ref) do nothing`},
	{"k8s_audit", `
insert into security_event (ts, cluster_id, source, ref, category, action, actor, actor_id, actor_kind, source_ip, namespace, kind, name, outcome, severity, summary, detail)
select k.ts, k.cluster_id, 'k8s-audit', 'k8s_audit:' || k.seq,
  case when k.subresource in ('exec', 'attach', 'portforward') then 'exec' when k.verb in ('get', 'list', 'watch') then 'read' else 'change' end,
  k.resource || case when k.subresource <> '' then '/' || k.subresource else '' end || '.' || k.verb,
  k.username, k.username,
  case when k.username like 'system:serviceaccount:%' then 'serviceaccount' when k.username like 'system:%' then 'system' else 'user' end,
  k.source_ip, k.namespace, k.resource, k.name,
  case when k.code in (401, 403) then 'denied' when k.code >= 400 then 'failed' else 'allowed' end,
  case
    when k.code < 400 and k.verb in ('create', 'update', 'patch', 'delete', 'deletecollection') and k.resource in (` + guardResources + `) then 'high'
    when k.code in (401, 403) or k.resource = 'secrets' or k.subresource in ('exec', 'attach', 'portforward') then 'low'
    else 'info' end,
  left(k.verb || ' ' || k.resource || case when k.subresource <> '' then '/' || k.subresource else '' end
    || case when k.namespace <> '' then ' ' || k.namespace || '/' else ' ' end || k.name, 300),
  jsonb_strip_nulls(jsonb_build_object('groups', to_jsonb(k.groups), 'impersonated', nullif(k.impersonated, ''), 'userAgent', nullif(k.user_agent, ''),
    'code', k.code, 'apiGroup', nullif(k.api_group, ''), 'changes', k.changes))
from k8s_audit k
where k.ts > $1 and not exists (select 1 from security_event e where e.ref = 'k8s_audit:' || k.seq)
order by k.seq limit $2
on conflict (ref) do nothing`},
	{"runtime_event", `
insert into security_event (ts, cluster_id, source, ref, category, action, actor, actor_kind, namespace, kind, name, node, outcome, severity, summary, detail)
select r.ts, r.cluster_id, 'k8s-event', 'runtime_event:' || r.cluster_id || ':' || r.id, 'runtime', 'event.' || r.reason,
  r.reporting_component, 'system', r.namespace, r.object_kind, r.object_name,
  case when r.object_kind = 'Node' then r.object_name else '' end,
  'failed', 'low', left(r.reason || ': ' || r.message, 300), jsonb_build_object('count', r.count)
from runtime_event r
where r.ts > $1 and r.type = 'Warning' and r.reason in (` + securityReasons + `)
  and not exists (select 1 from security_event e where e.ref = 'runtime_event:' || r.cluster_id || ':' || r.id)
order by r.ts limit $2
on conflict (ref) do nothing`},
}

// 바꾸면 보안 장치가 바뀌는 리소스: 권한, 허용 정책, 웹훅, 네트워크 정책.
const guardResources = `'roles', 'rolebindings', 'clusterroles', 'clusterrolebindings', 'validatingadmissionpolicies', 'validatingadmissionpolicybindings',
 'validatingwebhookconfigurations', 'mutatingwebhookconfigurations', 'networkpolicies', 'ciliumnetworkpolicies', 'ciliumclusterwidenetworkpolicies'`

// 보안과 관련된 Warning 이벤트의 이유: 정책 거절, 이미지 서명 실패, 쫓아냄.
const securityReasons = `'FailedCreate', 'PolicyViolation', 'Evicted', 'FailedVerification', 'ImageVerificationFailed'`

// Rule 은 탐지 규칙 하나다. Match 와 Key 는 security_event e 에 대한 SQL 이다 (코드에만 있고 입력을 받지 않는다).
type Rule struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description"`
	// Severity 가 비면 근거 이벤트 가운데 가장 높은 심각도를 쓴다.
	Severity  string        `json:"severity"`
	Window    time.Duration `json:"-"`
	Threshold int           `json:"threshold"`
	Match     string        `json:"-"`
	Key       string        `json:"-"`
}

const protectedNamespaces = `'kube-system', 'kube-public', 'kube-node-lease', 'kubescope', 'kubescope-users', 'kubescope-breakglass', 'kubescope-terminal'`

// Rules 는 탐지 규칙이다. 순서가 화면의 순서다.
var Rules = []Rule{
	{ID: "login-failures", Title: "로그인 실패 반복", Description: "같은 IP(없으면 계정)의 로그인 실패가 10분에 5번 이상", Severity: "high",
		Window: 10 * time.Minute, Threshold: 5, Match: `e.action = 'login.failed'`, Key: `coalesce(nullif(e.source_ip, ''), e.actor)`},
	{ID: "denied-burst", Title: "권한 밖 시도 반복", Description: "같은 사람이나 서비스 계정의 거부가 5분에 10번 이상", Severity: "medium",
		Window: 5 * time.Minute, Threshold: 10, Match: `e.outcome = 'denied' and e.actor_kind in ('user', 'serviceaccount') and e.action <> 'login.failed'`, Key: `e.actor`},
	{ID: "secret-reads", Title: "Secret 대량 읽기", Description: "같은 사람이 10분에 Secret 을 20번 이상 읽음", Severity: "high",
		Window: 10 * time.Minute, Threshold: 20, Match: `e.source = 'k8s-audit' and e.kind = 'secrets' and e.category = 'read' and e.outcome = 'allowed' and e.actor_kind = 'user'`, Key: `e.actor`},
	{ID: "grant-then-sensitive", Title: "권한 받은 뒤 민감한 일", Description: "권한을 받고 30분 안에 ConfigMap 값 보기, 터미널, 노드 셸", Severity: "medium",
		Window: time.Minute, Threshold: 1,
		Match: `e.source = 'kubescope' and e.outcome = 'allowed' and e.action in ('configmap.value.view', 'pod.exec', 'terminal.session', 'node.shell')
  and coalesce(e.detail->>'phase', 'started') = 'started'
  and exists (select 1 from security_event g where g.action = 'grant.create' and g.outcome = 'allowed' and g.detail->>'recipient' = e.actor_id
    and g.ts between e.ts - interval '30 minutes' and e.ts)`, Key: `e.actor`},
	{ID: "root-grant", Title: "최고 관리자 지정", Description: "최고 관리자를 새로 정하거나 계정을 이음", Severity: "high",
		Window: time.Minute, Threshold: 1, Match: `e.action like 'root.%' and e.outcome = 'allowed'`, Key: `e.actor || ' ' || e.action`},
	{ID: "guard-change", Title: "보안 장치 변경", Description: "사람이 권한, 허용 정책, 웹훅, 네트워크 정책을 직접 바꿈", Severity: "high",
		Window: time.Minute, Threshold: 1,
		Match: `e.source = 'k8s-audit' and e.category = 'change' and e.outcome = 'allowed' and e.actor_kind = 'user' and e.kind in (` + guardResources + `)`,
		Key:   `e.kind || ' ' || e.namespace || '/' || e.name`},
	{ID: "node-shell", Title: "노드 셸", Description: "노드의 root 셸을 엶", Severity: "high",
		Window: time.Minute, Threshold: 1, Match: `e.action = 'node.shell' and e.detail->>'phase' = 'started'`, Key: `e.node`},
	{ID: "terminal-flagged", Title: "터미널 이상 판단", Description: "터미널에서 친 명령이 평소와 다르거나 위험하다고 판단함", Severity: "",
		Window: time.Minute, Threshold: 1, Match: `e.action = 'pod.exec.flagged'`, Key: `coalesce(e.detail->>'session', e.actor)`},
	{ID: "protected-namespace", Title: "보호 네임스페이스 변경", Description: "kube-system, kubescope 같은 네임스페이스를 사람이 직접 바꾸거나 터미널을 엶", Severity: "medium",
		Window: time.Minute, Threshold: 1,
		Match: `e.category in ('change', 'exec') and e.outcome = 'allowed' and e.actor_kind = 'user' and e.namespace in (` + protectedNamespaces + `)`, Key: `e.namespace`},
	{ID: "off-hours-change", Title: "업무 시간 밖 바꿈", Description: "밤 10시부터 아침 7시 사이에 사람이 바꿈 (서버 시간대)", Severity: "low",
		Window: time.Minute, Threshold: 1,
		Match: `e.category = 'change' and e.outcome = 'allowed' and e.actor_kind = 'user' and (extract(hour from e.ts at time zone current_setting('TimeZone')) >= 22 or extract(hour from e.ts at time zone current_setting('TimeZone')) < 7)`,
		Key:   `e.actor`},
}

// RuleByID 는 규칙을 찾는다.
func RuleByID(id string) (Rule, bool) {
	for _, r := range Rules {
		if r.ID == id {
			return r, true
		}
	}
	return Rule{}, false
}

// SIEMNotice 는 채널로 보낼 경보다.
type SIEMNotice struct {
	ID       int64
	Rule     string
	Title    string
	Severity string
	Actor    string
	Count    int
	Resolved bool
}

// SIEMRun 은 원천을 옮기고 규칙을 돌린다. 다른 백엔드가 하고 있으면 아무것도 하지 않는다.
// 돌려주는 것은 새로 보낼 경보다 (심각도가 notifyMin 이상이고 아직 그 심각도로 보내지 않은 것).
func (s *Store) SIEMRun(ctx context.Context, notifyMin string) (moved int64, notices []SIEMNotice, err error) {
	err = s.inTx(ctx, func(tx pgx.Tx) error {
		var locked bool
		if err := tx.QueryRow(ctx, `select pg_try_advisory_xact_lock(hashtext('kubescope-siem'))`).Scan(&locked); err != nil || !locked {
			return err
		}
		since := time.Now().Add(-siemLook)
		var empty bool
		if err := tx.QueryRow(ctx, `select not exists (select 1 from security_event)`).Scan(&empty); err != nil {
			return fmt.Errorf("보안 이벤트 확인: %w", err)
		}
		if empty { // 처음에는 원천의 보존 기간만큼 거슬러 옮긴다
			since = time.Now().Add(-30 * 24 * time.Hour)
		}
		for _, src := range siemSources {
			tag, err := tx.Exec(ctx, src.sql, since, siemBatch)
			if err != nil {
				return fmt.Errorf("보안 이벤트 옮기기 (%s): %w", src.name, err)
			}
			moved += tag.RowsAffected()
		}
		var upto int64
		if err := tx.QueryRow(ctx, `select coalesce(max(seq), 0) from security_event`).Scan(&upto); err != nil {
			return fmt.Errorf("보안 이벤트 번호: %w", err)
		}
		for _, r := range Rules {
			// 처음 보는 규칙은 지금부터 본다: 예전 기록으로 경보를 쏟아내지 않는다.
			if _, err := tx.Exec(ctx, `insert into siem_rule (id, seen) values ($1, $2) on conflict (id) do nothing`, r.ID, upto); err != nil {
				return fmt.Errorf("규칙 등록: %w", err)
			}
			var enabled bool
			var seen int64
			if err := tx.QueryRow(ctx, `select enabled, seen from siem_rule where id = $1`, r.ID).Scan(&enabled, &seen); err != nil {
				return fmt.Errorf("규칙 조회: %w", err)
			}
			if enabled && seen < upto {
				n, err := detect(ctx, tx, r, seen, upto, notifyMin)
				if err != nil {
					return fmt.Errorf("규칙 %s: %w", r.ID, err)
				}
				notices = append(notices, n...)
			}
			if _, err := tx.Exec(ctx, `update siem_rule set seen = $2 where id = $1`, r.ID, upto); err != nil {
				return fmt.Errorf("규칙 진행 저장: %w", err)
			}
		}
		return nil
	})
	return moved, notices, err
}

func detect(ctx context.Context, tx pgx.Tx, r Rule, seen, upto int64, notifyMin string) ([]SIEMNotice, error) {
	rows, err := tx.Query(ctx, `
with hits as (
  select e.seq, e.ts, e.severity, coalesce((`+r.Key+`), '') as k, e.actor, e.namespace
  from security_event e where e.seq > $1 and e.seq <= $2 and (`+r.Match+`)
)
select h.k, min(h.ts), max(h.ts), array_agg(h.seq order by h.seq), array_agg(distinct h.severity), max(h.actor), max(h.namespace),
  (select count(*) from security_event e where e.seq <= $2 and e.ts > max(h.ts) - make_interval(secs => $3) and (`+r.Match+`)
    and coalesce((`+r.Key+`), '') = h.k)
from hits h where h.k <> '' group by h.k`, seen, upto, r.Window.Seconds())
	if err != nil {
		return nil, err
	}
	type hit struct {
		key, actor, ns string
		first, last    time.Time
		seqs           []int64
		sevs           []string
		n              int
	}
	var hits []hit
	for rows.Next() {
		var h hit
		if err := rows.Scan(&h.key, &h.first, &h.last, &h.seqs, &h.sevs, &h.actor, &h.ns, &h.n); err != nil {
			rows.Close()
			return nil, err
		}
		hits = append(hits, h)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var out []SIEMNotice
	for _, h := range hits {
		if h.n < r.Threshold {
			continue
		}
		sev := r.Severity
		if sev == "" {
			for _, v := range h.sevs {
				if SeverityRank(v) > SeverityRank(sev) {
					sev = v
				}
			}
		}
		if len(h.seqs) > 50 {
			h.seqs = h.seqs[len(h.seqs)-50:]
		}
		title := r.Title + " · " + h.key
		var n SIEMNotice
		var notified string
		err := tx.QueryRow(ctx, `
insert into siem_alert (rule, key, severity, title, first_at, last_at, count, actor, namespace, events)
values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
on conflict (rule, key) where status <> 'closed' do update set
  last_at = greatest(siem_alert.last_at, excluded.last_at),
  count = siem_alert.count + $11,
  severity = case when array_position(array['info','low','medium','high','critical'], excluded.severity)
    > array_position(array['info','low','medium','high','critical'], siem_alert.severity) then excluded.severity else siem_alert.severity end,
  status = case when siem_alert.status = 'ack' and array_position(array['info','low','medium','high','critical'], excluded.severity)
    > array_position(array['info','low','medium','high','critical'], siem_alert.severity) then 'open' else siem_alert.status end,
  events = (siem_alert.events || excluded.events)[greatest(1, cardinality(siem_alert.events || excluded.events) - 49):]
returning id, title, severity, count, notified`,
			r.ID, h.key, sev, title, h.first, h.last, h.n, h.actor, h.ns, h.seqs, len(h.seqs)).Scan(&n.ID, &n.Title, &n.Severity, &n.Count, &notified)
		if err != nil {
			return nil, fmt.Errorf("경보 저장: %w", err)
		}
		if SeverityRank(n.Severity) >= SeverityRank(notifyMin) && SeverityRank(n.Severity) > SeverityRank(notified) {
			n.Rule, n.Actor = r.ID, h.actor
			out = append(out, n)
		}
	}
	return out, nil
}

// SIEMNotified 는 그 심각도로 알렸다고 적는다.
func (s *Store) SIEMNotified(ctx context.Context, id int64, severity string) error {
	_, err := s.pool.Exec(ctx, `update siem_alert set notified = $2 where id = $1`, id, severity)
	if err != nil {
		return fmt.Errorf("경보 알림 기록: %w", err)
	}
	return nil
}

// PurgeSIEM 은 오래된 보안 이벤트와 닫은 지 1년이 지난 경보를 지운다.
func (s *Store) PurgeSIEM(ctx context.Context, olderThan time.Time) (int64, error) {
	tag, err := s.pool.Exec(ctx, `delete from security_event where ts < $1`, olderThan)
	if err != nil {
		return 0, fmt.Errorf("보안 이벤트 정리: %w", err)
	}
	if _, err := s.pool.Exec(ctx, `delete from siem_alert where status = 'closed' and handled_at < now() - interval '1 year'`); err != nil {
		return 0, fmt.Errorf("경보 정리: %w", err)
	}
	return tag.RowsAffected(), nil
}

// ── 보기 ─────────────────────────────────────────────────────────────────────

// SecurityEvent 는 보안 이벤트 한 줄이다.
type SecurityEvent struct {
	Seq       int64          `json:"seq"`
	At        time.Time      `json:"at"`
	Cluster   string         `json:"cluster,omitempty"`
	Source    string         `json:"source"`
	Ref       string         `json:"ref"`
	Category  string         `json:"category"`
	Action    string         `json:"action"`
	Actor     string         `json:"actor"`
	ActorID   string         `json:"actorId,omitempty"`
	ActorKind string         `json:"actorKind"`
	SourceIP  string         `json:"sourceIp,omitempty"`
	Namespace string         `json:"namespace,omitempty"`
	Kind      string         `json:"kind,omitempty"`
	Name      string         `json:"name,omitempty"`
	Node      string         `json:"node,omitempty"`
	Outcome   string         `json:"outcome"`
	Severity  string         `json:"severity"`
	Summary   string         `json:"summary"`
	Detail    map[string]any `json:"detail"`
}

const eventCols = `seq, ts, cluster_id, source, ref, category, action, actor, actor_id, actor_kind, source_ip, namespace, kind, name, node, outcome, severity, summary, detail`

func scanEvents(rows pgx.Rows) ([]SecurityEvent, error) {
	defer rows.Close()
	out := []SecurityEvent{}
	for rows.Next() {
		var e SecurityEvent
		if err := rows.Scan(&e.Seq, &e.At, &e.Cluster, &e.Source, &e.Ref, &e.Category, &e.Action, &e.Actor, &e.ActorID, &e.ActorKind,
			&e.SourceIP, &e.Namespace, &e.Kind, &e.Name, &e.Node, &e.Outcome, &e.Severity, &e.Summary, &e.Detail); err != nil {
			return nil, fmt.Errorf("보안 이벤트 읽기: %w", err)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// SecurityFilter 는 보안 이벤트 찾기 조건이다. 빈 값은 거르지 않는다.
type SecurityFilter struct {
	Query, Actor, Namespace, Source, Category, Outcome, Severity string
	From, To                                                     time.Time
	Before                                                       int64
	Limit                                                        int
}

// SecurityEvents 는 조건에 맞는 보안 이벤트를 최근 것부터 준다. Severity 는 그 이상이다.
func (s *Store) SecurityEvents(ctx context.Context, f SecurityFilter) ([]SecurityEvent, error) {
	var q query
	q.sql.WriteString(`select ` + eventCols + ` from security_event where true`)
	if f.Before > 0 {
		q.and("seq < ", f.Before)
	}
	for col, v := range map[string]string{"actor": f.Actor, "namespace": f.Namespace, "source": f.Source, "category": f.Category, "outcome": f.Outcome} {
		if v != "" {
			q.and(col+" = ", v)
		}
	}
	if f.Severity != "" {
		q.and("array_position(array['info','low','medium','high','critical'], severity) >= array_position(array['info','low','medium','high','critical'], ", f.Severity, "::text)")
	}
	if f.Query != "" {
		q.and("concat_ws(' ', actor, action, summary, namespace, name, node, source_ip, detail::text) ilike ", "%"+escapeLike(f.Query)+"%")
	}
	if !f.From.IsZero() {
		q.and("ts >= ", f.From)
	}
	if !f.To.IsZero() {
		q.and("ts <= ", f.To)
	}
	q.sql.WriteString(" order by seq desc limit ")
	q.arg(f.Limit)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("보안 이벤트 조회: %w", err)
	}
	return scanEvents(rows)
}

// SIEMAlert 는 경보 하나다.
type SIEMAlert struct {
	ID        int64      `json:"id"`
	Rule      string     `json:"rule"`
	Key       string     `json:"key"`
	Severity  string     `json:"severity"`
	Title     string     `json:"title"`
	Status    string     `json:"status"`
	FirstAt   time.Time  `json:"firstAt"`
	LastAt    time.Time  `json:"lastAt"`
	Count     int        `json:"count"`
	Actor     string     `json:"actor,omitempty"`
	Namespace string     `json:"namespace,omitempty"`
	Note      string     `json:"note,omitempty"`
	HandledBy string     `json:"handledBy,omitempty"`
	HandledAt *time.Time `json:"handledAt,omitempty"`
	Events    []int64    `json:"-"`
}

const alertCols = `id, rule, key, severity, title, status, first_at, last_at, count, actor, namespace, note, handled_by, handled_at, events`

func scanAlert(row pgx.Row) (SIEMAlert, error) {
	var a SIEMAlert
	err := row.Scan(&a.ID, &a.Rule, &a.Key, &a.Severity, &a.Title, &a.Status, &a.FirstAt, &a.LastAt, &a.Count, &a.Actor, &a.Namespace,
		&a.Note, &a.HandledBy, &a.HandledAt, &a.Events)
	return a, err
}

// AlertFilter 는 경보 찾기 조건이다.
type AlertFilter struct {
	Status, Severity string // Status 가 "active" 면 닫지 않은 것
	Before           int64
	Limit            int
}

// SIEMAlerts 는 경보를 준다. 열린 것, 확인한 것, 닫은 것 순서이고 그 안에서 최근 것부터다.
func (s *Store) SIEMAlerts(ctx context.Context, f AlertFilter) ([]SIEMAlert, error) {
	var q query
	q.sql.WriteString(`select ` + alertCols + ` from siem_alert where true`)
	switch f.Status {
	case "":
	case "active":
		q.and("status <> 'closed'")
	default:
		q.and("status = ", f.Status)
	}
	if f.Severity != "" {
		q.and("array_position(array['info','low','medium','high','critical'], severity) >= array_position(array['info','low','medium','high','critical'], ", f.Severity, "::text)")
	}
	if f.Before > 0 {
		q.and("id < ", f.Before)
	}
	q.sql.WriteString(" order by id desc limit ")
	q.arg(f.Limit)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("경보 조회: %w", err)
	}
	defer rows.Close()
	out := []SIEMAlert{}
	for rows.Next() {
		a, err := scanAlert(rows)
		if err != nil {
			return nil, fmt.Errorf("경보 읽기: %w", err)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// SIEMAlertDetail 은 경보와 근거 이벤트(오래된 것부터)다.
func (s *Store) SIEMAlertDetail(ctx context.Context, id int64) (SIEMAlert, []SecurityEvent, error) {
	a, err := scanAlert(s.pool.QueryRow(ctx, `select `+alertCols+` from siem_alert where id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return a, nil, ErrNotFound
	}
	if err != nil {
		return a, nil, fmt.Errorf("경보 조회: %w", err)
	}
	rows, err := s.pool.Query(ctx, `select `+eventCols+` from security_event where seq = any($1) order by seq`, a.Events)
	if err != nil {
		return a, nil, fmt.Errorf("근거 이벤트 조회: %w", err)
	}
	ev, err := scanEvents(rows)
	return a, ev, err
}

// SetSIEMAlert 는 경보의 상태와 메모를 바꾸고 감사 기록에 남긴다.
func (s *Store) SetSIEMAlert(ctx context.Context, who Actor, id int64, status, note string) (SIEMAlert, error) {
	var a SIEMAlert
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		var err error
		a, err = scanAlert(tx.QueryRow(ctx, `
update siem_alert set status = $2, note = $3, handled_by = $4, handled_at = now()
where id = $1 and status <> 'closed'
returning `+alertCols, id, status, note, who.Name))
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return fmt.Errorf("경보 바꾸기: %w", err)
		}
		return audit(ctx, tx, who, change{action: "siem.alert." + status, target: fmt.Sprint(id),
			detail: map[string]any{"rule": a.Rule, "key": a.Key, "severity": a.Severity, "note": note}}, "allowed")
	})
	return a, err
}

// RuleState 는 규칙과 켜짐, 최근 7일 경보 수다.
type RuleState struct {
	Rule
	Window  int  `json:"windowSeconds"`
	Enabled bool `json:"enabled"`
	Recent  int  `json:"recent"`
}

// SIEMRules 는 모든 규칙의 상태다. 아직 한 번도 돌지 않은 규칙은 켜진 것으로 보인다.
func (s *Store) SIEMRules(ctx context.Context) ([]RuleState, error) {
	rows, err := s.pool.Query(ctx, `
select r.id, coalesce(s.enabled, true),
  (select count(*) from siem_alert a where a.rule = r.id and a.last_at > now() - interval '7 days')
from unnest($1::text[]) as r(id) left join siem_rule s on s.id = r.id`, ruleIDs())
	if err != nil {
		return nil, fmt.Errorf("규칙 조회: %w", err)
	}
	defer rows.Close()
	state := map[string]RuleState{}
	for rows.Next() {
		var id string
		var st RuleState
		if err := rows.Scan(&id, &st.Enabled, &st.Recent); err != nil {
			return nil, fmt.Errorf("규칙 읽기: %w", err)
		}
		state[id] = st
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]RuleState, 0, len(Rules))
	for _, r := range Rules {
		st := state[r.ID]
		st.Rule, st.Window = r, int(r.Window.Seconds())
		out = append(out, st)
	}
	return out, nil
}

func ruleIDs() []string {
	out := make([]string, len(Rules))
	for i, r := range Rules {
		out[i] = r.ID
	}
	return out
}

// SetSIEMRule 은 규칙을 켜거나 끄고 감사 기록에 남긴다. 다시 켜면 그때부터 본다.
func (s *Store) SetSIEMRule(ctx context.Context, who Actor, id string, enabled bool) error {
	if _, ok := RuleByID(id); !ok {
		return ErrNotFound
	}
	return s.inTx(ctx, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
insert into siem_rule (id, enabled, seen) values ($1, $2, (select coalesce(max(seq), 0) from security_event))
on conflict (id) do update set enabled = excluded.enabled,
  seen = case when excluded.enabled and not siem_rule.enabled then excluded.seen else siem_rule.seen end`, id, enabled)
		if err != nil {
			return fmt.Errorf("규칙 바꾸기: %w", err)
		}
		return audit(ctx, tx, who, change{action: "siem.rule.update", target: id, detail: map[string]any{"enabled": enabled}}, "allowed")
	})
}

// AuditLoginFailure 는 실패한 자체 로그인을 남긴다. 아이디 칸에 비밀번호를 넣는 일이 있어 없는 아이디는 남기지 않는다.
func (s *Store) AuditLoginFailure(ctx context.Context, user, login, reason string) error {
	who := Actor{ID: "login:unknown", Name: "모르는 아이디"}
	if user != "" {
		who = Actor{ID: user, Name: login, Login: login}
	}
	return audit(ctx, s.pool, who, change{action: "login.failed", target: who.Name, reason: reason}, "denied")
}

// SIEMIncoming 은 경보를 채널 글로 만든다. 같은 경보는 한 줄을 고친다 (fingerprint).
func SIEMIncoming(n SIEMNotice, publicURL string) Incoming {
	sev := "info"
	switch {
	case SeverityRank(n.Severity) >= SeverityRank("high"):
		sev = "critical"
	case n.Severity == "medium":
		sev = "warning"
	}
	status, body := "firing", fmt.Sprintf("심각도 %s · %d번 걸림", n.Severity, n.Count)
	if n.Actor != "" {
		body += " · " + n.Actor
	}
	if n.Resolved {
		status = "resolved"
	}
	in := Incoming{Source: "siem", Kind: "alert", Fingerprint: fmt.Sprintf("siem/%d", n.ID), Status: status, Severity: sev,
		Title: n.Title, Body: body,
		Labels: map[string]string{"alertname": "KubeScopeSecurity", "source": "siem", "rule": n.Rule, "severity": sev, "siem_severity": n.Severity}}
	if publicURL != "" {
		in.Links = []Link{{Label: "보안 관제에서 보기", URL: strings.TrimRight(publicURL, "/") + fmt.Sprintf("/siem?alert=%d", n.ID)}}
	}
	return in
}

// SIEMSummary 는 보안 관제 첫 줄의 숫자다.
type SIEMSummary struct {
	// Open 은 아직 아무도 손대지 않은 경보, Acked 는 확인만 한 경보다.
	Open  int `json:"open"`
	Acked int `json:"acked"`
	// High 는 닫히지 않은 경보 가운데 높음·치명이다.
	High int `json:"high"`
	// Events, Denied 는 최근 24시간의 보안 이벤트와 그 가운데 거부된 것이다.
	Events int `json:"events"`
	Denied int `json:"denied"`
}

// SIEMSummaryCounts 는 닫히지 않은 경보와 최근 24시간 이벤트를 센다.
func (s *Store) SIEMSummaryCounts(ctx context.Context) (SIEMSummary, error) {
	var out SIEMSummary
	err := s.pool.QueryRow(ctx, `
select
  (select count(*) from siem_alert where status = 'open'),
  (select count(*) from siem_alert where status = 'ack'),
  (select count(*) from siem_alert where status <> 'closed' and severity in ('high', 'critical')),
  (select count(*) from security_event where ts > now() - interval '24 hours'),
  (select count(*) from security_event where ts > now() - interval '24 hours' and outcome = 'denied')`).
		Scan(&out.Open, &out.Acked, &out.High, &out.Events, &out.Denied)
	if err != nil {
		return out, fmt.Errorf("보안 관제 요약: %w", err)
	}
	return out, nil
}
