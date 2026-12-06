package store

import (
	"context"
	"fmt"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5"
)

// ProposalObject 는 제안 번호를 이름에 담은, 지금 클러스터에 있는 오브젝트다 (승인한 제안이 실제로 적용됐는지).
type ProposalObject struct {
	Group     string `json:"group"`
	Resource  string `json:"resource"`
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
	UID       string `json:"uid,omitempty"`
}

// Proposal 은 챗봇이 올린 제안 글(라벨 proposal) 하나와, 그 번호를 이름에 담은 오브젝트들이다.
type Proposal struct {
	PodMessage
	ID      string           `json:"proposal"`
	Applied []ProposalObject `json:"applied"`
}

// 제안 번호: 이름 일부로 찾으므로 너무 짧거나 이름에 못 쓰는 글자는 받지 않는다.
var proposalID = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{5,62}$`)

// Proposals 는 볼 수 있는 채널의 챗봇 글 가운데 제안(라벨 proposal)을 최근 것부터, 번호마다 하나씩 준다.
// 정책 제안처럼 사람이 승인하면 무언가 만들어지는 흐름을 한곳에서 보려고 쓴다. 승인해 만든 오브젝트의 이름에 번호가 들어 있으면
// (예: runtime-guard-learned-<번호>-block) 수집한 오브젝트(catalog_object)에서 찾아 적용됨으로 보인다.
func (s *Store) Proposals(ctx context.Context, who Actor, cluster string, since time.Time, limit int) ([]Proposal, error) {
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
  and kind = 'bot' and labels ? 'proposal' and updated_at >= $3
order by updated_at desc, id desc limit $4`, ids, unsorted, since, limit*3)
	if err != nil {
		return nil, fmt.Errorf("제안 글 조회: %w", err)
	}
	all, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (PodMessage, error) {
		var p PodMessage
		m, err := scanMessage(r, &p.Channel)
		p.Message = m
		return p, err
	})
	if err != nil {
		return nil, fmt.Errorf("제안 글 조회: %w", err)
	}
	out, seen, patterns := []Proposal{}, map[string]bool{}, []string{}
	for _, p := range all {
		id := p.Labels["proposal"]
		if !proposalID.MatchString(id) || seen[id] || len(out) >= limit {
			continue
		}
		seen[id] = true
		p.ChannelName = names[p.Channel]
		out = append(out, Proposal{PodMessage: p, ID: id, Applied: []ProposalObject{}})
		patterns = append(patterns, "%"+escapeLike(id)+"%")
	}
	if len(out) == 0 {
		return out, nil
	}
	objs, err := s.pool.Query(ctx, `
select api_group, resource, namespace, name, uid from catalog_object
where cluster_id = $1 and name like any($2) order by api_group, resource, namespace, name limit 200`, cluster, patterns)
	if err != nil {
		return nil, fmt.Errorf("제안으로 만든 오브젝트 조회: %w", err)
	}
	found, err := pgx.CollectRows(objs, func(r pgx.CollectableRow) (ProposalObject, error) {
		var o ProposalObject
		return o, r.Scan(&o.Group, &o.Resource, &o.Namespace, &o.Name, &o.UID)
	})
	if err != nil {
		return nil, fmt.Errorf("제안으로 만든 오브젝트 조회: %w", err)
	}
	for i := range out {
		for _, o := range found {
			if containsWord(o.Name, out[i].ID) {
				out[i].Applied = append(out[i].Applied, o)
			}
		}
	}
	return out, nil
}

// containsWord 는 name 안에 id 가 이름 조각(- 또는 . 경계)으로 들어 있는지다: abc 가 xabcx 에 걸리지 않게.
func containsWord(name, id string) bool {
	for i := 0; i+len(id) <= len(name); i++ {
		if name[i:i+len(id)] != id {
			continue
		}
		before := i == 0 || name[i-1] == '-' || name[i-1] == '.'
		after := i+len(id) == len(name) || name[i+len(id)] == '-' || name[i+len(id)] == '.'
		if before && after {
			return true
		}
	}
	return false
}
