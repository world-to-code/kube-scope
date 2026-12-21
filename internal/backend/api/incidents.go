package api

import (
	"cmp"
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/incident"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 장애 목록. 판정 규칙은 incident 패키지에 있다.

const (
	incidentMaxSpan    = 7 * 24 * time.Hour
	incidentLookahead  = time.Hour // 구간 끝에 열려 있던 문제가 얼마나 더 이어졌는지 보려고 더 읽는 시간
	incidentMaxItems   = 200
	incidentMaxMembers = 50
	incidentWarnings   = 5
)

type incidentMember struct {
	Resource ResourceRef `json:"resource"`
	Start    time.Time   `json:"start"`
	End      *time.Time  `json:"end"`
	Reasons  []string    `json:"reasons"`
	Restarts int64       `json:"restarts"`
	OOMKills int64       `json:"oomKills"`
}

type incidentWarning struct {
	Resource ResourceRef `json:"resource"`
	Reason   string      `json:"reason"`
	Probe    string      `json:"probe,omitempty"` // Unhealthy 의 검사 종류: liveness, readiness, startup
	Message  string      `json:"message"`
	Count    int64       `json:"count"`
	Last     time.Time   `json:"last"`
}

type incidentItem struct {
	ID          string                 `json:"id"`
	Root        ResourceRef            `json:"root"`
	Start       time.Time              `json:"start"`
	End         *time.Time             `json:"end"` // 아직 이어지면 null
	Severe      bool                   `json:"severe"`
	Reasons     []incident.ReasonCount `json:"reasons"`
	Restarts    int64                  `json:"restarts"`
	OOMKills    int64                  `json:"oomKills"`
	Members     []incidentMember       `json:"members"`
	MemberCount int                    `json:"memberCount"`
	Warnings    []incidentWarning      `json:"warnings"`
}

// stretches 는 [from, to] 와 겹치는 나빴던 구간을 찾는다. to 뒤를 조금 더 읽어, 구간 끝에 열려 있던 것이 얼마나 이어졌는지 안다.
func (s *Server) stretches(ctx context.Context, f store.ProblemFilter) ([]incident.Stretch, time.Time, error) {
	now := s.now().UTC()
	to := f.To
	if f.To = f.To.Add(incidentLookahead); f.To.After(now) {
		f.To = now
	}
	obs, err := s.store.ProblemObservations(ctx, s.cl(ctx), f)
	if err != nil {
		return nil, now, err
	}
	all := incident.Stretches(obs, f.To)
	if err := s.trueStarts(ctx, all, f.From); err != nil {
		return nil, now, err
	}
	out := all[:0]
	for _, st := range all {
		if !st.Start.After(to) && !st.End.Before(f.From) {
			out = append(out, st)
		}
	}
	return out, now, nil
}

// incidentLookback 는 구간 시작에 이미 나빴던 리소스가 언제부터 나빴는지 거슬러 찾는 한도다.
const incidentLookback = 7 * 24 * time.Hour

// trueStarts 는 보는 구간이 시작할 때 이미 나빴던 리소스의 실제 시작을 찾아 고친다.
// 그러지 않으면 시작이 "보는 구간의 시작" 으로 잘려, 재연과 근거가 원인(시작 순간)을 비껴간다
// (예: 하루 전에 격리된 파드를 '최근 24시간' 으로 보면, 격리된 뒤 아무 일 없는 구간만 재연된다).
func (s *Server) trueStarts(ctx context.Context, all []incident.Stretch, from time.Time) error {
	var cut []string
	for _, st := range all {
		if !st.Start.After(from) {
			cut = append(cut, st.UID)
		}
	}
	if len(cut) == 0 {
		return nil
	}
	slices.Sort(cut)
	obs, err := s.store.ProblemObservations(ctx, s.cl(ctx), store.ProblemFilter{UIDs: slices.Compact(cut), From: from.Add(-incidentLookback), To: from})
	if err != nil {
		return err
	}
	// 거슬러 읽은 구간의 끝(from)까지 이어진 구간이 곧 잘린 구간의 앞부분이다.
	earlier := map[string]incident.Stretch{}
	for _, st := range incident.Stretches(obs, from) {
		if st.Open {
			earlier[st.UID] = st
		}
	}
	for i := range all {
		e, ok := earlier[all[i].UID]
		if !ok || all[i].Start.After(from) || !e.Start.Before(all[i].Start) {
			continue
		}
		all[i].Start, all[i].New = e.Start, e.New
		reasons := slices.Clone(e.Reasons)
		for _, r := range all[i].Reasons {
			if !slices.Contains(reasons, r) {
				reasons = append(reasons, r)
			}
		}
		all[i].Reasons = reasons
	}
	return nil
}

func incRef(r incident.Ref) ResourceRef {
	return ResourceRef{UID: r.UID, Kind: r.Kind, Namespace: r.Namespace, Name: r.Name}
}

// incidents 는 ?from&to(기본 지난 24시간, 최대 7일)&namespace 의 장애를 돌려준다. 진행 중인 것이 먼저.
func (s *Server) incidents(r *http.Request) (any, error) {
	now := s.now().UTC()
	from, err := parseTime(r, "from")
	if err != nil {
		return nil, err
	}
	to, err := parseTime(r, "to")
	if err != nil {
		return nil, err
	}
	if to.IsZero() || to.After(now) {
		to = now
	}
	if from.IsZero() {
		from = to.Add(-24 * time.Hour)
	}
	if !from.Before(to) {
		return nil, badRequest("from 은 to 보다 앞서야 한다")
	}
	if to.Sub(from) > incidentMaxSpan {
		return nil, badRequest("범위는 7일까지다")
	}
	ctx := r.Context()
	ss, _, err := s.stretches(ctx, store.ProblemFilter{Namespace: parseNamespace(r), From: from, To: to})
	if err != nil {
		return nil, err
	}
	uids := make([]string, 0, len(ss))
	for _, st := range ss {
		if st.Significant() {
			uids = append(uids, st.UID)
		}
	}
	slices.Sort(uids)
	uids = slices.Compact(uids)
	roots, err := s.rootsOf(ctx, uids)
	if err != nil {
		return nil, err
	}
	groups := incident.Group(ss, func(uid string) (incident.Ref, bool) {
		r, ok := roots[uid]
		return incident.Ref{UID: r.UID, Kind: r.Kind, Namespace: r.Namespace, Name: r.Name}, ok
	})
	if st, err := s.state(ctx, to); err == nil {
		groups = foldApps(groups, appManaged(st))
	} else {
		return nil, err
	}
	more := len(groups) > incidentMaxItems
	if more {
		groups = groups[:incidentMaxItems]
	}
	// 경고 이벤트: 장애에 든 리소스와 그 워크로드의 것을 한 번에 읽어 장애마다 나눈다.
	var warnUIDs []string
	for _, g := range groups {
		warnUIDs = append(warnUIDs, g.Root.UID)
		for _, st := range g.Stretches {
			warnUIDs = append(warnUIDs, st.UID)
		}
	}
	slices.Sort(warnUIDs)
	warns, err := s.store.Warnings(ctx, s.cl(ctx), slices.Compact(warnUIDs), from.Add(-incident.Gap), now)
	if err != nil {
		return nil, err
	}
	byUID := map[string][]store.WarningSum{}
	for _, w := range warns {
		byUID[w.UID] = append(byUID[w.UID], w)
	}
	items := make([]incidentItem, 0, len(groups))
	for _, g := range groups {
		items = append(items, s.incidentItem(g, now, byUID))
	}
	return map[string]any{"from": from, "to": to, "items": items, "more": more}, nil
}

func (s *Server) incidentItem(g incident.Incident, now time.Time, warns map[string][]store.WarningSum) incidentItem {
	restarts, ooms := g.Totals()
	it := incidentItem{
		ID: g.Root.UID + "@" + g.Start.Format(time.RFC3339), Root: incRef(g.Root), Start: g.Start, Severe: g.Severe(),
		Reasons: g.Reasons(), Restarts: restarts, OOMKills: ooms,
	}
	if !g.Open {
		end := g.End
		it.End = &end
	}
	// 리소스마다 하나로 합친다: 가장 이른 시작, 가장 늦은 끝 (하나라도 열려 있으면 끝 없음).
	byUID := map[string]*incidentMember{}
	open := map[string]bool{}
	var order []string
	for _, st := range g.Stretches {
		m := byUID[st.UID]
		if m == nil {
			end := st.End
			m = &incidentMember{Resource: incRef(st.Ref), Start: st.Start, End: &end}
			byUID[st.UID] = m
			order = append(order, st.UID)
		}
		open[st.UID] = open[st.UID] || st.Open
		if st.End.After(*m.End) {
			end := st.End
			m.End = &end
		}
		for _, r := range st.Reasons {
			if !slices.Contains(m.Reasons, r) {
				m.Reasons = append(m.Reasons, r)
			}
		}
		m.Restarts += st.Restarts
		m.OOMKills += st.OOMKills
	}
	for uid, o := range open {
		if o {
			byUID[uid].End = nil
		}
	}
	members := make([]incidentMember, 0, len(order))
	for _, uid := range order {
		members = append(members, *byUID[uid])
	}
	slices.SortStableFunc(members, func(a, b incidentMember) int {
		return cmp.Or(memberRank(b)-memberRank(a), a.Start.Compare(b.Start))
	})
	it.MemberCount = len(members)
	if len(members) > incidentMaxMembers {
		members = members[:incidentMaxMembers]
	}
	it.Members = members
	// 경고: 장애 2분 전부터 끝까지 마지막으로 난 것. 많이 난 것부터.
	end := now
	if it.End != nil {
		end = it.End.Add(time.Minute)
	}
	refs := map[string]ResourceRef{g.Root.UID: incRef(g.Root)}
	for _, st := range g.Stretches {
		refs[st.UID] = incRef(st.Ref)
	}
	for uid, ref := range refs {
		for _, w := range warns[uid] {
			if w.Last.Before(g.Start.Add(-2*time.Minute)) || w.Last.After(end) {
				continue
			}
			it.Warnings = append(it.Warnings, incidentWarning{Resource: ref, Reason: w.Reason, Probe: w.Probe, Message: w.Message, Count: w.Count, Last: w.Last})
		}
	}
	slices.SortFunc(it.Warnings, func(a, b incidentWarning) int {
		return cmp.Or(int(b.Count-a.Count), strings.Compare(a.Reason, b.Reason), strings.Compare(a.Resource.Name, b.Resource.Name))
	})
	if len(it.Warnings) > incidentWarnings {
		it.Warnings = it.Warnings[:incidentWarnings]
	}
	return it
}

// memberRank 는 장애 안에서 먼저 보여 줄 리소스: 재시작이 있었거나 짧아도 장애인 이유가 있는 것.
func memberRank(m incidentMember) int {
	n := 0
	if m.Restarts > 0 {
		n += 2
	}
	if slices.ContainsFunc(m.Reasons, incident.Hard) {
		n++
	}
	return n
}

// 상태 전환이 장애가 아닐 때의 갈래.
const (
	phaseRollout = "rollout" // 배포로 새 Pod 가 뜨고 예전 Pod 가 빠지는 과정
	phaseBrief   = "brief"   // 배포와 상관없이 잠깐 흔들렸다 회복함
)

const (
	rolloutBefore = 5 * time.Minute // 새 Pod 가 만들어지고 이 안에 시작한 전환은 그 배포의 과정으로 본다
	rolloutAfter  = time.Minute
	maxCreations  = 5000
)

// changePhases 는 변화 가운데 장애가 아닌 전환(배포 과정이거나 잠깐 흔들린 것)을 찾는다. 답에 없으면 진짜 나빠지거나 회복한 것이다.
// 아직 끝나지 않은 것은 배포 과정일 때만 넣는다: 배포가 아니면 곧 회복할지 알 수 없다.
func (s *Server) changePhases(ctx context.Context, rows []store.ChangeRow, roots map[string]ResourceRef) (map[int64]string, error) {
	var uids []string
	var first, last time.Time
	for _, c := range rows {
		prev := ""
		if c.PrevStatus != nil {
			prev = *c.PrevStatus
		}
		if normStatus(prev) == normStatus(c.Status) || !(problemStatus(c.Status) || problemStatus(prev)) {
			continue
		}
		uids = append(uids, c.UID)
		if first.IsZero() || c.ObservedAt.Before(first) {
			first = c.ObservedAt
		}
		if c.ObservedAt.After(last) {
			last = c.ObservedAt
		}
	}
	out := map[int64]string{}
	if len(uids) == 0 {
		return out, nil
	}
	slices.Sort(uids)
	ss, _, err := s.stretches(ctx, store.ProblemFilter{UIDs: slices.Compact(uids), From: first.Add(-time.Second), To: last})
	if err != nil {
		return nil, err
	}
	ss = slices.DeleteFunc(ss, incident.Stretch.Significant)
	rolling, err := s.rollingOut(ctx, ss, roots)
	if err != nil {
		return nil, err
	}
	for _, c := range rows {
		st, ok := incident.Find(ss, c.UID, c.ObservedAt.UTC())
		switch {
		case !ok:
		case rolling(st):
			out[c.Seq] = phaseRollout
		case !st.Open:
			out[c.Seq] = phaseBrief
		}
	}
	return out, nil
}

// rollingOut 은 구간이 배포 과정인지 답하는 함수를 준다: 스스로 뜨는 중이거나, 같은 워크로드에서 그 무렵 새 Pod·ReplicaSet 이 만들어졌다.
func (s *Server) rollingOut(ctx context.Context, ss []incident.Stretch, roots map[string]ResourceRef) (func(incident.Stretch) bool, error) {
	own := func(st incident.Stretch) bool { return st.New || slices.Contains(st.Reasons, "Progressing") }
	var from, to time.Time
	for _, st := range ss {
		if own(st) {
			continue
		}
		if from.IsZero() || st.Start.Before(from) {
			from = st.Start
		}
		if st.End.After(to) {
			to = st.End
		}
	}
	if from.IsZero() {
		return own, nil
	}
	made, err := s.store.Creations(ctx, s.cl(ctx), from.Add(-rolloutBefore), to.Add(rolloutAfter), maxCreations)
	if err != nil {
		return nil, err
	}
	uids := make([]string, len(made))
	for i, c := range made {
		uids[i] = c.UID
	}
	madeRoots, err := s.rootsOf(ctx, uids)
	if err != nil {
		return nil, err
	}
	rootUID := func(m map[string]ResourceRef, uid string) string {
		if r, ok := m[uid]; ok {
			return r.UID
		}
		return uid
	}
	at := map[string][]time.Time{}
	for _, c := range made {
		root := rootUID(madeRoots, c.UID)
		at[root] = append(at[root], c.At)
	}
	return func(st incident.Stretch) bool {
		return own(st) || slices.ContainsFunc(at[rootUID(roots, st.UID)], func(t time.Time) bool {
			return !t.Before(st.Start.Add(-rolloutBefore)) && !t.After(st.End.Add(rolloutAfter))
		})
	}, nil
}

func problemStatus(s string) bool { return slices.Contains(store.ProblemStatuses, normStatus(s)) }

// markBad 는 시간 막대의 칸마다 장애인 구간이 몇 개 걸쳐 있는지 센다 (배포 중의 잠깐 전환은 세지 않는다).
func markBad(buckets []bucketItem, width time.Duration, ss []incident.Stretch) {
	for i := range buckets {
		buckets[i].Bad = 0
	}
	if len(buckets) == 0 || width <= 0 {
		return
	}
	from := buckets[0].T
	for _, st := range ss {
		if !st.Significant() {
			continue
		}
		a := max(0, int(st.Start.Sub(from)/width))
		b := min(len(buckets)-1, int(st.End.Sub(from)/width))
		for i := a; i <= b; i++ {
			buckets[i].Bad++
		}
	}
}

// appManaged 는 Argo CD Application 마다 관리하는 리소스("종류/네임스페이스/이름")다.
func appManaged(st *State) map[string][]string {
	out := map[string][]string{}
	for _, r := range st.Rows {
		if r.Kind != "Application" || len(r.StatusJSON) == 0 {
			continue
		}
		var d struct {
			Status struct {
				Resources []struct{ Kind, Namespace, Name string } `json:"resources"`
			} `json:"status"`
		}
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			continue
		}
		for _, x := range d.Status.Resources {
			out[r.UID] = append(out[r.UID], x.Kind+"/"+x.Namespace+"/"+x.Name)
		}
	}
	return out
}

// foldApps 는 Argo CD Application 의 장애를, 같은 때 그 앱이 관리하는 워크로드의 장애에 넣는다 (앱의 상태는 자식에서 나온다).
// 맞는 워크로드 장애가 없으면 그대로 둔다.
func foldApps(groups []incident.Incident, managed map[string][]string) []incident.Incident {
	key := func(r incident.Ref) string { return r.Kind + "/" + r.Namespace + "/" + r.Name }
	drop := map[int]bool{}
	for i, app := range groups {
		if app.Root.Kind != "Application" || len(managed[app.Root.UID]) == 0 {
			continue
		}
		for j := range groups {
			w := &groups[j]
			if j == i || drop[j] || w.Root.Kind == "Application" || !slices.Contains(managed[app.Root.UID], key(w.Root)) {
				continue
			}
			if app.Start.After(w.End.Add(incident.Gap)) || w.Start.After(app.End.Add(incident.Gap)) {
				continue
			}
			w.Stretches = append(w.Stretches, app.Stretches...)
			if app.Start.Before(w.Start) {
				w.Start = app.Start
			}
			if app.End.After(w.End) {
				w.End = app.End
			}
			w.Open = w.Open || app.Open
			drop[i] = true
			break
		}
	}
	out := groups[:0]
	for i, g := range groups {
		if !drop[i] {
			out = append(out, g)
		}
	}
	return out
}
