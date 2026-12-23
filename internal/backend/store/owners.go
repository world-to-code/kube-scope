package store

import (
	"context"
	"encoding/json"
	"fmt"
)

// OwnerRow 는 리소스와 그 소유자 참조다.
type OwnerRow struct {
	UID, Kind, Namespace, Name string
	OwnerRefs                  []OwnerRef
}

// Owners 는 uid 마다 마지막으로 알려진 이름과 소유자 참조를 돌려준다. 이미 지워진 리소스도 포함한다.
// 소유자 참조가 빠진 관측(대조로 찾아낸 삭제 등)보다 들어 있는 관측을 먼저 쓴다. 관측이 없는 uid 는 빠진다.
func (s *Store) Owners(ctx context.Context, cluster string, uids []string) (map[string]OwnerRow, error) {
	args := []any{cluster, uids}
	// uid 마다 색인(cluster_id, uid, observed_at desc)으로 한 줄만 읽는다: 소유자가 적힌 가장 최근 관측, 없으면 가장 최근 관측.
	// 모든 관측을 모아 정렬하던 distinct on 보다 이력이 긴 Pod 에서 수십 배 빠르다.
	withOwner := scopeKinds(ctx, View, &args)
	latest := scopeKinds(ctx, View, &args)
	rows, err := s.pool.Query(ctx, `
select u.uid, coalesce(a.kind, b.kind), coalesce(a.namespace, b.namespace), coalesce(a.name, b.name), coalesce(a.owner_refs, b.owner_refs)
  from unnest($2::text[]) as u(uid)
  left join lateral (
    select kind, namespace, name, owner_refs from resource_observation
     where cluster_id = $1 and uid = u.uid and jsonb_typeof(owner_refs) = 'array' and owner_refs <> '[]'::jsonb`+withOwner+`
     order by observed_at desc, seq desc limit 1) a on true
  left join lateral (
    select kind, namespace, name, owner_refs from resource_observation
     where a.kind is null and cluster_id = $1 and uid = u.uid`+latest+`
     order by observed_at desc, seq desc limit 1) b on true
 where coalesce(a.kind, b.kind) is not null`, args...)
	if err != nil {
		return nil, fmt.Errorf("소유자 조회: %w", err)
	}
	defer rows.Close()
	out := make(map[string]OwnerRow, len(uids))
	for rows.Next() {
		var r OwnerRow
		var owners []byte
		if err := rows.Scan(&r.UID, &r.Kind, &r.Namespace, &r.Name, &owners); err != nil {
			return nil, fmt.Errorf("소유자 조회: %w", err)
		}
		if len(owners) > 0 {
			if err := json.Unmarshal(owners, &r.OwnerRefs); err != nil {
				return nil, fmt.Errorf("소유자 참조 해석 (%s): %w", r.UID, err)
			}
		}
		out[r.UID] = r
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("소유자 조회: %w", err)
	}
	return out, nil
}
