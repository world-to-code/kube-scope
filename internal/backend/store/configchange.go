package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// maxConfigChanges 는 한 번에 읽는 ConfigMap 변경의 수다. 넘으면 최근 것만 읽는다.
const maxConfigChanges = 1000

// ConfigChange 는 값이 바뀐 ConfigMap 의 관측이다. 값은 없고, 볼 수 있는 키의 이름만 있다.
type ConfigChange struct {
	UID    string
	At     time.Time
	Keys   []string
	More   bool // 에이전트가 다 싣지 못했다
	Hidden bool // 볼 권한이 없는 키를 뺐다
}

// ConfigChanges 는 주어진 ConfigMap 의 키가 [from, to] 에 바뀐 것을 최신순으로 돌려준다.
func (s *Store) ConfigChanges(ctx context.Context, cluster string, uids []string, from, to time.Time) ([]ConfigChange, error) {
	if len(uids) == 0 {
		return nil, nil
	}
	args := []any{cluster, uids, from, to, maxConfigChanges}
	scope := scopeKinds(ctx, History, &args)
	rows, err := s.pool.Query(ctx, `
select uid, kind, namespace, name, observed_at,
       jsonb_build_object('changedKeys', status_json->'changedKeys', 'changedKeysMore', coalesce(status_json->'changedKeysMore', 'false'))
  from resource_observation
 where cluster_id = $1 and uid = any($2) and observed_at >= $3 and observed_at <= $4
   and kind = 'ConfigMap' and event_type = 'Updated' and not snapshot and status_json ? 'changedKeys'`+scope+`
 order by observed_at desc, seq desc limit $5`, args...)
	if err != nil {
		return nil, fmt.Errorf("ConfigMap 변경 조회: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (ConfigChange, error) {
		var r ResourceRow
		var status []byte
		if err := row.Scan(&r.UID, &r.Kind, &r.Namespace, &r.Name, &r.ObservedAt, &status); err != nil {
			return ConfigChange{}, err
		}
		r.StatusJSON = status
		hideKeys(ctx, &r)
		var d struct {
			Keys   []string `json:"changedKeys"`
			More   bool     `json:"changedKeysMore"`
			Hidden bool     `json:"keysHidden"`
		}
		if err := json.Unmarshal(r.StatusJSON, &d); err != nil {
			return ConfigChange{}, fmt.Errorf("바뀐 키 해석 (%s): %w", r.UID, err)
		}
		return ConfigChange{UID: r.UID, At: r.ObservedAt.UTC(), Keys: d.Keys, More: d.More, Hidden: d.Hidden}, nil
	})
	if err != nil {
		return nil, fmt.Errorf("ConfigMap 변경 조회: %w", err)
	}
	return out, nil
}
