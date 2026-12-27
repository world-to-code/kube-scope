package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// routePreviewScan 은 미리 보기에서 읽는 글의 최대 수다. 넘으면 Partial 을 켠다.
const routePreviewScan = 20000

// RoutePreview 는 연결 조건을 저장하기 전에, 지난 기간의 글로 그 조건을 시험한 결과다.
// 같은 알림이 여러 채널에 들어간 것은 한 번으로 센다. 숫자만 돌려주고 글은 보여 주지 않는다.
type RoutePreview struct {
	Days int `json:"days"`
	// Total 은 그 기간에 들어온 알림·챗봇 글 수, Match 는 이 조건이면 이 채널로 왔을 수.
	Total int `json:"total"`
	Match int `json:"match"`
	// Unsorted 는 Match 가운데 지금 "기타 알림"(어느 채널에도 맞지 않음)에 있는 수. 저장하면 그만큼 빠진다.
	Unsorted int  `json:"unsorted"`
	Partial  bool `json:"partial,omitempty"`
}

// PreviewRoutes 는 채널의 받는 조건을 바꿀 수 있는 사람에게 routes 를 지난 days 일의 글에 대어 본다.
func (s *Store) PreviewRoutes(ctx context.Context, who Actor, channel string, routes []ChannelRoute, days int) (RoutePreview, error) {
	out := RoutePreview{Days: days}
	if days < 1 || days > 30 {
		return out, access.ErrInvalid
	}
	if err := checkRoutes(routes); err != nil {
		return out, err
	}
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return out, err
	}
	if _, err := channelUnit(ctx, s.pool, st, who.ID, channel, access.ChannelEdit); err != nil {
		return out, err
	}
	rows, err := s.pool.Query(ctx, `
select source, labels, unsorted from (
  select distinct on (source, kind, case when fingerprint <> '' then fingerprint else title || '|' || created_at::text end)
    source, labels, bool_or(channel_id is null) over (partition by source, kind, case when fingerprint <> '' then fingerprint else title || '|' || created_at::text end) as unsorted, created_at
  from channel_message
  where kind in ('alert', 'bot') and created_at > $1
) m order by created_at desc limit $2`, time.Now().Add(-time.Duration(days)*24*time.Hour), routePreviewScan+1)
	if err != nil {
		return out, fmt.Errorf("연결 조건 미리 보기: %w", err)
	}
	type row struct {
		source   string
		labels   map[string]string
		unsorted bool
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (row, error) {
		var x row
		var raw []byte
		if err := r.Scan(&x.source, &raw, &x.unsorted); err != nil {
			return x, err
		}
		_ = json.Unmarshal(raw, &x.labels)
		return x, nil
	})
	if err != nil {
		return out, fmt.Errorf("연결 조건 미리 보기: %w", err)
	}
	if len(list) > routePreviewScan {
		list, out.Partial = list[:routePreviewScan], true
	}
	out.Total = len(list)
	for _, m := range list {
		if routesMatch(routes, m.source, m.labels) {
			out.Match++
			if m.unsorted {
				out.Unsorted++
			}
		}
	}
	return out, nil
}

// routesMatch 는 조건 가운데 하나라도 맞는지 본다 (조건 사이는 또는, 조건 안 라벨은 그리고).
func routesMatch(routes []ChannelRoute, source string, labels map[string]string) bool {
	for i := range routes {
		r := &routes[i]
		if (r.Source == source || r.Source == AnySource) && r.Matches(labels) {
			return true
		}
	}
	return false
}
