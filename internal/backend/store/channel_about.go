package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// PodMessage 는 파드 하나를 가리키는 채널 글과 그 채널이다.
type PodMessage struct {
	Message
	Channel     string `json:"channel"`
	ChannelName string `json:"channelName"`
}

// AboutPod 는 볼 수 있는 채널의 알림·챗봇 글 가운데 namespace/pod 를 가리키는(라벨 namespace, pod) 것이다. 시각 순.
// 같은 알림이 여러 채널에 들어왔으면 먼저 찾은 채널의 것 하나만 둔다.
func (s *Store) AboutPod(ctx context.Context, who Actor, namespace, pod string, from, to time.Time, limit int) ([]PodMessage, error) {
	chans, err := s.Channels(ctx, who)
	if err != nil {
		return nil, err
	}
	ids, names, unsorted := []string{}, map[string]string{}, false
	for _, c := range chans {
		names[c.ID] = c.Name
		if c.ID == UnsortedChannel {
			unsorted = true
		} else {
			ids = append(ids, c.ID)
		}
	}
	rows, err := s.pool.Query(ctx, `
select `+messageCols+`, coalesce(channel_id::text, '`+UnsortedChannel+`')
from channel_message
where (channel_id::text = any($1) or ($2 and channel_id is null))
  and kind in ('alert', 'bot') and labels->>'namespace' = $3 and labels->>'pod' = $4
  and created_at >= $5 and created_at <= $6
order by created_at, id limit $7`, ids, unsorted, namespace, pod, from, to, limit*3)
	if err != nil {
		return nil, fmt.Errorf("파드의 채널 글 조회: %w", err)
	}
	all, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (PodMessage, error) {
		var p PodMessage
		m, err := scanMessage(r, &p.Channel)
		p.Message = m
		return p, err
	})
	if err != nil {
		return nil, fmt.Errorf("파드의 채널 글 조회: %w", err)
	}
	out, seen := []PodMessage{}, map[string]bool{}
	for _, p := range all {
		k := p.Kind + "|" + p.Fingerprint + "|" + p.Title
		if p.Fingerprint == "" {
			k += "|" + p.CreatedAt.Truncate(time.Second).String()
		}
		if seen[k] || len(out) >= limit {
			continue
		}
		seen[k] = true
		p.ChannelName = names[p.Channel]
		out = append(out, p)
	}
	return out, nil
}
