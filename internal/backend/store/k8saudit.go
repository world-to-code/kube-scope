package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// K8sAudit 는 API 서버 감사 로그에서 받은, 사람이 리소스를 바꾼 요청 하나다.
type K8sAudit struct {
	AuditID      string    `json:"-"`
	At           time.Time `json:"at"`
	User         string    `json:"user"`
	Groups       []string  `json:"groups"`
	Impersonated string    `json:"impersonated,omitempty"`
	Verb         string    `json:"verb"`
	Group        string    `json:"group,omitempty"`
	Resource     string    `json:"resource"`
	Subresource  string    `json:"subresource,omitempty"`
	Namespace    string    `json:"namespace,omitempty"`
	Name         string    `json:"name"`
	FieldManager string    `json:"fieldManager,omitempty"`
	UserAgent    string    `json:"userAgent,omitempty"`
	SourceIP     string    `json:"sourceIP,omitempty"`
	Code         int       `json:"code"`
	Changes      []string  `json:"changes"` // "spec.template.spec.containers[app].image=web:1.5" 처럼 경로와 안전한 값
}

// K8sTarget 은 감사 기록을 찾을 대상이다.
type K8sTarget struct{ Namespace, Name string }

// WriteK8sAudit 은 감사 이벤트를 저장한다. 같은 감사 ID 는 한 번만 남는다 (웹훅은 다시 보낼 수 있다).
func (s *Store) WriteK8sAudit(ctx context.Context, cluster string, items []K8sAudit) (int64, error) {
	if len(items) == 0 {
		return 0, nil
	}
	b := &pgx.Batch{}
	for _, e := range items {
		changes, _ := json.Marshal(orEmpty(e.Changes))
		b.Queue(`insert into k8s_audit (cluster_id, audit_id, ts, username, groups, impersonated, verb, api_group, resource, subresource, namespace, name, field_manager, user_agent, source_ip, code, changes)
values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb) on conflict (cluster_id, audit_id) do nothing`,
			clusterOf(cluster), clean(e.AuditID), e.At, clean(e.User), orEmpty(e.Groups), clean(e.Impersonated), e.Verb, e.Group, e.Resource, e.Subresource,
			e.Namespace, e.Name, clean(e.FieldManager), clean(e.UserAgent), clean(e.SourceIP), e.Code, string(changes))
	}
	res := s.pool.SendBatch(ctx, b)
	defer res.Close()
	var n int64
	for range items {
		tag, err := res.Exec()
		if err != nil {
			return n, fmt.Errorf("API 서버 감사 기록 저장: %w", err)
		}
		n += tag.RowsAffected()
	}
	return n, nil
}

// K8sAuditFor 는 구간 안에 대상들을 바꾼 요청이다. 오래된 것부터.
func (s *Store) K8sAuditFor(ctx context.Context, cluster string, targets []K8sTarget, from, to time.Time) ([]K8sAudit, error) {
	if len(targets) == 0 {
		return nil, nil
	}
	ns, names := make([]string, len(targets)), make([]string, len(targets))
	for i, t := range targets {
		ns[i], names[i] = t.Namespace, t.Name
	}
	rows, err := s.pool.Query(ctx, `
select ts, username, groups, impersonated, verb, api_group, resource, subresource, namespace, name, field_manager, user_agent, source_ip, code, changes
from k8s_audit
where cluster_id = $1 and ts >= $4 and ts <= $5
  and code between 200 and 299 and verb in ('create', 'update', 'patch', 'delete', 'deletecollection')
  and subresource not in ('exec', 'attach', 'portforward')
  and (namespace, name) in (select * from unnest($2::text[], $3::text[]))
order by ts limit 100`, clusterOf(cluster), ns, names, from, to)
	if err != nil {
		return nil, fmt.Errorf("API 서버 감사 기록 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (e K8sAudit, err error) {
		var changes []byte
		err = r.Scan(&e.At, &e.User, &e.Groups, &e.Impersonated, &e.Verb, &e.Group, &e.Resource, &e.Subresource, &e.Namespace, &e.Name, &e.FieldManager, &e.UserAgent, &e.SourceIP, &e.Code, &changes)
		if err == nil {
			_ = json.Unmarshal(changes, &e.Changes)
		}
		return e, err
	})
	if err != nil {
		return nil, fmt.Errorf("API 서버 감사 기록 해석: %w", err)
	}
	return out, nil
}

// K8sAuditUse 는 이름마다 since 뒤 마지막 감사 기록 때다. Oldest 는 이 클러스터에 남은 가장 오래된 기록 (없으면 nil: 감사 수집이 꺼져 있다).
type K8sAuditUse struct {
	Oldest *time.Time
	Last   map[string]time.Time
}

// K8sAuditLastUse 는 users(감사 기록의 username) 마다 since 뒤 마지막 기록을 찾는다. 이름마다 인덱스를 거꾸로 한 번 읽는다.
func (s *Store) K8sAuditLastUse(ctx context.Context, cluster string, users []string, since time.Time) (K8sAuditUse, error) {
	out := K8sAuditUse{Last: map[string]time.Time{}}
	c := clusterOf(cluster)
	if err := s.pool.QueryRow(ctx, `select min(ts) from k8s_audit where cluster_id = $1`, c).Scan(&out.Oldest); err != nil {
		return out, fmt.Errorf("API 서버 감사 기록 범위: %w", err)
	}
	if out.Oldest == nil || len(users) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx, `
select u, t from unnest($2::text[]) u
cross join lateral (select max(ts) t from k8s_audit where cluster_id = $1 and username = u and ts > $3) m
where t is not null`, c, users, since)
	if err != nil {
		return out, fmt.Errorf("API 서버 감사 기록 마지막 사용: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var u string
		var t time.Time
		if err := rows.Scan(&u, &t); err != nil {
			return out, err
		}
		out.Last[u] = t
	}
	return out, rows.Err()
}

// PurgeK8sAudit 은 보존 기간이 지난 감사 기록을 지운다.
func (s *Store) PurgeK8sAudit(ctx context.Context, olderThan time.Time) (int64, error) {
	tag, err := s.pool.Exec(ctx, `delete from k8s_audit where ts < $1`, olderThan)
	if err != nil {
		return 0, fmt.Errorf("API 서버 감사 기록 정리: %w", err)
	}
	return tag.RowsAffected(), nil
}

func orEmpty(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}
