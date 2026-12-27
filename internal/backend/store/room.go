package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// ── 네임스페이스 하나로 줄이는 범위 (질문방의 챗봇 질문 토큰) ─────────────────────────

// namespaceFilter 는 정한 네임스페이스들 안만 보이게 한다. 클러스터 범위 리소스(Node 등)는 보이지 않는다.
// 질문방은 하나, 네임스페이스에 묶인 채널의 질문은 그 채널의 네임스페이스들이다.
type namespaceFilter struct{ ns []string }

func (n namespaceFilter) cond(column string, args *[]any) string {
	*args = append(*args, n.ns)
	return fmt.Sprintf("%s = any($%d::text[])", column, len(*args))
}

func (n namespaceFilter) kinds(_ Action, args *[]any) string  { return n.cond("namespace", args) }
func (n namespaceFilter) catalog(args *[]any) string          { return n.cond("namespace", args) }
func (n namespaceFilter) events(args *[]any) string           { return n.cond("namespace", args) }
func (n namespaceFilter) sees(_ Action, _, ns, _ string) bool { return slices.Contains(n.ns, ns) }
func (namespaceFilter) seesAll(Action, string) bool           { return false }
func (namespaceFilter) partial(string) bool                   { return true }
func (n namespaceFilter) configKey(ns, _, _ string) bool      { return slices.Contains(n.ns, ns) }

// SplitNamespaces 는 쉼표로 이은 네임스페이스 제한을 나눈다 (토큰의 namespace 열, AgentScope.Limit).
func SplitNamespaces(limit string) []string {
	out := []string{}
	for _, ns := range strings.Split(limit, ",") {
		if ns = strings.TrimSpace(ns); ns != "" && !slices.Contains(out, ns) {
			out = append(out, ns)
		}
	}
	return out
}

// NamespaceScope 는 그 네임스페이스들 안으로 줄이는 범위다. namespace 는 하나이거나 쉼표로 이은 여럿이다.
func NamespaceScope(namespace string) (*Scope, error) {
	list := SplitNamespaces(namespace)
	if len(list) == 0 {
		return nil, errors.New("네임스페이스가 비었다")
	}
	return newScope(namespaceFilter{list}, list)
}

// ── 챗봇이 받는 권한 요약 ───────────────────────────────────────────────────

// AgentScope 는 챗봇이 KubeScope 밖의 도구(k8s, Loki, Prometheus)를 쓸 때 지킬 범위다. 묻는 사람의 권한에서 만든다.
// 네임스페이스 단위로만 줄 수 있으므로, 이름이나 워크로드로 좁힌 권한은 넣지 않는다 (그 네임스페이스를 통째로 보게 되므로).
type AgentScope struct {
	Namespaces []string `json:"namespaces"` // 리소스(Pod 등)를 볼 수 있는 곳
	Logs       []string `json:"logs"`       // 로그를 볼 수 있는 곳
	Metrics    []string `json:"metrics"`    // 사용량을 볼 수 있는 곳
	Cluster    bool     `json:"cluster"`    // 노드 같은 클러스터 범위 리소스를 볼 수 있다
	Limit      string   `json:"limit,omitempty"`
}

// agentKinds 는 네임스페이스 전체를 본다고 할 때 모두 볼 수 있어야 하는 종류다 (이벤트도 볼 수 있어야 한다).
// 챗봇의 쿠버네티스 도구는 이 종류와 그 이벤트를 읽는다.
var agentKinds = []string{"Pod", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob", "Service", "ConfigMap"}

// NewAgentScope 는 sc(묻는 사람의 범위)로 namespaces 가운데 챗봇이 볼 수 있는 곳을 고른다. limit 이 있으면 그 안만.
func NewAgentScope(sc *Scope, namespaces []string, limit string) AgentScope {
	out := AgentScope{Namespaces: []string{}, Logs: []string{}, Metrics: []string{}, Limit: limit}
	only := SplitNamespaces(limit)
	for _, ns := range namespaces {
		if ns == "" || limit != "" && !slices.Contains(only, ns) {
			continue
		}
		if !slices.ContainsFunc(agentKinds, func(k string) bool { return !sc.Sees(View, k, ns, "") }) && sc.Sees(Events, "Pod", ns, "") {
			out.Namespaces = append(out.Namespaces, ns)
			if sc.Sees(Logs, "Pod", ns, "") {
				out.Logs = append(out.Logs, ns)
			}
			if sc.Sees(Metrics, "Pod", ns, "") {
				out.Metrics = append(out.Metrics, ns)
			}
		}
	}
	out.Cluster = limit == "" && sc.Sees(View, "Node", "", "")
	return out
}

// ── 질문방 ─────────────────────────────────────────────────────────────────

// RoomTarget 은 질문방이 가리키는 그래프의 맨 위 리소스다.
type RoomTarget struct {
	UID       string `json:"uid"`
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

func (t RoomTarget) key() string { return t.Namespace + "/" + t.UID }

// RoomFor 는 uid 의 리소스에서 소유자를 따라 올라가 맨 위의 것을 찾는다. 요청의 범위로 보이는 것까지만 올라간다
// (볼 수 없는 소유자의 이름이 방 이름으로 새지 않게). 리소스 자체를 볼 수 없으면 ErrNotFound.
func (s *Store) RoomFor(ctx context.Context, cluster, uid string) (RoomTarget, error) {
	rows, err := s.Owners(ctx, cluster, []string{uid})
	if err != nil {
		return RoomTarget{}, err
	}
	cur, ok := rows[uid]
	if !ok {
		return RoomTarget{}, ErrNotFound
	}
	for range 6 {
		i := slices.IndexFunc(cur.OwnerRefs, func(o OwnerRef) bool { return o.Controller && o.UID != "" })
		if i < 0 {
			break
		}
		up, err := s.Owners(ctx, cluster, []string{cur.OwnerRefs[i].UID})
		if err != nil {
			return RoomTarget{}, err
		}
		next, ok := up[cur.OwnerRefs[i].UID]
		if !ok || next.Namespace != cur.Namespace {
			break
		}
		cur = next
	}
	if cur.Namespace == "" {
		return RoomTarget{}, access.ErrInvalid // 클러스터 범위 리소스에는 질문방을 만들지 않는다
	}
	return RoomTarget{UID: cur.UID, Kind: cur.Kind, Namespace: cur.Namespace, Name: cur.Name}, nil
}

// MayAsk 는 사용자가 챗봇에게 물을 수 있는지다: 어느 영역에서든 channel.ask 를 받았거나 (채널 하나에만 받은 것은 그 채널에서만) 최고 관리자.
// 질문방은 영역이 없으므로, 챗봇을 쓸 수 있는 사람인지만 본다 (답은 묻는 사람의 권한으로만 만든다).
func mayAsk(st *access.State, user string) bool {
	if !access.Catalog[access.ChannelAsk].Ready {
		return false
	}
	return st.Root(user) || slices.ContainsFunc(st.Effective(user), func(g access.Grant) bool { return g.Scope.Channel == "" && access.Implies(g.Permission, access.ChannelAsk) })
}

// MayAsk 는 화면이 '챗봇에게 묻기' 를 보일지 정하는 데 쓴다.
func (s *Store) MayAsk(ctx context.Context, who Actor) (bool, error) {
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return false, err
	}
	return mayAsk(st, who.ID), nil
}

// Room 은 질문방을 찾거나 만들어 그 ID 를 준다. 같은 사람이 같은 그래프에서 다시 물으면 같은 방이다.
func (s *Store) Room(ctx context.Context, who Actor, t RoomTarget) (string, error) {
	st, err := s.LoadAccess(ctx)
	if err != nil {
		return "", err
	}
	if !mayAsk(st, who.ID) {
		return "", access.ErrDenied
	}
	if t.UID == "" || t.Namespace == "" || t.Kind == "" || t.Name == "" {
		return "", access.ErrInvalid
	}
	room, _ := json.Marshal(t)
	name := t.Kind + " " + t.Name
	var id string
	err = s.pool.QueryRow(ctx, `
with made as (
  insert into channel (owner_id, room_key, room, name, description, created_by)
  values ($1::uuid, $2, $3::jsonb, $4, $5, $1)
  on conflict (owner_id, room_key) where owner_id is not null do nothing
  returning id::text)
select id from made union all select id::text from channel where owner_id = $1::uuid and room_key = $2 limit 1`,
		who.ID, t.key(), string(room), name, t.Namespace+" 네임스페이스 · 나만 보는 질문방").Scan(&id)
	if err != nil {
		return "", fmt.Errorf("질문방 만들기: %w", err)
	}
	return id, nil
}

// roomOf 는 채널이 질문방이면 그 주인과 네임스페이스를 준다. 질문방이 아니면 owner 가 비었다.
func roomOf(ctx context.Context, q querier, id string) (unit, owner, namespace string, found bool, err error) {
	rows, err := q.Query(ctx, `select coalesce(unit_id::text, ''), coalesce(owner_id::text, ''), coalesce(room->>'namespace', '') from channel where id::text = $1`, id)
	if err != nil {
		return "", "", "", false, fmt.Errorf("채널 조회: %w", err)
	}
	defer rows.Close()
	if !rows.Next() {
		return "", "", "", false, rows.Err()
	}
	err = rows.Scan(&unit, &owner, &namespace)
	return unit, owner, namespace, err == nil, err
}
