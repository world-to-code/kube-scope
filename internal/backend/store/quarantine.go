package store

import (
	"bytes"
	"context"
	"crypto/sha1" //nolint:gosec // 색인 이름을 짧게 만드는 데만 쓴다
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

// DefaultQuarantineLabel 은 격리 라벨의 기본값이다. 에이전트와 같은 값을 쓴다.
const DefaultQuarantineLabel = normalizer.DefaultQuarantineLabel

// QuarantineLabel 은 보안 도구가 격리한 파드에 붙이는 라벨이다. 도구는 이 라벨만 남기고 원래 라벨을 모두 떼므로
// 서비스·컨트롤러에서 빠지고, 네트워크 정책이 모든 통신을 막는다. 근거는 어노테이션에 남는다.
// 다른 도구를 쓰면 SetQuarantineLabel 로 바꾼다 (QUARANTINE_LABEL). 에이전트의 KUBESCOPE_QUARANTINE_LABELS 와 맞춘다.
var QuarantineLabel = DefaultQuarantineLabel

// 격리 도구가 남기는 근거·시각·원래 라벨 어노테이션. 라벨과 같은 앞부분(예: kubescope.io/)을 쓴다.
var quarantineReason, quarantineAt, quarantineOriginal = quarantineAnnotations(DefaultQuarantineLabel)

// 라벨 이름은 SQL 문장에 그대로 들어간다. 쿠버네티스 라벨 키 모양(앞부분/이름)만 받는다.
var quarantineLabelRe = regexp.MustCompile(`^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?/[A-Za-z0-9]([-A-Za-z0-9_.]{0,61}[A-Za-z0-9])?$`)

func quarantineAnnotations(label string) (reason, at, original string) {
	prefix := label[:strings.LastIndex(label, "/")+1]
	return prefix + "reason", prefix + "quarantined-at", prefix + "original-labels"
}

// SetQuarantineLabel 은 격리 라벨을 바꾼다. 시작할 때, Migrate 전에 한 번 부른다. 빈 값이면 기본값.
func SetQuarantineLabel(label string) error {
	if label == "" {
		label = DefaultQuarantineLabel
	}
	if !quarantineLabelRe.MatchString(label) {
		return fmt.Errorf("격리 라벨은 '앞부분/이름' 모양이어야 한다 (예: %s): %q", DefaultQuarantineLabel, label)
	}
	QuarantineLabel = label
	quarantineReason, quarantineAt, quarantineOriginal = quarantineAnnotations(label)
	return nil
}

// QuarantineDeletedBy 는 격리된 파드를 지우는 쪽이 지우기 직전에 남기는 어노테이션 이름이다 (예: 시험 파드를 정해진 시간 뒤 지우는 도구).
// 지우기는 managedFields 에 남지 않으므로, 이것이 있어야 누가 지웠는지 보인다. 없으면 모른다.
func QuarantineDeletedBy() string {
	return QuarantineLabel[:strings.LastIndex(QuarantineLabel, "/")+1] + "deleted-by"
}

// QuarantineQuarantinedBy 는 사람이 격리했을 때 격리 도구가 남기는 어노테이션 이름이다 (누른 사람, 예: 알림 카드의 격리 버튼).
// 자동 격리에는 없다. 라벨을 붙인 도구(managedFields)만으로는 사람이 누른 것인지 알 수 없어 따로 둔다.
func QuarantineQuarantinedBy() string {
	return QuarantineLabel[:strings.LastIndex(QuarantineLabel, "/")+1] + "quarantined-by"
}

// QuarantineAnnotations 는 격리 도구가 남기는 어노테이션 이름이다: 근거, 격리 시각, 원래 라벨.
func QuarantineAnnotations() (reason, at, original string) {
	return quarantineReason, quarantineAt, quarantineOriginal
}

func hasQuarantine() string { return "(status_json->'meta'->'labels') ? '" + QuarantineLabel + "'" }

// quarantineIndex 는 격리 라벨의 부분 색인을 만드는 문장이다. 색인 이름에 라벨의 해시를 넣어, 라벨을 바꾸면 새 색인이 생긴다.
func quarantineIndex() string {
	sum := sha1.Sum([]byte(QuarantineLabel))
	return fmt.Sprintf(`create index if not exists resource_observation_quarantine_%x on resource_observation (cluster_id, observed_at)
  where kind = 'Pod' and (status_json->'meta'->'labels') ? '%s'`, sum[:4], QuarantineLabel)
}

// QuarantineRow 는 격리된 파드 하나의 기록이다. Last 는 to 까지의 마지막 관측(라벨·어노테이션·상태)이다.
type QuarantineRow struct {
	Pod      ResourceRow // 격리 라벨이 붙은 마지막 관측
	Last     ResourceRow // 마지막 관측 (풀렸거나 지워졌는지 본다)
	Owner    *OwnerRef   // 격리 전의 컨트롤러 (격리하면 ReplicaSet 이 놓아 준다)
	Workload *OwnerRef   // 그 컨트롤러의 컨트롤러 (Deployment 등). 없으면 nil
	// DeletedVia 는 지워졌을 때 KubeScope 감사 기록에서 찾은, 지운 사람과 방법이다 (KubeScope 에서 지웠거나 채널의 격리 파드 삭제 버튼).
	// 밖에서 지웠으면 비어 있다 (지운 쪽이 남긴 어노테이션은 API 가 따로 읽는다).
	DeletedVia string
}

// Quarantines 는 from~to 사이에 격리 라벨이 붙어 있던 파드다. 볼 수 있는 Pod 만, 최근 것부터.
func (s *Store) Quarantines(ctx context.Context, cluster string, namespace *string, from, to time.Time, limit int) ([]QuarantineRow, error) {
	// 범위 조건은 열 이름을 그대로 쓰므로 표 하나만 읽는 안쪽 질의에 둔다.
	q := newQuery(`select uid from resource_observation where cluster_id = `, cluster)
	q.and("kind = 'Pod'")
	q.and("observed_at >= ", from)
	q.and("observed_at <= ", to)
	q.and(hasQuarantine()) // 값을 문장에 그대로 써야 부분 색인(resource_observation_quarantine_<해시>)을 탄다
	if namespace != nil {
		q.and("namespace = ", *namespace)
	}
	q.sql.WriteString(scopeKinds(ctx, History, &q.args))
	inner := q.sql.String()
	q.sql.Reset()
	fmt.Fprintf(&q.sql, `
with hit as (select distinct uid from (%[1]s) h)
select p.uid, p.namespace, p.name, p.derived_status, p.status_reason, p.observed_at, p.deleted, p.status_json,
       l.derived_status, l.status_reason, l.observed_at, l.deleted, l.status_json,
       coalesce(c.owner_uid, ''), coalesce(c.owner_kind, ''), coalesce(c.owner_name, ''),
       coalesce(w.owner_uid, ''), coalesce(w.owner_kind, ''), coalesce(w.owner_name, '')
  from hit
  cross join lateral (select * from resource_observation o where o.cluster_id = $1 and o.uid = hit.uid and o.observed_at <= $3
                         and (o.status_json->'meta'->'labels') ? '%[2]s' order by o.observed_at desc, o.seq desc limit 1) p
  cross join lateral (select * from resource_observation o where o.cluster_id = $1 and o.uid = hit.uid and o.observed_at <= $3
                         order by o.observed_at desc, o.seq desc limit 1) l
  left join lateral (select x.owner_uid, x.owner_kind, x.owner_name
                       from resource_observation o, resource_owner_of(o.owner_refs) x
                      where o.cluster_id = $1 and o.uid = hit.uid and o.observed_at <= $3 and x.owner_uid <> ''
                      order by o.observed_at desc, o.seq desc limit 1) c on true
  left join resource_owner w on w.cluster_id = $1 and w.uid = c.owner_uid and w.owner_uid <> ''
 order by p.observed_at desc limit `, inner, QuarantineLabel)
	q.arg(limit)
	rows, err := s.pool.Query(ctx, q.sql.String(), q.args...)
	if err != nil {
		return nil, fmt.Errorf("격리 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (QuarantineRow, error) {
		var r QuarantineRow
		var ou, ok, on, wu, wk, wn string
		var ps, ls []byte
		if err := row.Scan(&r.Pod.UID, &r.Pod.Namespace, &r.Pod.Name, &r.Pod.Status, &r.Pod.Reason, &r.Pod.ObservedAt, &r.Pod.Deleted, &ps,
			&r.Last.Status, &r.Last.Reason, &r.Last.ObservedAt, &r.Last.Deleted, &ls, &ou, &ok, &on, &wu, &wk, &wn); err != nil {
			return r, err
		}
		r.Pod.Kind, r.Pod.StatusJSON = "Pod", ps
		r.Last.UID, r.Last.Kind, r.Last.Namespace, r.Last.Name, r.Last.StatusJSON = r.Pod.UID, "Pod", r.Pod.Namespace, r.Pod.Name, ls
		if ou != "" {
			r.Owner = &OwnerRef{UID: ou, Kind: ok, Name: on}
		}
		if wu != "" {
			r.Workload = &OwnerRef{UID: wu, Kind: wk, Name: wn}
		}
		return r, nil
	})
	if err != nil {
		return nil, fmt.Errorf("격리 조회: %w", err)
	}
	for i := range out {
		if out[i].Last.Deleted {
			if out[i].DeletedVia, err = s.deletedVia(ctx, out[i]); err != nil {
				return nil, err
			}
		}
	}
	return out, nil
}

// deletedVia 는 지워진 시각 앞뒤의 감사 기록에서 그 파드를 지운 요청을 찾는다: KubeScope 의 리소스 삭제(uid 로),
// 채널의 격리 파드 삭제 버튼(네임스페이스/이름으로, 챗봇이 받아 지운다). 가장 가까운 것 하나.
func (s *Store) deletedVia(ctx context.Context, r QuarantineRow) (string, error) {
	var actor, action string
	err := s.pool.QueryRow(ctx, `
select actor, action from audit_log
where outcome = 'allowed' and ts between $1::timestamptz - interval '10 minutes' and $1::timestamptz + interval '1 minute'
  and ((action = 'resource.delete' and detail->>'uid' = $2 and coalesce(detail->>'phase', 'done') = 'done')
    or (action = 'channel.act' and detail->>'action' = 'sec_delete_pod' and detail->>'value' = $3))
order by abs(extract(epoch from ts - $1::timestamptz)) limit 1`, r.Last.ObservedAt, r.Pod.UID, r.Pod.Namespace+"/"+r.Pod.Name).Scan(&actor, &action)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("격리 파드를 지운 기록: %w", err)
	}
	if action == "channel.act" {
		return actor + " (KubeScope 채널의 격리 파드 삭제 버튼)", nil
	}
	return actor + " (KubeScope 에서 삭제)", nil
}

// Allowed 는 리소스 하나에 그 동작(예: Logs)이 허용되는지 알려 준다. 워크로드로 준 권한까지 DB 에서 판정한다.
func (s *Store) Allowed(ctx context.Context, cluster, uid string, a Action) (bool, error) {
	args := []any{cluster, uid}
	scope := scopeKinds(ctx, a, &args)
	var ok bool
	err := s.pool.QueryRow(ctx, `select exists (select 1 from resource_observation where cluster_id = $1 and uid = $2`+scope+`)`, args...).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("권한 확인: %w", err)
	}
	return ok, nil
}

// 격리는 쿠버네티스 Event 를 남기지 않는다 (격리 도구가 라벨만 바꾼다). 그래서 이벤트 화면·재연·개요에 드러나도록
// 격리 라벨이 처음 보인 관측에서 파드마다 하나의 경고 이벤트(Quarantined)를 만든다. id 가 정해져 있어 다시 만들지 않는다.
// 시각은 격리 시각 어노테이션(모양이 맞을 때만, 관측 시각보다 하루 넘게 앞서거나 뒤면 관측 시각).
func quarantineEvents() string {
	return `
insert into runtime_event (id, cluster_id, ts, observed_at, first_ts, last_ts, type, severity,
  object_kind, object_name, namespace, uid, reason, message, count, reporting_component, snapshot)
select distinct on (o.cluster_id, o.uid) 'kubescope-quarantine-' || o.uid, o.cluster_id, t.at, o.observed_at, t.at, t.at, 'Warning', 'WARN',
  'Pod', o.name, o.namespace, o.uid, 'Quarantined',
  '보안 탐지로 격리됨' || coalesce(' (' || left(nullif(o.status_json->'meta'->'annotations'->>'` + quarantineReason + `', ''), 200) || ')', '') ||
  '. 원래 라벨을 떼어 서비스·ReplicaSet 에서 빠지고, 네트워크 정책이 모든 통신을 막습니다. 파드는 증거로 남습니다.',
  1, 'kubescope (격리 라벨)', false
from resource_observation o
cross join lateral (select case
    when a ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$' then (case  -- 모양을 먼저 본다 (AND 는 순서를 보장하지 않는다)
      when a::timestamptz between o.observed_at - interval '1 day' and o.observed_at + interval '1 day' then a::timestamptz
      else o.observed_at end)
    else o.observed_at end as at
  from (select o.status_json->'meta'->'annotations'->>'` + quarantineAt + `' as a) x) t
where o.kind = 'Pod' and (o.status_json->'meta'->'labels') ? '` + QuarantineLabel + `'`
}

const quarantineEventsEnd = `
order by o.cluster_id, o.uid, o.observed_at, o.seq
on conflict (cluster_id, id) do nothing`

// quarantineStatusFix 는 격리 라벨이 true 인 파드 관측을 오류(Quarantined)로 맞춘다. 에이전트의 podDerivedStatus 와 같은 규칙.
func quarantineStatusFix() string {
	return `
update resource_observation set derived_status = 'error', status_reason = 'Quarantined'
where kind = 'Pod' and status_json->'meta'->'labels'->>'` + QuarantineLabel + `' = 'true'
  and derived_status not in ('error', 'terminating')`
}

// quarantinedIn 은 이 배치에서 격리 라벨이 붙은 파드의 uid 다.
func quarantinedIn(obs []normalizer.ResourceObservation) []string {
	var out []string
	for i := range obs {
		if obs[i].Kind == "Pod" && bytes.Contains(obs[i].StatusJSON, []byte(`"`+QuarantineLabel+`"`)) {
			out = append(out, obs[i].UID)
		}
	}
	return out
}
