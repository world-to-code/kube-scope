package store

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// OwnerScopes 는 리소스를 (몇 단계를 거쳐서든) 만든 워크로드를 access.Scope 의 Owner 모양("그룹/리소스/이름")으로 준다.
// descendants 와 같은 표(resource_owner)로 판단한다. 조회 범위는 적용하지 않으므로 권한을 판정할 때만 쓰고 결과를 보여 주지 않는다.
// 네임스페이스도 보지 않는다. 부르는 쪽이 uid 가 요청한 네임스페이스와 이름의 것인지 확인한다.
func (s *Store) OwnerScopes(ctx context.Context, cluster, uid string) ([]string, error) {
	rows, err := s.pool.Query(ctx, `
with recursive up as (
    select owner_uid, owner_group, owner_kind, owner_name from resource_owner where cluster_id = $1 and uid = $2
    union
    select o.owner_uid, o.owner_group, o.owner_kind, o.owner_name
      from up join resource_owner o on o.cluster_id = $1 and o.uid = up.owner_uid where up.owner_uid <> '')
select owner_group, owner_kind, owner_name from up where owner_uid <> ''`, cluster, uid)
	if err != nil {
		return nil, fmt.Errorf("워크로드 조회: %w", err)
	}
	type owner struct{ group, kind, name string }
	owners, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (o owner, err error) {
		return o, r.Scan(&o.group, &o.kind, &o.name)
	})
	if err != nil {
		return nil, fmt.Errorf("워크로드 해석: %w", err)
	}
	var out []string
	for _, o := range owners {
		if k, ok := KindResources[o.kind]; ok && k.Group == o.group && !k.Cluster {
			out = append(out, k.Group+"/"+k.Name+"/"+o.name)
		}
	}
	return out, nil
}
