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
	scope := scopeKinds(ctx, View, &args)
	rows, err := s.pool.Query(ctx, `
select distinct on (uid) uid, kind, namespace, name, owner_refs
  from resource_observation where cluster_id = $1 and uid = any($2)`+scope+`
 order by uid, (coalesce(owner_refs, 'null'::jsonb) in ('null'::jsonb, '[]'::jsonb)), observed_at desc, seq desc`, args...)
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
