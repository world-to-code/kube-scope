package api

import (
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 기록을 실제로 일어난 일로 옮길 때의 규칙.
//   - 처음 본 것은 만들어진 것이 아니다. 전체 목록(snapshot)으로 처음 본 것은 그 전부터 있었다.
//   - Killing 은 컨테이너를 다시 시작할 때도 나온다. 실제로 지워진 Pod 일 때만 종료의 시작으로 본다.
//   - Event 의 시각은 초 단위다. 같은 초 안에서는 에이전트가 받은 순서를 따르되, 원인이 결과보다 늦게 오지 않게 놓는다.

const (
	// 처음 수집할 때의 전체 목록으로 보는 간격과 길이
	recordGap = 2 * time.Second
	recordMax = 30 * time.Second

	goneUnwatched = "GoneWhileUnwatched"
)

// recordStart 는 워크로드의 기록이 구간 중간에 시작됐으면, 처음의 전체 목록이 끝난 때다.
func recordStart(base *State, obs []store.ObservationRow, uid string) (time.Time, bool) {
	if _, ok := base.Get(uid); ok {
		return time.Time{}, false
	}
	var start, end time.Time
	for _, o := range obs {
		if start.IsZero() {
			if o.UID != uid {
				continue
			}
			if !o.Snapshot {
				return time.Time{}, false // 구간 안에서 만들어졌다
			}
			start, end = o.ObservedAt, o.ObservedAt
			continue
		}
		if !o.Snapshot || o.ObservedAt.Sub(end) > recordGap || o.ObservedAt.Sub(start) > recordMax {
			break
		}
		end = o.ObservedAt
	}
	return end, !start.IsZero()
}

func createdAtOf(r store.ResourceRow) *time.Time {
	var d struct {
		CreatedAt *time.Time `json:"createdAt"`
	}
	if len(r.StatusJSON) == 0 || json.Unmarshal(r.StatusJSON, &d) != nil {
		return nil
	}
	return d.CreatedAt
}

// arrival 은 구간 안에서 처음 본 것이 언제부터 있었는지 정한다.
// created: 구간 안에서 만들어진 시각. seen: 그 전부터 있었지만 기록은 이때부터 있다.
func arrival(o store.ObservationRow, from time.Time) (created, seen *time.Time) {
	at := o.ObservedAt.UTC()
	if !o.Snapshot {
		if o.Change == "Created" {
			return &at, nil
		}
		return nil, &at
	}
	// 지켜보지 않는 사이에 만들어졌다. 쿠버네티스가 적은 생성 시각이 있으면 그것을 쓴다.
	if c := createdAtOf(o.ResourceRow); c != nil && c.After(from) && !c.After(at) {
		u := c.UTC()
		return &u, nil
	}
	return nil, &at
}

// settleTermination 은 Pod 가 종료를 시작한 때를 정하고, 그 뒤의 기록을 종료 과정으로 맞춘다.
// 상태로 기록된 종료가 없으면(예전 기록) 지워지기 전의 마지막 Killing 으로 판단한다. 그 단계의 순번을 돌려준다 (없으면 -1).
func settleTermination(m *storyMember, steps []storyStep) int {
	phases := m.Phases[:0]
	for _, p := range m.Phases {
		if p.Name != "killing" {
			phases = append(phases, p)
		}
	}
	m.Phases = phases
	for _, p := range m.Points {
		if p.Status == StatusTerminating {
			m.Phases = append(m.Phases, storyPhase{Name: "killing", At: p.At})
			return -1
		}
	}
	if m.DeletedAt == nil {
		return -1
	}
	kill := -1
	for i, s := range steps {
		if s.Type == "event" && s.Object.UID == m.UID && s.Reason == "Killing" && strings.HasPrefix(s.Message, "Stopping container") &&
			!s.At.After(*m.DeletedAt) && (kill < 0 || s.At.After(steps[kill].At)) {
			kill = i
		}
	}
	if kill < 0 {
		return -1
	}
	at := steps[kill].At
	for _, p := range m.Points {
		// 같은 초에 정상이 된 것은 앞뒤를 알 수 없으므로 다시 살아난 것으로 보지 않는다.
		if p.Status == StatusHealthy && !p.At.Before(at.Add(time.Second)) {
			return -1 // 컨테이너만 다시 시작했다
		}
	}
	keep := []storyPoint{}
	for _, p := range m.Points {
		if p.At.Before(at) {
			keep = append(keep, p)
		}
	}
	m.Points = append(keep, storyPoint{At: at, Status: StatusTerminating, Reason: "Terminating"})
	m.Phases = append(m.Phases, storyPhase{Name: "killing", At: at})
	m.TerminationInferred = true
	term := StatusTerminating
	for i := range steps {
		s := &steps[i]
		if s.Type == "change" && s.Object.UID == m.UID && s.Change != "Created" && !s.At.Before(at) {
			s.Status, s.PrevStatus = term, &term
		}
	}
	return kill
}

// lifeRank 는 Pod 하나에 일이 일어나는 순서다. 컨테이너가 여럿이면 받기 → 만들기 → 시작을 컨테이너마다 되풀이한다.
var lifeRank = map[string]int{"Pulling": 1, "Pulled": 2, "Created": 3, "Started": 4}

// placeSteps 는 단계를 일어난 순서로 놓고 재생에 쓸 시각(PlayAt)을 정한다.
// 상태 변화의 시각은 그대로 두고, 초 단위로만 아는 것을 그 초 안에서만 옮긴다. owner: Pod uid → 소유자 uid
func placeSteps(steps []storyStep, owner map[string]string, from, to time.Time) {
	sort.SliceStable(steps, func(i, j int) bool {
		a, b := steps[i], steps[j]
		if x, y := a.when(), b.when(); !x.Equal(y) {
			return x.Before(y)
		}
		if ra, rb := typeOrder(a.Type), typeOrder(b.Type); ra != rb {
			return ra < rb
		}
		return a.Type == "event" && sourceOrder(a.Source) < sourceOrder(b.Source)
	})
	for lo := 0; lo < len(steps); {
		sec := steps[lo].At.Truncate(time.Second)
		hi := lo + 1
		for hi < len(steps) && steps[hi].At.Truncate(time.Second).Equal(sec) {
			hi++
		}
		placeSecond(steps[lo:hi], owner, sec, from, to)
		lo = hi
	}
}

func (s storyStep) when() time.Time {
	if !s.hint.IsZero() {
		return s.hint
	}
	return s.At
}

func floating(s storyStep) bool {
	return s.Type != "change" && s.Type != "config" && s.At.Nanosecond() == 0
}

func placeSecond(steps []storyStep, owner map[string]string, sec, from, to time.Time) {
	orderSecond(steps, owner)
	prev, limit := sec, sec.Add(time.Second)
	if prev.Before(from) {
		prev = from
	}
	if limit.After(to) {
		limit = to
	}
	for i := 0; i < len(steps); {
		if !floating(steps[i]) {
			steps[i].PlayAt = steps[i].At
			if steps[i].At.After(prev) {
				prev = steps[i].At
			}
			i++
			continue
		}
		j := i
		for j < len(steps) && floating(steps[j]) {
			j++
		}
		next := limit
		if j < len(steps) {
			next = steps[j].At
		}
		// 받은 시각이 순서와 맞으면 그대로 쓰고, 아니면 남은 사이에 고르게 놓는다.
		for k := i; k < j; k++ {
			at := steps[k].hint
			if !at.After(prev) || !at.Before(next) {
				at = prev.Add(max(next.Sub(prev), 0) / time.Duration(j-k+1))
			}
			steps[k].PlayAt, prev = at.UTC(), at
		}
		i = j
	}
}

// orderSecond 는 한 초 안의 단계를 앞뒤 관계에 맞게 다시 놓는다. 관계가 서로 어긋나면 원래 순서를 따른다.
func orderSecond(steps []storyStep, owner map[string]string) {
	n := len(steps)
	if n < 2 || n > 400 { // 한 초에 아주 많으면 관계를 따지지 않는다
		return
	}
	after := make([][]int, n)
	waits := make([]int, n)
	link := func(a, b int) {
		if a != b {
			after[a] = append(after[a], b)
			waits[b]++
		}
	}
	// 정확한 시각이 있는 것끼리는 순서를 바꾸지 않는다.
	last := -1
	for i, s := range steps {
		if floating(s) {
			continue
		}
		if last >= 0 {
			link(last, i)
		}
		last = i
	}
	// Pod 하나의 생애
	type ranked struct{ rank, i int }
	life := map[string][]ranked{}
	count := map[string]int{}
	for i, s := range steps {
		if s.Object.Kind != "Pod" {
			continue
		}
		rank := -1
		switch {
		case s.Type == "change" && s.Change == "Created":
			rank = 0
		case s.Type == "event" && s.Reason == "Scheduled":
			rank = 1
		case s.Type == "event" && lifeRank[s.Reason] > 0:
			key := s.Object.UID + "|" + s.Reason
			rank = 10 + 10*count[key] + lifeRank[s.Reason]
			count[key]++
		case s.Type == "change" && s.Change == "Updated" && s.Status == StatusHealthy:
			rank = 100000
		case s.Type == "event" && s.Reason == "Killing":
			rank = 100001
		case s.Type == "change" && s.Status == StatusTerminating && s.Change != "Deleted":
			rank = 100002
		case s.Type == "change" && s.Change == "Deleted":
			rank = 100003
		}
		if rank >= 0 {
			life[s.Object.UID] = append(life[s.Object.UID], ranked{rank, i})
		}
	}
	for _, l := range life {
		sort.SliceStable(l, func(i, j int) bool { return l[i].rank < l[j].rank })
		for k := 1; k < len(l); k++ {
			link(l[k-1].i, l[k].i)
		}
	}
	// 시킨 쪽이 먼저다.
	removed := map[string]bool{} // 컨트롤러가 지운 Pod 의 이름
	for _, s := range steps {
		if s.Reason == "SuccessfulDelete" {
			removed[lastWord(s.Message)] = true
		}
	}
	for a, s := range steps {
		if s.Type != "event" {
			continue
		}
		for b, t := range steps {
			switch s.Reason {
			case "ScalingReplicaSet":
				if t.Object.Kind == "ReplicaSet" && strings.Contains(s.Message, t.Object.Name) && (t.Change == "Created" || strings.HasPrefix(t.Reason, "Successful")) {
					link(a, b)
				}
			case "SuccessfulCreate":
				if t.Type == "change" && t.Change == "Created" && t.Object.Name == lastWord(s.Message) {
					link(a, b)
				}
			case "SuccessfulDelete":
				if t.Object.Name == lastWord(s.Message) && (t.Reason == "Killing" || t.Status == StatusTerminating) {
					link(a, b)
				}
			case "Killing":
				// 같은 컨트롤러의 Pod 가 사라져서 대신할 것을 만들었다. (줄이거나 바꾸는 중이면 앞뒤를 알 수 없다)
				if t.Reason == "SuccessfulCreate" && owner[s.Object.UID] == t.Object.UID && !removed[s.Object.Name] {
					link(a, b)
				}
			}
		}
	}

	done := make([]bool, n)
	order := make([]storyStep, 0, n)
	for len(order) < n {
		pick := -1
		for i := range steps {
			if done[i] {
				continue
			}
			if waits[i] <= 0 {
				pick = i
				break
			}
		}
		if pick < 0 { // 서로 어긋난다: 남은 것을 원래 순서로
			for i := range steps {
				if !done[i] {
					order = append(order, steps[i])
				}
			}
			break
		}
		done[pick] = true
		order = append(order, steps[pick])
		for _, b := range after[pick] {
			waits[b]--
		}
	}
	copy(steps, order)
}

func lastWord(s string) string {
	f := strings.Fields(s)
	if len(f) == 0 {
		return ""
	}
	return f[len(f)-1]
}
