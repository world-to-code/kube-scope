package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"sort"
	"sync"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/github"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 재연: 워크로드 하나에 일어난 일을 시간순으로 다시 본다.
// 새로 수집하는 것은 없다. 이미 쌓인 관측(상태 변화)과 Event(컨트롤러·스케줄러·kubelet 이 남긴 기록)를 묶을 뿐이다.

const (
	maxStoryWindow       = 24 * time.Hour
	maxStoryObservations = 50000
	maxStoryEvents       = 5000
	maxStorySteps        = 2000
)

// podPhase 는 Event 이유를 Pod 생애의 단계로 옮긴다.
var podPhase = map[string]string{
	"Scheduled": "scheduled", // 스케줄러가 노드를 배정
	"Pulling":   "pulling",   // kubelet 이 이미지를 받기 시작
	"Pulled":    "pulled",
	"Created":   "created", // 컨테이너 생성
	"Started":   "started",
	"Killing":   "killing",
}

var phaseOrder = map[string]int{"scheduled": 0, "pulling": 1, "pulled": 2, "created": 3, "started": 4, "ready": 5, "killing": 6}

type storyPoint struct {
	At        time.Time `json:"at"`
	Status    string    `json:"status"`
	Reason    string    `json:"reason"`
	Desired   *int64    `json:"desired,omitempty"`
	Ready     *int64    `json:"ready,omitempty"`
	UpToDate  *int64    `json:"upToDate,omitempty"`
	Available *int64    `json:"available,omitempty"`
}

type storyPhase struct {
	Name   string     `json:"name"`
	At     time.Time  `json:"at"`
	PlayAt *time.Time `json:"playAt,omitempty"` // 재생에 쓰는 시각 (storyStep 과 같다)
}

type storyMember struct {
	ResourceRef
	Owner     string       `json:"owner"`     // 직속 소유자 uid ("" 이면 워크로드 자신)
	CreatedAt *time.Time   `json:"createdAt"` // 구간 안에서 만들어졌으면 그 시각, 그 전부터 있었으면 null
	DeletedAt *time.Time   `json:"deletedAt"` // 구간 안에서 지워졌으면 그 시각
	Node      string       `json:"node,omitempty"`
	Images    []string     `json:"images,omitempty"`
	Phases    []storyPhase `json:"phases"` // Pod: 단계가 처음 일어난 시각. ready 는 처음 정상이 된 시각
	// SeenAt 은 그 전부터 있었지만 기록이 구간 중간에 시작됐으면 그 시각이다. 언제 만들어졌는지는 모른다.
	SeenAt *time.Time `json:"seenAt,omitempty"`
	// DeletedApprox 는 지켜보지 않는 사이에 사라졌다는 뜻이다. DeletedAt 은 없어진 것을 확인한 때다.
	DeletedApprox bool `json:"deletedApprox,omitempty"`
	// TerminationInferred 는 종료의 시작을 상태가 아니라 Killing 기록으로 판단했다는 뜻이다.
	TerminationInferred bool         `json:"terminationInferred,omitempty"`
	Points              []storyPoint `json:"points"` // 상태(와 워크로드·ReplicaSet 의 파드 수)가 바뀐 시점들
}

type storyStep struct {
	At         time.Time   `json:"at"`
	hint       time.Time   // 같은 초에 에이전트가 받은 시각. 모르면 0
	PlayAt     time.Time   `json:"playAt"` // 재생에 쓰는 시각. At 이 초 단위이면 그 초 안에서 순서에 맞게 놓은 어림값이다
	Type       string      `json:"type"`   // event | change | edit | deploy | config | security
	Source     string      `json:"source"` // event: 보고한 구성요소 (deployment-controller, default-scheduler, kubelet ...)
	Object     ResourceRef `json:"object"`
	Reason     string      `json:"reason"`
	Message    string      `json:"message,omitempty"`
	Severity   string      `json:"severity,omitempty"`
	Count      int64       `json:"count,omitempty"`
	Change     string      `json:"change,omitempty"` // change: Created | Updated | Deleted
	Status     string      `json:"status,omitempty"`
	PrevStatus *string     `json:"prevStatus,omitempty"`
	// config: 바뀐 ConfigMap 키 중 볼 수 있는 것
	Keys       []string `json:"keys,omitempty"`
	KeysMore   bool     `json:"keysMore,omitempty"`
	KeysHidden bool     `json:"keysHidden,omitempty"`
	// security: Tetragon 이 잡은 실행·차단. Reason 은 조치(SIGKILL·OVERRIDE·POST·EXEC), Message 는 명령줄
	Target      string     `json:"target,omitempty"`
	Parent      string     `json:"parent,omitempty"`
	Hook        string     `json:"hook,omitempty"`
	Policies    []string   `json:"policies,omitempty"`
	Until       *time.Time `json:"until,omitempty"`       // 같은 시도가 잇달아 여러 번이면 마지막 시각
	TargetsMore bool       `json:"targetsMore,omitempty"` // 묶은 기록의 대상이 여럿이다 (Target 은 처음 것)
	UserID      *int64     `json:"userId,omitempty"`
}

func sourceOrder(source string) int {
	switch source {
	case "deployment-controller":
		return 0
	case "replicaset-controller", "statefulset-controller", "daemonset-controller", "job-controller", "cronjob-controller":
		return 1
	case "default-scheduler":
		return 2
	case "kubelet":
		return 3
	}
	return 4
}

func controllerOf(refs []store.OwnerRef) string {
	uid := ""
	for _, o := range refs {
		if uid == "" || o.Controller {
			uid = o.UID
		}
	}
	return uid
}

func (s *Server) window(r *http.Request, def time.Duration) (from, to time.Time, err error) {
	now := s.now().UTC()
	if from, err = parseTime(r, "from"); err != nil {
		return
	}
	if to, err = parseTime(r, "to"); err != nil {
		return
	}
	if to.IsZero() || to.After(now) {
		to = now
	}
	if from.IsZero() {
		from = to.Add(-def)
	}
	if !from.Before(to) {
		return from, to, badRequest("from 은 to 보다 앞서야 한다")
	}
	if to.Sub(from) > maxStoryWindow {
		return from, to, badRequest("구간은 24시간을 넘을 수 없다")
	}
	return from, to, nil
}

func pointOf(at time.Time, r store.ResourceRow) storyPoint {
	p := storyPoint{At: at.UTC(), Status: normStatus(r.Status), Reason: r.Reason}
	if sm := summarize(r); sm != nil && r.Kind != "Pod" {
		p.Desired, p.Ready, p.UpToDate, p.Available = sm.Desired, sm.Ready, sm.UpToDate, sm.Available
	}
	return p
}

func samePoint(a, b storyPoint) bool {
	eq := func(x, y *int64) bool { return (x == nil) == (y == nil) && (x == nil || *x == *y) }
	return a.Status == b.Status && a.Reason == b.Reason && eq(a.Desired, b.Desired) && eq(a.Ready, b.Ready) &&
		eq(a.UpToDate, b.UpToDate) && eq(a.Available, b.Available)
}

func (s *Server) story(r *http.Request) (any, error) {
	uid := r.PathValue("uid")
	from, to, err := s.window(r, time.Hour)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	root, err := s.store.ResourceAt(ctx, s.cl(ctx), uid, to)
	if err != nil {
		return nil, err
	}
	base, err := s.state(ctx, from)
	if err != nil {
		return nil, err
	}
	ns := root.Namespace
	obs, err := s.store.Observations(ctx, s.cl(ctx), &ns, from, to, maxStoryObservations)
	if err != nil {
		return nil, err
	}

	// 기록이 구간 중간에 시작됐으면 거기서부터 재연한다. 그 전의 모습은 알 수 없다.
	var recordedFrom *time.Time
	if at, ok := recordStart(base, obs, uid); ok && at.Before(to) {
		u := at.UTC()
		recordedFrom, from = &u, u
		if base, err = s.state(ctx, from); err != nil {
			return nil, err
		}
	}
	if recordedFrom != nil {
		kept := []store.ObservationRow{}
		for _, o := range obs {
			if o.ObservedAt.After(from) {
				kept = append(kept, o)
			}
		}
		obs = kept
	}

	// 소유 관계: 구간이 시작할 때 있던 것 + 구간 안에서 본 것
	owner := map[string]string{}
	for _, row := range base.Rows {
		if row.Namespace == ns {
			owner[row.UID] = controllerOf(row.OwnerRefs)
		}
	}
	// 구간 안에서 소유자를 잃은 것(격리로 ReplicaSet 이 놓아 준 파드 등)은 앞의 소유자에 남긴다: 그 뒤의 일도 이 워크로드의 이야기다
	for _, o := range obs {
		if c := controllerOf(o.OwnerRefs); c != "" || owner[o.UID] == "" {
			owner[o.UID] = c
		}
	}
	in := map[string]bool{uid: true}
	for grew := true; grew; {
		grew = false
		for child, parent := range owner {
			if !in[child] && in[parent] {
				in[child], grew = true, true
			}
		}
	}

	members := map[string]*storyMember{}
	order := []string{}
	member := func(row store.ResourceRow) *storyMember {
		m := members[row.UID]
		if m == nil {
			m = &storyMember{ResourceRef: refOf(row), Phases: []storyPhase{}, Points: []storyPoint{}}
			if row.UID != uid {
				m.Owner = owner[row.UID]
			}
			members[row.UID] = m
			order = append(order, row.UID)
		}
		if sm := summarize(row); sm != nil && row.Kind == "Pod" {
			if sm.Node != "" {
				m.Node = sm.Node
			}
			if len(sm.Images) > 0 {
				m.Images = sm.Images
			}
		}
		return m
	}
	addPoint := func(m *storyMember, p storyPoint) bool {
		if n := len(m.Points); n > 0 && samePoint(m.Points[n-1], p) {
			return false
		}
		m.Points = append(m.Points, p)
		return true
	}
	firstPhase := func(m *storyMember, name string, at time.Time) {
		for _, p := range m.Phases {
			if p.Name == name {
				return
			}
		}
		m.Phases = append(m.Phases, storyPhase{Name: name, At: at.UTC()})
	}

	for _, row := range base.Rows {
		if in[row.UID] {
			addPoint(member(row), pointOf(from, row))
		}
	}
	steps := []storyStep{}
	for _, o := range obs {
		if !in[o.UID] {
			continue
		}
		m := member(o.ResourceRow)
		at := o.ObservedAt.UTC()
		var prev *string
		if n := len(m.Points); n > 0 {
			p := m.Points[n-1].Status
			prev = &p
		}
		created := false
		if prev == nil {
			m.CreatedAt, m.SeenAt = arrival(o, from)
			created = m.CreatedAt != nil
		}
		if o.Deleted {
			m.DeletedAt, m.DeletedApprox = &at, o.Reason == goneUnwatched
		}
		changed := addPoint(m, pointOf(at, o.ResourceRow))
		st := normStatus(o.Status)
		if o.Kind == "Pod" && st == StatusHealthy && !o.Deleted {
			firstPhase(m, "ready", at)
		}
		// 단계에는 생성·삭제와 상태가 바뀐 것만 싣는다 (파드 수만 바뀐 것은 points 에 있다)
		if created || o.Deleted || (changed && (prev == nil || *prev != st)) {
			change := o.Change
			if created && o.Snapshot { // 지켜보지 않는 사이에 만들어졌다: 그때의 상태는 모른다
				steps = append(steps, storyStep{At: *m.CreatedAt, Type: "change", Object: m.ResourceRef, Change: "Created", Status: StatusUnknown})
				continue
			}
			if o.Snapshot && !o.Deleted {
				if prev == nil {
					continue // 처음 본 것일 뿐 바뀐 것이 아니다
				}
				change = "Updated"
			}
			steps = append(steps, storyStep{At: at, Type: "change", Object: m.ResourceRef, Reason: o.Reason, Change: change, Status: st, PrevStatus: prev})
		}
	}

	evs, err := s.store.Events(ctx, s.cl(ctx), store.EventFilter{Namespace: &ns, From: from, To: to, Limit: maxStoryEvents})
	if err != nil {
		return nil, err
	}
	for i := len(evs) - 1; i >= 0; i-- { // 저장소는 최신순으로 준다. 오래된 것부터 본다.
		e := evs[i]
		if !in[e.UID] {
			continue
		}
		at := e.TS
		if e.FirstTS != nil && !e.FirstTS.Before(from) {
			at = *e.FirstTS // 반복된 Event 는 처음 일어난 때가 단계의 시각이다
		}
		ref := ResourceRef{UID: e.UID, Kind: e.Kind, Namespace: e.Namespace, Name: e.Name}
		if m := members[e.UID]; m != nil {
			ref = m.ResourceRef
			if name, ok := podPhase[e.Reason]; ok && e.Kind == "Pod" {
				firstPhase(m, name, at)
			}
		}
		sev := "INFO"
		if e.Severity == "WARN" {
			sev = "WARN"
		}
		var hint time.Time
		if e.Count <= 1 && !e.Snapshot && e.ObservedAt.Truncate(time.Second).Equal(at.Truncate(time.Second)) {
			hint = e.ObservedAt // 반복된 Event 의 받은 시각은 마지막 것이라 쓰지 않는다
		}
		steps = append(steps, storyStep{At: at.UTC(), hint: hint, Type: "event", Source: e.Component, Object: ref, Reason: e.Reason, Message: e.Message, Severity: sev, Count: e.Count})
	}
	secState, secSteps := s.securitySteps(r, base, obs, members, steps, from, to)
	steps = append(steps, secSteps...)
	// 누가 시켰나: 워크로드의 내용을 바꾼 도구(managedFields)와 Argo CD 의 배포 이력
	rootRows := []store.ResourceRow{root}
	if r, ok := base.Get(uid); ok {
		rootRows = append(rootRows, r)
	}
	for _, o := range obs {
		if o.UID == uid {
			rootRows = append(rootRows, o.ResourceRow)
		}
	}
	for _, e := range editsOf(rootRows, from, to) {
		steps = append(steps, storyStep{At: e.Time, Type: "edit", Source: e.Manager, Object: refOf(root), Reason: e.Operation})
	}
	end, err := s.state(ctx, to)
	if err != nil {
		return nil, err
	}
	deploys := deploysOf(end, root, from, to)
	s.describeDeploys(ctx, deploys)
	for _, d := range deploys {
		steps = append(steps, storyStep{At: d.DeployedAt, Type: "deploy", Source: "argocd", Object: d.Application, Reason: "Sync", Message: d.Revision})
	}

	sc, err := s.scene(ctx, base, obs, uid, ns, in, from, to)
	if err != nil {
		return nil, err
	}
	steps = append(steps, configSteps(obs, sc.related)...)

	inferred := map[string]time.Time{}
	for _, m := range members {
		if m.Kind != "Pod" {
			continue
		}
		if i := settleTermination(m, steps); i >= 0 {
			inferred[m.UID] = steps[i].At
		}
	}
	placeSteps(steps, owner, from, to)
	// 단계와 같은 시각에 그림도 바뀌게 한다.
	for _, st := range steps {
		m := members[st.Object.UID]
		if m == nil || st.Type != "event" {
			continue
		}
		at := st.PlayAt
		for i := range m.Phases {
			if p := &m.Phases[i]; p.PlayAt == nil && p.Name == podPhase[st.Reason] && p.At.Equal(st.At) {
				p.PlayAt = &at
				if kill, ok := inferred[m.UID]; ok && st.Reason == "Killing" && kill.Equal(st.At) {
					m.Points[len(m.Points)-1].At = at
				}
			}
		}
	}
	truncated := len(obs) == maxStoryObservations || len(evs) == maxStoryEvents
	if len(steps) > maxStorySteps {
		steps, truncated = steps[len(steps)-maxStorySteps:], true
	}

	out := make([]*storyMember, 0, len(order))
	for _, id := range order {
		m := members[id]
		sort.SliceStable(m.Phases, func(i, j int) bool {
			a, b := m.Phases[i], m.Phases[j]
			if !a.At.Equal(b.At) {
				return a.At.Before(b.At)
			}
			return phaseOrder[a.Name] < phaseOrder[b.Name] // Event 시각은 초 단위라 같은 초의 단계는 정해진 순서로 둔다
		})
		if id != uid {
			out = append(out, m)
		}
	}
	workload := members[uid]
	if workload == nil { // 구간 내내 변화가 없었고 시작 시점에도 없던 경우 (구간 뒤에 지워진 리소스 등)
		workload = &storyMember{ResourceRef: refOf(root), Phases: []storyPhase{}, Points: []storyPoint{}}
	}
	return map[string]any{"from": from, "to": to, "workload": workload, "members": out, "steps": steps, "deploys": deploys, "truncated": truncated, "recordedFrom": recordedFrom,
		"related": sc.related, "links": sc.links, "linksApprox": sc.approx, "relatedTruncated": sc.truncated, "security": secState}, nil
}

type rolloutItem struct {
	Workload   ResourceRef `json:"workload"`
	ReplicaSet ResourceRef `json:"replicaSet"`
	StartedAt  time.Time   `json:"startedAt"`
	FinishedAt *time.Time  `json:"finishedAt"` // 롤아웃이 끝난 것으로 보이는 시각. 아직이거나 알 수 없으면 null
	Pods       int         `json:"pods"`       // 이 ReplicaSet 아래 구간 안에서 만들어진 Pod 수
	// Origin 은 이 ReplicaSet 이 만들어질 때 적용돼 있던 Argo CD 나 Flux 의 배포(커밋)다. 둘 다 관리하지 않으면 없다.
	Origin *origin `json:"origin,omitempty"`
	// Changes 는 이 배포로 바뀐 이미지·요청·제한이다. 비교할 앞 기록이 없으면 null, 비교했는데 그대로면 빈 배열.
	Changes []rolloutChange `json:"changes"`

	row store.ResourceRow
}

type rolloutChange struct {
	What      string `json:"what"` // image | container | requests.memory | limits.cpu ...
	Container string `json:"container,omitempty"`
	From      string `json:"from"`
	To        string `json:"to"`
}

// rolloutNear: Deployment 의 템플릿이 바뀐 관측과 새 ReplicaSet 의 관측은 이만큼까지 떨어질 수 있다고 본다.
const rolloutNear = 2 * time.Minute

// fillChanges 는 배포마다 앞뒤 템플릿을 비교해 바뀐 것을 채운다. items 는 최신순이고, 최근 50건만 채운다.
func (s *Server) fillChanges(ctx context.Context, items []*rolloutItem, obs []store.ObservationRow, from time.Time) {
	byDep := map[string][]*rolloutItem{}
	for _, it := range items[:min(len(items), 50)] {
		byDep[it.Workload.UID] = append(byDep[it.Workload.UID], it)
	}
	rows := map[string][]store.ResourceRow{}
	for uid := range byDep {
		// 구간 앞의 마지막 모습. 없으면(그 뒤에 생긴 Deployment 등) 구간 안의 관측끼리만 비교한다.
		if r, err := s.store.ResourceAt(ctx, s.cl(ctx), uid, from); err == nil {
			rows[uid] = append(rows[uid], r)
		} else if !errors.Is(err, store.ErrNotFound) {
			s.log.Warn("배포 앞의 모습 조회 실패", "err", err)
		}
	}
	for _, o := range obs {
		if _, ok := byDep[o.UID]; ok && !o.Deleted {
			rows[o.UID] = append(rows[o.UID], o.ResourceRow)
		}
	}
	for uid, its := range byDep {
		var prev *objectJSON
		var since time.Time // 템플릿을 처음 본 때
		for _, r := range rows[uid] {
			cur := parseObject(r.StatusJSON)
			if len(cur.Spec.Template.Containers) == 0 {
				continue // 템플릿이 없는 관측(예전 수집기)은 건너뛴다
			}
			if prev == nil {
				prev, since = &cur, r.ObservedAt
				continue
			}
			near := nearestRollout(its, r.ObservedAt)
			for _, d := range templateDiffs(r.ObservedAt, ResourceRef{}, *prev, cur) {
				if near != nil && d.What != "replicas" {
					near.Changes = append(near.Changes, rolloutChange{What: d.What, Container: d.Container, From: d.From, To: d.To})
				}
			}
			prev = &cur
		}
		for _, it := range its {
			if it.Changes == nil && prev != nil && since.Before(it.StartedAt.Add(-rolloutNear)) {
				it.Changes = []rolloutChange{}
			}
		}
	}
}

func nearestRollout(items []*rolloutItem, at time.Time) *rolloutItem {
	var best *rolloutItem
	for _, it := range items {
		if d := it.StartedAt.Sub(at).Abs(); d <= rolloutNear && (best == nil || d < best.StartedAt.Sub(at).Abs()) {
			best = it
		}
	}
	return best
}

// rollouts 는 구간 안에서 시작된 배포(Deployment 가 새 ReplicaSet 을 만든 때)를 최신순으로 돌려준다.
// rolloutOwner 는 새 ReplicaSet 을 만들어 배포하는 종류다. Argo Rollouts 의 Rollout 도 Deployment 처럼 버전마다 ReplicaSet 을 만든다
// (Rollout 은 점진 배포 중에 pending, 끝나면 healthy 다).
var rolloutOwner = map[string]bool{"Deployment": true, "Rollout": true}

func (s *Server) rollouts(r *http.Request) (any, error) {
	from, to, err := s.window(r, 6*time.Hour)
	if err != nil {
		return nil, err
	}
	obs, err := s.store.RolloutObservations(r.Context(), s.cl(r.Context()), parseNamespace(r), from, to, maxStoryObservations)
	if err != nil {
		return nil, err
	}
	items := []*rolloutItem{}
	byRS := map[string]*rolloutItem{}
	open := map[string][]*rolloutItem{} // Deployment·Rollout uid → 아직 끝나지 않은 배포
	seenPod := map[string]bool{}
	for _, o := range obs {
		switch {
		case o.Kind == "ReplicaSet" && o.Change == "Created" && !o.Snapshot:
			for _, ref := range o.OwnerRefs {
				if rolloutOwner[ref.Kind] && ref.Controller {
					it := &rolloutItem{Workload: ResourceRef{UID: ref.UID, Kind: ref.Kind, Namespace: o.Namespace, Name: ref.Name},
						ReplicaSet: refOf(o.ResourceRow), StartedAt: o.ObservedAt.UTC(), row: o.ResourceRow}
					it.row.FirstSeenAt = o.ObservedAt
					items, byRS[o.UID] = append(items, it), it
					open[ref.UID] = append(open[ref.UID], it)
				}
			}
		case o.Kind == "Pod" && o.Change == "Created" && !o.Snapshot && !seenPod[o.UID]:
			seenPod[o.UID] = true
			if it := byRS[controllerOf(o.OwnerRefs)]; it != nil {
				it.Pods++
			}
		case rolloutOwner[o.Kind] && !o.Deleted && normStatus(o.Status) == StatusHealthy && o.Reason != "RollingUpdate":
			at := o.ObservedAt.UTC()
			for _, it := range open[o.UID] {
				if at.After(it.StartedAt) {
					it.FinishedAt = &at
				}
			}
			kept := open[o.UID][:0]
			for _, it := range open[o.UID] {
				if it.FinishedAt == nil {
					kept = append(kept, it)
				}
			}
			open[o.UID] = kept
		}
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].StartedAt.After(items[j].StartedAt) })
	s.fillChanges(r.Context(), items, obs, from)
	// 어느 커밋의 배포였나: 최근 50건까지. 상태를 못 읽어도 목록은 그대로 준다.
	// 새 ReplicaSet 없이 바뀐 동기화(syncs)도 같은 상태에서 찾는다.
	syncs := []*syncItem{}
	describing := false
	if st, err := s.state(r.Context(), to); err == nil {
		var found []*rolloutItem
		var deploys []deploy
		for i, it := range items {
			if i >= 50 {
				break
			}
			o := originOf(st, it.row)
			if o == nil {
				_, anchor := anchorOf(st, it.row)
				o = s.fluxOrigin(r.Context(), st, it.row, anchor)
			}
			if o != nil {
				it.Origin = o
				found, deploys = append(found, it), append(deploys, o.deploy)
			}
		}
		// 정책(NetworkPolicy 등)은 Observations 가 빼므로 따로 읽어 동기화에만 더한다. 못 읽으면 정책 없이 계산한다.
		withPolicies := obs
		if pol, err := s.store.PolicyObservations(r.Context(), s.cl(r.Context()), parseNamespace(r), from, to, maxStoryObservations); err != nil {
			s.log.Warn("정책 관측 조회 실패", "err", err)
		} else if len(pol) > 0 {
			withPolicies = append(slices.Clip(obs), pol...)
		}
		// 일반 카탈로그로만 모으는 종류(ServiceMonitor·PrometheusRule 등)는 마지막 적용 시각으로. 못 읽으면 빼고 계산한다.
		catalog, err := s.store.CatalogChanges(r.Context(), s.cl(r.Context()), from.Add(-syncLead), to.Add(syncLag), maxStoryObservations)
		if err != nil {
			s.log.Warn("카탈로그 변경 조회 실패", "err", err)
		}
		if ns := parseNamespace(r); ns != nil {
			catalog = slices.DeleteFunc(catalog, func(c store.CatalogChange) bool { return c.Namespace != *ns })
		}
		syncs = syncsOf(st, withPolicies, catalog, from, to, items)
		if fs := fluxSyncs(st, withPolicies, from, to, items); len(fs) > 0 {
			syncs = append(syncs, fs...)
			sort.SliceStable(syncs, func(i, j int) bool { return syncs[i].DeployedAt.After(syncs[j].DeployedAt) })
			if len(syncs) > maxSyncs {
				syncs = syncs[:maxSyncs]
			}
		}
		for _, sy := range syncs {
			deploys = append(deploys, sy.deploy)
		}
		describing = !s.describeDeploysWithin(r.Context(), deploys, listDescribeWait)
		for i, it := range found {
			it.Origin.deploy = deploys[i]
		}
		for i, sy := range syncs {
			sy.deploy = deploys[len(found)+i]
		}
	}
	return map[string]any{"from": from, "to": to, "items": items, "syncs": syncs, "truncated": len(obs) == maxStoryObservations, "describing": describing}, nil
}

type edit struct {
	Manager   string    `json:"manager"`
	Operation string    `json:"operation"`
	Time      time.Time `json:"time"`
}

// editsOf 는 관측들에 실린 managedFields 요약에서 구간 안의 "내용을 바꾼 도구" 를 중복 없이 시간순으로 모은다.
func editsOf(rows []store.ResourceRow, from, to time.Time) []edit {
	seen := map[edit]bool{}
	out := []edit{}
	for _, r := range rows {
		if len(r.StatusJSON) == 0 {
			continue
		}
		var d struct {
			Managers []edit `json:"managers"`
		}
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			continue
		}
		for _, m := range d.Managers {
			m.Time = m.Time.UTC()
			if m.Manager == "" || m.Time.Before(from) || m.Time.After(to) || seen[m] {
				continue
			}
			seen[m] = true
			out = append(out, m)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Time.Before(out[j].Time) })
	return out
}

type deploy struct {
	Application ResourceRef `json:"application"` // Argo CD Application
	Revision    string      `json:"revision"`    // 배포된 커밋
	DeployedAt  time.Time   `json:"deployedAt"`
	RepoURL     string      `json:"repoURL,omitempty"`
	Path        string      `json:"path,omitempty"`
	Automated   *bool       `json:"automated"`          // 자동 동기화였나. 그 배포의 작업 기록이 남아 있을 때만 안다
	Username    string      `json:"username,omitempty"` // 수동이면 시작한 사용자
	// Commit 은 그 커밋의 제목·작성자와 그것을 넣은 PR 이다. 저장소 연결(GitHub App)이 그 저장소를 읽을 수 있을 때만 있다.
	Commit *github.Commit `json:"commit,omitempty"`
	// Change 는 그 시점에 앱 경로(path)를 마지막으로 바꾼 커밋이다. 배포 커밋과 다를 때만 있다
	// (Argo CD 는 저장소의 아무 커밋에나 동기화하므로 배포 커밋이 이 앱과 상관없을 수 있다).
	Change *github.Commit `json:"change,omitempty"`
}

// describeWait 는 커밋 설명을 기다리는 시간이다 (시험에서 줄인다).
var describeWait = 3 * time.Second

// listDescribeWait 는 배포 목록이 커밋 설명을 기다리는 시간이다. 목록은 다 못 받았으면 describing 을 켜고 먼저 돌려준다.
// 화면이 곧 다시 물으면 그 사이 뒤에서 끝난 조회가 Linker 에 남아 바로 붙는다.
var listDescribeWait = 700 * time.Millisecond

// CommitSource 는 배포 기록의 커밋을 설명해 준다 (저장소 연결). 읽을 수 없으면 nil 을 준다.
type CommitSource interface {
	Commit(ctx context.Context, repoURL, sha string) *github.Commit
	// Changed 는 sha 시점에 path 를 마지막으로 바꾼 커밋 번호다. 모르면 빈 문자열.
	Changed(ctx context.Context, repoURL, path, sha string) string
}

// describeDeploys 는 배포마다 커밋 설명을 붙인다. GitHub 가 느려도 화면을 붙잡지 않게 전체에 3초만 쓴다.
func (s *Server) describeDeploys(ctx context.Context, deploys []deploy) {
	s.describeDeploysWithin(ctx, deploys, describeWait)
}

// describeDeploysWithin 은 wait 만큼만 기다리고, 모든 배포의 답을 받았으면 true 다.
func (s *Server) describeDeploysWithin(ctx context.Context, deploys []deploy, wait time.Duration) bool {
	if s.Commits == nil || len(deploys) == 0 {
		return true
	}
	// 배포마다 따로 묻는다 (차례로 물으면 앞의 느린 조회가 뒤의 것을 밀어낸다). 한꺼번에 많이 묻지 않게 여섯씩.
	// 응답은 3초만 기다린다. 그 뒤에 끝나는 조회도 끊지 않고 마쳐 Linker 가 기억하게 둔다: 다음에 열면 바로 붙는다.
	type result struct {
		i              int
		commit, change *github.Commit
	}
	bg, cancel := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
	done := make(chan result, len(deploys))
	gate := make(chan struct{}, 6)
	var wg sync.WaitGroup
	for i := range deploys {
		wg.Add(1)
		go func(i int, d deploy) {
			defer wg.Done()
			gate <- struct{}{}
			defer func() { <-gate }()
			r := result{i: i, commit: s.Commits.Commit(bg, d.RepoURL, d.Revision)}
			if r.commit != nil && d.Path != "" {
				if ch := s.Commits.Changed(bg, d.RepoURL, d.Path, r.commit.SHA); ch != "" && ch != r.commit.SHA {
					r.change = s.Commits.Commit(bg, d.RepoURL, ch)
				}
			}
			done <- r
		}(i, deploys[i])
	}
	go func() {
		wg.Wait()
		cancel()
	}()
	deadline := time.NewTimer(wait)
	defer deadline.Stop()
	for range deploys {
		select {
		case r := <-done:
			deploys[r.i].Commit, deploys[r.i].Change = r.commit, r.change
		case <-deadline.C:
			return false
		case <-ctx.Done():
			return false
		}
	}
	return true
}

// deploysOf 는 워크로드를 관리하는 Argo CD Application 의 배포 이력 중 구간에 드는 것을 돌려준다.
// 이력은 Application 의 최신 상태에 들어 있으므로 구간 끝의 상태에서 읽는다.
func deploysOf(st *State, root store.ResourceRow, from, to time.Time) []deploy {
	out := []deploy{}
	for _, r := range st.Rows {
		if r.Kind != "Application" || len(r.StatusJSON) == 0 {
			continue
		}
		var d struct {
			Spec struct {
				Source struct {
					RepoURL string `json:"repoURL"`
					Path    string `json:"path"`
				} `json:"source"`
			} `json:"spec"`
			Status struct {
				Operation struct {
					Revision   string    `json:"revision"`
					FinishedAt time.Time `json:"finishedAt"`
					Automated  *bool     `json:"automated"`
					Username   string    `json:"username"`
				} `json:"operation"`
				History []struct {
					Revision   string    `json:"revision"`
					DeployedAt time.Time `json:"deployedAt"`
				} `json:"history"`
				Resources []struct {
					Kind, Namespace, Name string
				} `json:"resources"`
			} `json:"status"`
		}
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			continue
		}
		manages := false
		for _, res := range d.Status.Resources {
			if res.Kind == root.Kind && res.Name == root.Name && (res.Namespace == root.Namespace || res.Namespace == "") {
				manages = true
				break
			}
		}
		if !manages {
			continue
		}
		for _, h := range d.Status.History {
			// 동기화가 끝난 시각이 기록되므로 조금 앞선 것도 넣는다 (롤아웃은 동기화 도중에 시작한다)
			if h.DeployedAt.Before(from.Add(-2*time.Minute)) || h.DeployedAt.After(to) {
				continue
			}
			dp := deploy{Application: refOf(r), Revision: h.Revision, DeployedAt: h.DeployedAt.UTC(), RepoURL: d.Spec.Source.RepoURL, Path: d.Spec.Source.Path}
			op := d.Status.Operation
			if op.Revision == h.Revision && op.FinishedAt.Sub(h.DeployedAt).Abs() < 10*time.Second {
				dp.Automated, dp.Username = op.Automated, op.Username
			}
			out = append(out, dp)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].DeployedAt.Before(out[j].DeployedAt) })
	return out
}

func typeOrder(t string) int {
	switch t {
	case "edit":
		return 0
	case "event":
		return 1
	}
	return 2
}
