package api

import (
	"context"
	"slices"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 지금 상태를 이어 쓰기: 화면 대부분이 지금 상태를 기다리는데, 그때마다 모든 리소스를 상태 JSON 까지 다시 읽었다.
// 한 번 읽은 것을 범위마다 두고 다음에는 그 뒤로 바뀐 리소스만 읽어 바꾼다. 볼 수 있는지는 바뀐 리소스를 읽을 때도 DB 가 가린다.

// LiveReader 는 지금 상태에서 바뀐 것만 읽는 저장소다. 아니면 매번 전부 읽는다.
type LiveReader interface {
	StateHead(ctx context.Context, cluster string) (store.StateHead, error)
	StateSince(ctx context.Context, cluster string, at time.Time, seq int64) ([]string, []store.ResourceRow, error)
}

const (
	// liveFull 이 지나면 뒤에서 전부 새로 읽는다. 번호가 그대로인 채 내용만 바뀐 것(에이전트를 새 버전으로 올린 때)이 이때 들어온다.
	liveFull = time.Minute
	// liveIdle 동안 아무도 보지 않은 상태는 버린다.
	liveIdle = 15 * time.Minute
	liveMax  = 8
	liveWait = 20 * time.Second
)

type liveKey struct{ scope, cluster string }

// liveBase 는 한 범위의 지금 상태다. rows 는 바꾸지 않고 새로 만들어 갈아 끼운다.
type liveBase struct {
	head store.StateHead
	rows []store.ResourceRow
	full time.Time // 전부 읽은 때
	used time.Time
}

// liveRows 는 지금의 리소스 전부다.
func (s *Server) liveRows(ctx context.Context, at time.Time) ([]store.ResourceRow, error) {
	cluster := s.cl(ctx)
	d, ok := s.store.(LiveReader)
	if !ok {
		return s.store.StateAt(ctx, cluster, at)
	}
	key := liveKey{store.ScopeFrom(ctx).Key(), cluster}
	now := s.now()
	s.mu.Lock()
	base := s.live[key]
	s.mu.Unlock()
	if base == nil || now.Sub(base.used) > liveIdle {
		return s.liveLoad(ctx, d, key, at)
	}
	head, err := d.StateHead(ctx, cluster)
	if err != nil {
		return nil, err
	}
	// 줄었으면 보존 기간이 지난 것을 치운 것이고, at 보다 뒤의 관측이 있으면 시계가 어긋난 것이다. 전부 읽어 맞춘다.
	if head.Count < base.head.Count || head.Seq < base.head.Seq || head.Newest.After(at) {
		return s.liveLoad(ctx, d, key, at)
	}
	uids, changed, err := d.StateSince(ctx, cluster, at, base.head.Seq)
	if err != nil {
		return nil, err
	}
	rows := mergeRows(base.rows, uids, changed)
	s.keepLive(key, &liveBase{head: head, rows: rows, full: base.full, used: now})
	if now.Sub(base.full) > liveFull {
		s.liveFlight.DoChan(key.scope+"|"+cluster, func() (any, error) {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), liveWait)
			defer cancel()
			if _, err := s.liveLoad(ctx, d, key, s.now().UTC()); err != nil {
				s.log.Warn("지금 상태를 새로 읽지 못했다", "err", err)
			}
			return nil, nil
		})
	}
	return rows, nil
}

// liveLoad 는 전부 읽는다. 위치를 먼저 읽어, 읽는 사이에 들어온 것은 다음에 다시 읽는다.
func (s *Server) liveLoad(ctx context.Context, d LiveReader, key liveKey, at time.Time) ([]store.ResourceRow, error) {
	head, err := d.StateHead(ctx, key.cluster)
	if err != nil {
		return nil, err
	}
	rows, err := s.store.StateAt(ctx, key.cluster, at)
	if err != nil {
		return nil, err
	}
	now := s.now()
	s.keepLive(key, &liveBase{head: head, rows: rows, full: now, used: now})
	return rows, nil
}

func (s *Server) keepLive(key liveKey, b *liveBase) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, v := range s.live {
		if b.used.Sub(v.used) > liveIdle {
			delete(s.live, k)
		}
	}
	if _, ok := s.live[key]; !ok && len(s.live) >= liveMax {
		var oldest liveKey
		for k, v := range s.live {
			if o := s.live[oldest]; o == nil || v.used.Before(o.used) {
				oldest = k
			}
		}
		delete(s.live, oldest)
	}
	if s.live == nil {
		s.live = map[liveKey]*liveBase{}
	}
	s.live[key] = b
}

// mergeRows 는 rows 에서 uids 를 빼고 changed 를 더한 새 목록이다.
func mergeRows(rows []store.ResourceRow, uids []string, changed []store.ResourceRow) []store.ResourceRow {
	if len(uids) == 0 {
		return rows
	}
	gone := make(map[string]bool, len(uids))
	for _, u := range uids {
		gone[u] = true
	}
	out := slices.Grow([]store.ResourceRow(nil), len(rows)+len(changed))
	for _, r := range rows {
		if !gone[r.UID] {
			out = append(out, r)
		}
	}
	return append(out, changed...)
}
