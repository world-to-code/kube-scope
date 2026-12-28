package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/errgroup"
	"k8s.io/apimachinery/pkg/api/resource"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/cost"
)

// CostPrice 는 클러스터의 단가다. 정하지 않았으면 기본 단가다.
func (s *Store) CostPrice(ctx context.Context, cluster string) (cost.Price, error) {
	p := cost.Price{}
	var at time.Time
	err := s.pool.QueryRow(ctx, `
select mode, currency, cpu_hour, memory_gb_hour, storage_gb_month, node_month, updated_by, updated_at
  from cost_price where cluster_id = $1`, cluster).
		Scan(&p.Mode, &p.Currency, &p.CPUHour, &p.MemoryGBHour, &p.StorageGBMonth, &p.NodeMonth, &p.UpdatedBy, &at)
	if errors.Is(err, pgx.ErrNoRows) {
		return cost.DefaultPrice(), nil
	}
	if err != nil {
		return p, fmt.Errorf("단가 조회: %w", err)
	}
	p.UpdatedAt = &at
	return p, nil
}

// SetCostPrice 는 단가를 바꾸고 감사 기록에 남긴다. 단가가 맞지 않으면 ErrInvalid 다.
func (s *Store) SetCostPrice(ctx context.Context, who Actor, cluster string, p cost.Price) (cost.Price, error) {
	if !p.Valid() {
		return p, access.ErrInvalid
	}
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
insert into cost_price (cluster_id, mode, currency, cpu_hour, memory_gb_hour, storage_gb_month, node_month, updated_by, updated_at)
values ($1, $2, $3, $4, $5, $6, $7, $8, now())
on conflict (cluster_id) do update set mode = excluded.mode, currency = excluded.currency, cpu_hour = excluded.cpu_hour,
  memory_gb_hour = excluded.memory_gb_hour, storage_gb_month = excluded.storage_gb_month, node_month = excluded.node_month,
  updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
			cluster, p.Mode, p.Currency, p.CPUHour, p.MemoryGBHour, p.StorageGBMonth, p.NodeMonth, who.Name); err != nil {
			return fmt.Errorf("단가 바꾸기: %w", err)
		}
		return audit(ctx, tx, who, change{action: "cost.price.update", target: cluster, detail: map[string]any{
			"mode": p.Mode, "currency": p.Currency, "cpuHour": p.CPUHour, "memoryGbHour": p.MemoryGBHour,
			"storageGbMonth": p.StorageGBMonth, "nodeMonth": p.NodeMonth}}, "allowed")
	})
	if err != nil {
		return p, err
	}
	return s.CostPrice(ctx, cluster)
}

// costUsageMin 은 사용량을 믿을 만한 최소 기록 길이다 (하루 가까이).
const costUsageMin = 20 * time.Hour

// CostInput 은 비용 계산의 재료다. Pod·PVC 는 볼 수 있는 것만 넣는다. 사용량은 무거워서 CostUsage 로 따로 읽는다.
// 노드는 node 방식 단가를 나누는 데 늘 쓰지만, 목록(Full)과 PV 는 범위가 없는 사람에게만 준다.
func (s *Store) CostInput(ctx context.Context, cluster string) (cost.Input, error) {
	in := cost.Input{Full: ScopeFrom(ctx) == nil}
	var err error
	if in.Price, err = s.CostPrice(ctx, cluster); err != nil {
		return in, err
	}
	// 서로 기다릴 까닭이 없는 조회다. 연결을 한꺼번에 많이 쓰지 않게 둘씩 묻는다.
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(2)
	g.Go(func() (err error) { in.Pods, err = s.costPods(gctx, cluster); return })
	g.Go(func() (err error) { in.Claims, err = s.costClaims(gctx, cluster); return })
	g.Go(func() (err error) { in.Nodes, err = s.costNodes(gctx, cluster); return })
	if in.Full {
		g.Go(func() (err error) { in.Volumes, err = s.costVolumes(gctx, cluster); return })
	}
	return in, g.Wait()
}

// CostPodUIDs 는 사용량을 읽을 Pod 다 (지금 있는 것).
func (s *Store) CostPodUIDs(ctx context.Context, cluster string) ([]string, error) {
	pods, err := s.costPods(ctx, cluster)
	uids := make([]string, len(pods))
	for i, p := range pods {
		uids[i] = p.UID
	}
	return uids, err
}

// latest 는 그 종류의 리소스마다 마지막 관측이다. 열: uid, kind, namespace, name, deleted, status_json
// resource_latest 에서 지워지지 않은 것만 골라 그 관측 한 줄씩 잇는다 (모든 관측을 정렬하지 않는다). deleted 는 늘 false.
const costLatest = `
with l as (
  select o.uid, o.kind, o.namespace, o.name, o.deleted, o.status_json from resource_latest c join resource_observation o
      on o.cluster_id = c.cluster_id and o.uid = c.uid and o.observed_at = c.observed_at and o.seq = c.seq
   where c.cluster_id = $1 and not c.deleted and o.kind = $2)`

func quantity(v string) float64 {
	q, err := resource.ParseQuantity(v)
	if err != nil {
		return 0
	}
	return q.AsApproximateFloat64()
}

func (s *Store) costPods(ctx context.Context, cluster string) ([]cost.Pod, error) {
	args := []any{cluster, "Pod"}
	where := scopeKinds(ctx, View, &args)
	rows, err := s.pool.Query(ctx, costLatest+`
select l.uid, l.namespace, l.name, coalesce(l.status_json #>> '{spec,nodeName}', ''),
  coalesce(l.status_json #> '{spec,containers}', '[]'), coalesce(l.status_json #> '{spec,uses,persistentVolumeClaims}', '[]'),
  coalesce(case when o.owner_kind = 'ReplicaSet' and p.owner_kind <> '' then p.owner_kind else o.owner_kind end, ''),
  coalesce(case when o.owner_kind = 'ReplicaSet' and p.owner_kind <> '' then p.owner_name else o.owner_name end, '')
  from l
  left join resource_owner o on o.cluster_id = $1 and o.uid = l.uid
  left join resource_owner p on p.cluster_id = $1 and p.uid = o.owner_uid and o.owner_kind = 'ReplicaSet'
 where not l.deleted and coalesce(l.status_json #>> '{status,phase}', '') not in ('Succeeded', 'Failed')`+where+`
 order by l.namespace, l.name`, args...)
	if err != nil {
		return nil, fmt.Errorf("비용: Pod 조회: %w", err)
	}
	type container struct {
		Resources struct {
			Requests map[string]string `json:"requests"`
		} `json:"resources"`
	}
	var out []cost.Pod
	var uid, ns, name, node, kind, owner string
	var cs, claims []byte
	_, err = pgx.ForEachRow(rows, []any{&uid, &ns, &name, &node, &cs, &claims, &kind, &owner}, func() error {
		p := cost.Pod{UID: uid, Namespace: ns, Name: name, Node: node, Workload: cost.Ref{Kind: kind, Name: owner}}
		if kind == "" {
			p.Workload = cost.Ref{Kind: "Pod", Name: name}
		}
		var list []container
		if json.Unmarshal(cs, &list) == nil {
			for _, c := range list {
				p.CPU += quantity(c.Resources.Requests["cpu"])
				p.Memory += quantity(c.Resources.Requests["memory"])
			}
		}
		_ = json.Unmarshal(claims, &p.Claims)
		out = append(out, p)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("비용: Pod 읽기: %w", err)
	}
	return out, nil
}

// CostUsage 는 Pod 마다 최근 24시간 사용량의 p95 다. 기록이 costUsageMin 보다 짧거나 사용량 권한이 없는 Pod 는 빠진다.
// l 을 resource_latest 로 읽게 바꿨더니 운영에서 2초이던 조회가 15초를 넘겼다 (2026-12-27, 시험 DB 에서는 재현하지 못함).
// 바꾸려면 운영의 실행 계획부터 본다.
func (s *Store) CostUsage(ctx context.Context, cluster string, uids []string, now time.Time) (map[string]cost.Usage, error) {
	args := []any{cluster, uids, now.Add(-24 * time.Hour), now, now.Add(-costUsageMin)}
	where := scopeKinds(ctx, Metrics, &args)
	rows, err := s.pool.Query(ctx, `
with l as (
  select distinct on (uid) uid, kind, namespace, name from resource_observation
   where cluster_id = $1 and uid = any($2)
   order by uid, observed_at desc, seq desc)
select m.uid,
  percentile_cont(0.95) within group (order by m.cpu_micro),
  percentile_cont(0.95) within group (order by m.memory_bytes)
  from pod_usage m join l on l.uid = m.uid
 where m.cluster_id = $1 and m.at > $3 and m.at <= $4`+where+`
 group by m.uid
having min(m.at) <= $5`, args...)
	if err != nil {
		return nil, fmt.Errorf("비용: 사용량 조회: %w", err)
	}
	out := map[string]cost.Usage{}
	var uid string
	var cpu, mem float64
	_, err = pgx.ForEachRow(rows, []any{&uid, &cpu, &mem}, func() error {
		out[uid] = cost.Usage{CPU: cpu / 1e6, Memory: mem}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("비용: 사용량 읽기: %w", err)
	}
	return out, nil
}

func (s *Store) costClaims(ctx context.Context, cluster string) ([]cost.Claim, error) {
	args := []any{cluster, "PersistentVolumeClaim"}
	where := scopeKinds(ctx, View, &args)
	rows, err := s.pool.Query(ctx, costLatest+`
select l.namespace, l.name, coalesce(l.status_json #>> '{status,phase}', ''),
  coalesce(nullif(l.status_json #>> '{status,capacity}', ''), l.status_json #>> '{spec,request}', '')
  from l where not l.deleted`+where+`
 order by l.namespace, l.name`, args...)
	if err != nil {
		return nil, fmt.Errorf("비용: PVC 조회: %w", err)
	}
	var out []cost.Claim
	var c cost.Claim
	var size string
	_, err = pgx.ForEachRow(rows, []any{&c.Namespace, &c.Name, &c.Phase, &size}, func() error {
		c.Bytes = quantity(size)
		out = append(out, c)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("비용: PVC 읽기: %w", err)
	}
	return out, nil
}

func (s *Store) costVolumes(ctx context.Context, cluster string) ([]cost.Volume, error) {
	rows, err := s.pool.Query(ctx, costLatest+`
select l.name, coalesce(l.status_json #>> '{status,phase}', ''), coalesce(l.status_json #>> '{spec,capacity}', '')
  from l where not l.deleted order by l.name`, cluster, "PersistentVolume")
	if err != nil {
		return nil, fmt.Errorf("비용: PV 조회: %w", err)
	}
	var out []cost.Volume
	var v cost.Volume
	var size string
	_, err = pgx.ForEachRow(rows, []any{&v.Name, &v.Phase, &size}, func() error {
		v.Bytes = quantity(size)
		out = append(out, v)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("비용: PV 읽기: %w", err)
	}
	return out, nil
}

func (s *Store) costNodes(ctx context.Context, cluster string) ([]cost.Node, error) {
	rows, err := s.pool.Query(ctx, costLatest+`
select l.name, coalesce(l.status_json #>> '{status,allocatable,cpu}', ''), coalesce(l.status_json #>> '{status,allocatable,memory}', '')
  from l where not l.deleted order by l.name`, cluster, "Node")
	if err != nil {
		return nil, fmt.Errorf("비용: 노드 조회: %w", err)
	}
	var out []cost.Node
	var name, cpu, mem string
	_, err = pgx.ForEachRow(rows, []any{&name, &cpu, &mem}, func() error {
		out = append(out, cost.Node{Name: name, CPU: quantity(cpu), Memory: quantity(mem)})
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("비용: 노드 읽기: %w", err)
	}
	return out, nil
}
