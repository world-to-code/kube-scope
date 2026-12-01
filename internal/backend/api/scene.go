package api

import (
	"context"
	"encoding/json"
	"slices"
	"sort"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 재연의 관계 그림: 워크로드 둘레의 리소스와, 관계마다 이어져 있던 시간.
// base 와 관측은 모두 요청한 사람의 권한으로 거른 것이라, 볼 수 없는 리소스는 관계에도 나오지 않는다.

const (
	maxSceneRelated = 80
	// 관계를 다시 계산하며 읽는 행의 상한. 넘으면 관계가 이어진 시간을 양 끝이 있던 시간으로 어림한다.
	maxSceneWork = 30000
)

type storySpan struct {
	From time.Time  `json:"from"` // 구간의 시작과 같으면 그 전부터 이어져 있었다
	To   *time.Time `json:"to"`   // null 이면 구간이 끝날 때까지
	// FromApprox 는 From 이 이어진 때가 아니라 이어진 것을 처음 안 때라는 뜻이다.
	FromApprox bool `json:"fromApprox,omitempty"`
}

type storyLink struct {
	Edge
	Spans []storySpan `json:"spans"`
}

type scene struct {
	related   []*storyMember
	links     []storyLink
	approx    bool // 관계의 시간이 어림값이다
	truncated bool // 주변 리소스나 관측을 일부만 담았다
}

// sceneNeighbors 는 워크로드와 그 아래 것(in) 둘레의 리소스를 중요한 것부터 add 로 넘긴다.
func sceneNeighbors(st *State, root string, in map[string]bool, add func(uid string)) {
	members := make([]string, 0, len(in))
	for uid := range in {
		members = append(members, uid)
	}
	sort.Strings(members)
	each := func(uids []string, edges map[string][]Edge, incoming bool, types ...string) []string {
		var out []string
		for _, uid := range uids {
			for _, e := range edges[uid] {
				other := e.Target
				if incoming {
					other = e.Source
				}
				if slices.Contains(types, e.Type) && !in[other] && !slices.Contains(out, other) {
					out = append(out, other)
					add(other)
				}
			}
		}
		return out
	}
	for uid, n := root, 0; n < 8; n++ {
		o, ok := st.owner[uid]
		if !ok {
			break
		}
		add(o)
		uid = o
	}
	services := each(members, st.in, true, "selects")
	routes := each(services, st.in, true, "routes")
	each(routes, st.in, true, "routes") // Gateway
	each(members, st.out, false, "runsOn")
	each(members, st.in, true, "scales", "protects")
	for _, uid := range each(members, st.out, false, "uses") {
		each([]string{uid}, st.out, false, "binds")
	}
}

// edgeKey 는 행에서 관계를 정하는 부분이다. 이것이 그대로면 관계를 다시 계산하지 않는다.
func edgeKey(r store.ResourceRow) string {
	switch r.Kind {
	case "Pod":
		var d struct {
			Spec struct {
				NodeName string `json:"nodeName"`
			} `json:"spec"`
			Status struct {
				Phase string `json:"phase"`
			} `json:"status"`
		}
		_ = json.Unmarshal(r.StatusJSON, &d)
		done := d.Status.Phase == "Succeeded" || d.Status.Phase == "Failed"
		return d.Spec.NodeName + map[bool]string{true: "|done"}[done]
	case "EndpointSlice", "HTTPRoute", "GRPCRoute", "Ingress", "PersistentVolumeClaim", "HorizontalPodAutoscaler", "PodDisruptionBudget":
		return string(r.StatusJSON)
	}
	return ""
}

func sliceTargets(r store.ResourceRow) []string {
	var d struct {
		Targets []string `json:"targets"`
	}
	_ = json.Unmarshal(r.StatusJSON, &d)
	return d.Targets
}

// receiving 은 EndpointSlice 를 트래픽을 받는 Pod 만 남긴 모습으로 바꾼다. 예전 기록에는 준비 상태가 없어 가리킨 Pod 를 모두 쓴다.
// known 이 false 면 엔드포인트는 있지만 어느 Pod 인지 기록되지 않은 것이다.
func receiving(r store.ResourceRow) (out store.ResourceRow, known bool) {
	if r.Kind != "EndpointSlice" || len(r.StatusJSON) == 0 {
		return r, true
	}
	var d struct {
		Targets   []string `json:"targets"`
		Ready     int64    `json:"readyEndpointCount"`
		NotReady  int64    `json:"notReadyEndpointCount"`
		Omitted   int64    `json:"endpointsOmitted"`
		Endpoints []struct {
			Ready  *bool `json:"ready"`
			Target struct {
				UID string `json:"uid"`
			} `json:"target"`
		} `json:"endpoints"`
	}
	if json.Unmarshal(r.StatusJSON, &d) != nil {
		return r, false
	}
	known = len(d.Targets) > 0 || len(d.Endpoints) > 0 || d.Ready+d.NotReady == 0
	if len(d.Endpoints) > 0 && d.Omitted == 0 {
		d.Targets = nil
		for _, e := range d.Endpoints {
			if e.Target.UID != "" && (e.Ready == nil || *e.Ready) {
				d.Targets = append(d.Targets, e.Target.UID)
			}
		}
	}
	r.StatusJSON, _ = json.Marshal(map[string]any{"targets": d.Targets})
	return r, known
}

func (s *Server) scene(ctx context.Context, base *State, obs []store.ObservationRow, root, ns string, in map[string]bool, from, to time.Time) (scene, error) {
	out := scene{related: []*storyMember{}, links: []storyLink{}}
	load := func(namespace string) error {
		more, err := s.store.Observations(ctx, s.cluster, &namespace, from, to, maxStoryObservations)
		out.truncated = out.truncated || len(more) == maxStoryObservations
		obs = obs[:len(obs):len(obs)]
		for _, o := range more {
			if o.ObservedAt.After(from) { // 시작까지의 일은 base 에 있다
				obs = append(obs, o)
			}
		}
		return err
	}
	if ns != "" { // Node, PV
		if err := load(""); err != nil {
			return out, err
		}
	}

	// 구간 안에 한 번이라도 있던 것을 마지막 모습으로 모은다. EndpointSlice 는 가리킨 적이 있는 Pod 를 모두 합친다.
	last := map[string]store.ResourceRow{}
	targets := map[string][]string{}
	see := func(r store.ResourceRow) {
		if _, ok := last[r.UID]; r.Deleted && ok {
			return // 지워질 때의 기록보다 그 직전의 모습이 온전하다
		}
		r.Deleted = false
		last[r.UID] = r
		if r.Kind == "EndpointSlice" {
			for _, t := range sliceTargets(r) {
				if !slices.Contains(targets[r.UID], t) {
					targets[r.UID] = append(targets[r.UID], t)
				}
			}
		}
	}
	for _, r := range base.Rows {
		see(r)
	}
	for _, o := range obs {
		see(o.ResourceRow)
	}
	union := make([]store.ResourceRow, 0, len(last))
	for uid, r := range last {
		if t := targets[uid]; len(t) > 0 {
			r.StatusJSON, _ = json.Marshal(map[string]any{"targets": t})
		}
		union = append(union, r)
	}
	sort.Slice(union, func(i, j int) bool { return union[i].UID < union[j].UID })
	whole := NewState(to, union)

	keep := map[string]bool{}
	var order []string
	add := func(uid string) {
		if in[uid] || keep[uid] {
			return
		}
		if len(order) == maxSceneRelated {
			out.truncated = true
			return
		}
		keep[uid] = true
		order = append(order, uid)
	}
	sceneNeighbors(whole, root, in, add)
	sceneNeighbors(base, root, in, add) // 같은 이름으로 다시 만들어진 것은 앞의 것이 base 에만 있다

	// 다른 네임스페이스의 것(Gateway 등)도 구간 안의 변화를 읽는다.
	loaded := map[string]bool{ns: true, "": true}
	for _, uid := range order {
		if n := last[uid].Namespace; !loaded[n] {
			loaded[n] = true
			if err := load(n); err != nil {
				return out, err
			}
		}
	}
	sort.SliceStable(obs, func(i, j int) bool { return obs[i].ObservedAt.Before(obs[j].ObservedAt) })

	// EndpointSlice 는 그리지 않지만 Service 와 Pod 를 잇는 근거라 같이 계산한다.
	tracked := func(uid string) bool {
		if in[uid] || keep[uid] {
			return true
		}
		o, ok := whole.owner[uid]
		return ok && keep[o] && last[uid].Kind == "EndpointSlice"
	}
	members := map[string]*storyMember{}
	now := map[string]store.ResourceRow{}
	known := map[string]bool{}
	apply := func(r store.ResourceRow, at time.Time, first *store.ObservationRow) {
		if !keep[r.UID] {
			return
		}
		m := members[r.UID]
		if m == nil {
			m = &storyMember{ResourceRef: refOf(r), Phases: []storyPhase{}, Points: []storyPoint{}}
			members[r.UID] = m
			if first != nil {
				m.CreatedAt, m.SeenAt = arrival(*first, from)
			}
		}
		at = at.UTC()
		if r.Deleted {
			m.DeletedAt, m.DeletedApprox = &at, r.Reason == goneUnwatched
		}
		if p := pointOf(at, r); len(m.Points) == 0 || !samePoint(m.Points[len(m.Points)-1], p) {
			m.Points = append(m.Points, p)
		}
	}
	for _, r := range base.Rows {
		if tracked(r.UID) {
			now[r.UID], known[r.UID] = receiving(r)
			apply(r, from, nil)
		}
	}

	spans := map[Edge][]storySpan{}
	open := map[Edge]bool{}
	drawn := func(st *State) map[Edge]bool {
		got := map[Edge]bool{}
		for _, e := range st.Edges {
			if e.Type != "refers" && (in[e.Source] || keep[e.Source]) && (in[e.Target] || keep[e.Target]) {
				got[e] = true
			}
		}
		return got
	}
	work := 0
	relink := func(at time.Time, approx bool) {
		if work += len(now) + 1; work > maxSceneWork {
			out.approx = true
			return
		}
		rows := make([]store.ResourceRow, 0, len(now))
		for _, r := range now {
			rows = append(rows, r)
		}
		got := drawn(NewState(at, rows))
		at = at.UTC()
		for e := range open {
			if !got[e] {
				delete(open, e)
				spans[e][len(spans[e])-1].To = &at
			}
		}
		for e := range got {
			if !open[e] {
				open[e] = true
				spans[e] = append(spans[e], storySpan{From: at, FromApprox: approx})
			}
		}
	}
	relink(from, false)
	for _, o := range obs {
		if !tracked(o.UID) {
			continue
		}
		prev, had := now[o.UID]
		apply(o.ResourceRow, o.ObservedAt, &o)
		// 전체 목록으로 알게 됐거나, 앞의 기록에 대상이 빠져 있었으면 언제 이어졌는지 모른다.
		approx := o.Snapshot || (had && !known[o.UID])
		row, ok := receiving(o.ResourceRow)
		if o.Deleted {
			delete(now, o.UID)
		} else {
			now[o.UID], known[o.UID] = row, ok
		}
		if !out.approx && (o.Deleted == had || (!o.Deleted && edgeKey(prev) != edgeKey(row))) {
			relink(o.ObservedAt, approx)
		}
	}
	if out.approx {
		// 시간은 비워 두지 않고 구간 전체로 둔다. 화면은 양 끝이 모두 있을 때만 그린다.
		spans = map[Edge][]storySpan{}
		for e := range drawn(whole) {
			spans[e] = []storySpan{{From: from.UTC()}}
		}
	}

	for _, uid := range order {
		if m := members[uid]; m != nil {
			out.related = append(out.related, m)
		}
	}
	for e, sp := range spans {
		out.links = append(out.links, storyLink{Edge: e, Spans: sp})
	}
	sort.Slice(out.links, func(i, j int) bool {
		a, b := out.links[i].Edge, out.links[j].Edge
		if a.Type != b.Type {
			return a.Type < b.Type
		}
		if a.Source != b.Source {
			return a.Source < b.Source
		}
		return a.Target < b.Target
	})
	return out, nil
}
