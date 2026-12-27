package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// AuditSummaryTypes 는 감사 화면이 종류별로 세는 묶음이다 (AuditTypes 의 이름, 화면의 순서).
var AuditSummaryTypes = []string{"chatbot", "button", "mcp", "access", "session", "resource", "terminal", "channel"}

// 눈여겨볼 기록: 거부된 것과 함께, 권한·최고 관리자·노드 셸·지우기·보안 관제 규칙을 바꾼 것.
var notableActions = []string{"root.%", "grant.%", "group.member.%", "user.delete", "token.create", "node.shell", "resource.delete",
	"workload.delete", "siem.rule.%", "cluster.%"}

// AuditCount 는 한 묶음의 기록 수와 그 가운데 거부된 수다.
type AuditCount struct {
	Key    string `json:"key"`
	Total  int    `json:"total"`
	Denied int    `json:"denied"`
}

// AuditBucket 은 시간 칸 하나의 기록 수다.
type AuditBucket struct {
	At     time.Time `json:"at"`
	Total  int       `json:"total"`
	Denied int       `json:"denied"`
}

// AuditActor 는 기간 안에 기록을 많이 남긴 사람이다.
type AuditActor struct {
	ID     string    `json:"id"`
	Name   string    `json:"name"`
	Login  string    `json:"login,omitempty"`
	Total  int       `json:"total"`
	Denied int       `json:"denied"`
	Last   time.Time `json:"last"`
}

// AuditSummary 는 기간 안의 감사 기록을 한눈에 보는 숫자다.
type AuditSummary struct {
	From    time.Time     `json:"from"`
	Bucket  int           `json:"bucketSeconds"`
	Total   int           `json:"total"`
	Denied  int           `json:"denied"`
	People  int           `json:"people"`
	Types   []AuditCount  `json:"types"`
	Buckets []AuditBucket `json:"buckets"`
	Actors  []AuditActor  `json:"actors"`
	Notable []AuditEntry  `json:"notable"`
}

// AuditSummaryFrom 은 from 부터 지금까지의 감사 기록을 센다. 하루 이하면 1시간 칸, 넘으면 하루 칸이다.
func (s *Store) AuditSummaryFrom(ctx context.Context, from time.Time, scope AuditScope) (AuditSummary, error) {
	out := AuditSummary{From: from, Types: []AuditCount{}, Buckets: []AuditBucket{}, Actors: []AuditActor{}}
	out.Bucket = 3600
	if time.Since(from) > 25*time.Hour {
		out.Bucket = 86400
	}
	people, hidden := scope.args()
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `select count(*), count(*) filter (where outcome = 'denied'),
  count(distinct actor_id) filter (where actor_id not like 'login:unknown%' and actor_login not like 'chatbot:%')
from audit_log where ts >= $1`+auditScope("$2", "$3"), from, people, hidden).Scan(&out.Total, &out.Denied, &out.People); err != nil {
			return fmt.Errorf("감사 합계: %w", err)
		}
		for _, t := range AuditSummaryTypes {
			c := AuditCount{Key: t}
			if err := tx.QueryRow(ctx, `select count(*), count(*) filter (where outcome = 'denied') from audit_log where ts >= $1 and action like any($2)`+auditScope("$3", "$4"),
				from, AuditTypes[t], people, hidden).Scan(&c.Total, &c.Denied); err != nil {
				return fmt.Errorf("감사 종류 %s: %w", t, err)
			}
			out.Types = append(out.Types, c)
		}
		rows, err := tx.Query(ctx, `
select date_bin(make_interval(secs => $2), ts, $1) as b, count(*), count(*) filter (where outcome = 'denied')
from audit_log where ts >= $1`+auditScope("$3", "$4")+` group by b order by b`, from, float64(out.Bucket), people, hidden)
		if err != nil {
			return fmt.Errorf("감사 시간 칸: %w", err)
		}
		if out.Buckets, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (b AuditBucket, err error) {
			return b, r.Scan(&b.At, &b.Total, &b.Denied)
		}); err != nil {
			return err
		}
		rows, err = tx.Query(ctx, `
select case when actor_id like 'login:%' and actor_id <> 'login:unknown' then substr(actor_id, 7) else actor_id end as id,
  coalesce((select u.name from access_user u where u.id::text = case when a.actor_id like 'login:%' then substr(a.actor_id, 7) else a.actor_id end), max(actor)),
  max(actor_login), count(*), count(*) filter (where outcome = 'denied'), max(ts)
from audit_log a where ts >= $1 and actor_login not like 'chatbot:%'`+auditScope("$2", "$3")+`
group by a.actor_id order by 4 desc limit 8`, from, people, hidden)
		if err != nil {
			return fmt.Errorf("감사 사람: %w", err)
		}
		out.Actors, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (a AuditActor, err error) {
			return a, r.Scan(&a.ID, &a.Name, &a.Login, &a.Total, &a.Denied, &a.Last)
		})
		return err
	})
	if err != nil {
		return out, err
	}
	out.Notable, err = s.Audit(ctx, AuditFilter{Notable: true, From: from, Limit: 12, AuditScope: scope})
	if out.Notable == nil {
		out.Notable = []AuditEntry{}
	}
	return out, err
}
