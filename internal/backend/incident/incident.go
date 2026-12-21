// Package incident 는 관측 기록에서 "장애"를 골라낸다.
//
// 상태가 나빴던 구간(stretch)을 리소스마다 찾고, 배포 중에 잠깐 생기는 정상 전환(새 Pod 가 뜨는 동안의 ContainersNotReady,
// 새 ReplicaSet 의 NoAvailableReplicas, Argo CD 의 Progressing 등)은 이유마다 정한 시간보다 짧으면 장애로 보지 않는다.
// 컨테이너 재시작은 배포로 생기지 않으므로(새 Pod 는 0 에서 시작한다) 언제나 장애의 증거로 본다.
// 남은 구간을 워크로드(소유 사슬의 맨 위)별로 묶어, 가까이 붙은 것은 장애 하나로 합친다.
package incident

import (
	"cmp"
	"slices"
	"strings"
	"time"
)

// Obs 는 리소스 하나의 관측 한 줄이다 (상태, 준비, 재시작 수 중 무엇이 바뀐 줄만 있으면 된다).
type Obs struct {
	UID, Kind, Namespace, Name string
	At                         time.Time
	Status                     string // healthy | degraded | error | pending | terminating | unknown
	Reason                     string
	Deleted                    bool
	Created                    bool // 이 관측에서 만들어졌다 (에이전트가 다시 뜨며 보낸 현재 상태는 아니다)
	// Pod 만: 모든 컨테이너가 준비됐나 (컨테이너 상태가 없으면 false), 재시작 수의 합, 직전 종료 이유들
	Ready       bool
	Restarts    int64
	LastReasons []string
}

// Ref 는 리소스를 가리킨다.
type Ref struct {
	UID       string `json:"uid"`
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

// Stretch 는 리소스 하나가 끊기지 않고 나빴던 구간이다. 재시작만 있었으면 시작과 끝이 같다.
type Stretch struct {
	Ref
	Start, End time.Time
	Open       bool     // 구간의 끝까지 나빴다 (아직 끝나지 않았다)
	Reasons    []string // 처음 나온 순서
	Restarts   int64
	OOMKills   int64
	New        bool // 새로 만들어진 Pod·ReplicaSet 이 아직 한 번도 준비되지 않은 구간 (뜨는 중)
}

// 이유별로, 이만큼 이어져야 장애로 본다. 없는 이유는 soft.
const (
	soft = 5 * time.Minute
	slow = 2 * time.Minute
)

var minDuration = map[string]time.Duration{
	"OOMKilled": 0, "CrashLoopBackOff": 0, "CreateContainerConfigError": 0, "InvalidImageName": 0, "Quarantined": 0,
	"ProgressDeadlineExceeded": 0, "PodFailed": 0, "Restarted": 0, "NodeNotReady": 0, "NodeStatusUnknown": slow,
	"ErrImagePull": slow, "ImagePullBackOff": slow, "FailedScheduling": slow,
}

// 장애가 아닌 상태: Git 과 다름(OutOfSync, 설정이 어긋났을 뿐 서비스는 돈다), PVC 를 지운 뒤 남은 볼륨(Released).
var notIncident = map[string]bool{"OutOfSync": true, "Released": true}

// Argo CD Application 의 상태는 자식에서 나온다. 자식(워크로드)이 아프면 그쪽이 장애로 잡히므로, 앱 자체는 더 오래 이어질 때만 본다.
const appMin = 10 * time.Minute

// 새 Pod 는 이미지를 받고 앱이 뜰 때까지 준비 전인 것이 정상이다. 쿠버네티스가 롤아웃을 실패로 보는 기본 기한(10분)까지 기다린다.
const startMin = 10 * time.Minute

// 만들어진 뒤 이 안에 나빠졌으면 뜨는 중으로 본다 (ReplicaSet 은 만든 직후의 관측에 아직 상태가 없다).
const startGap = time.Minute

// Hard 는 짧아도 장애로 보는 이유다.
func Hard(reason string) bool {
	d, ok := minDuration[reason]
	return ok && d == 0
}

func threshold(reason string) time.Duration {
	if d, ok := minDuration[reason]; ok {
		return d
	}
	return soft
}

// Significant 는 구간이 장애인가: 재시작이 있었거나, 어떤 이유든 그 이유의 기준 시간보다 오래 이어졌다.
func (s Stretch) Significant() bool {
	if s.Restarts > 0 {
		return true
	}
	d := s.End.Sub(s.Start)
	for _, r := range s.Reasons {
		t := threshold(r)
		if s.Kind == "Application" {
			t = max(t, appMin)
		} else if s.New && t == soft {
			t = startMin
		}
		if d >= t {
			return true
		}
	}
	return false
}

func problem(status string) bool {
	return status == "error" || status == "degraded" || status == "pending"
}

// bad 는 그 관측이 나쁜가. OOMKilled 는 직전 종료 이유라서 다시 떠서 준비된 Pod 에도 남아 있으므로, 준비되면 나쁘지 않다.
func bad(o Obs) bool {
	if o.Deleted || !problem(o.Status) || notIncident[o.Reason] {
		return false
	}
	return !(o.Reason == "OOMKilled" && o.Ready)
}

func (s *Stretch) add(reason string) {
	if reason != "" && !slices.Contains(s.Reasons, reason) {
		s.Reasons = append(s.Reasons, reason)
	}
}

// Stretches 는 리소스마다 나빴던 구간을 찾는다. obs 는 리소스(UID)마다 시각 순이어야 하고, 리소스의 첫 줄은
// 재시작 수의 기준으로만 쓴다면 구간 앞의 관측이어도 된다 (그 줄이 나쁘면 그때부터 나빴던 것으로 본다).
// end 는 구간의 끝(보통 지금)이다. 끝나지 않은 구간은 End=end, Open=true.
func Stretches(obs []Obs, end time.Time) []Stretch {
	var out []Stretch
	for i := 0; i < len(obs); {
		j := i
		for j < len(obs) && obs[j].UID == obs[i].UID {
			j++
		}
		out = append(out, stretchesOf(obs[i:j], end)...)
		i = j
	}
	return out
}

func stretchesOf(obs []Obs, end time.Time) []Stretch {
	var out []Stretch
	var cur *Stretch
	prev := int64(-1)
	var born time.Time // 만들어진 때. 한 번 준비된 뒤에는 비운다
	for _, o := range obs {
		ref := Ref{UID: o.UID, Kind: o.Kind, Namespace: o.Namespace, Name: o.Name}
		if o.Created && (o.Kind == "Pod" || o.Kind == "ReplicaSet") {
			born = o.At
		}
		if bad(o) {
			if cur == nil {
				cur = &Stretch{Ref: ref, Start: o.At, New: !born.IsZero() && o.At.Sub(born) <= startGap}
			}
			cur.add(o.Reason)
		}
		if n := o.Restarts - prev; prev >= 0 && n > 0 && !o.Deleted {
			oom := slices.Contains(o.LastReasons, "OOMKilled")
			target := cur
			if target == nil { // 다시 뜨는 사이를 보지 못했다: 재시작한 순간 하나
				out = append(out, Stretch{Ref: ref, Start: o.At, End: o.At})
				target = &out[len(out)-1]
			}
			target.Restarts += n
			if oom {
				target.OOMKills += n
				target.add("OOMKilled")
			} else {
				target.add("Restarted")
			}
		}
		if !o.Deleted {
			prev = o.Restarts
		}
		if cur != nil && !bad(o) {
			cur.End = o.At
			out = append(out, *cur)
			cur, born = nil, time.Time{}
		}
	}
	if cur != nil {
		cur.End, cur.Open = end, true
		if cur.End.Before(cur.Start) {
			cur.End = cur.Start
		}
		out = append(out, *cur)
	}
	return out
}

// Incident 는 워크로드 하나에서 가까이 붙어 일어난 장애 구간들이다.
type Incident struct {
	Root       Ref
	Start, End time.Time
	Open       bool
	Stretches  []Stretch
}

// Gap 보다 가까이 붙은 구간은 같은 장애로 본다.
const Gap = 10 * time.Minute

// Group 은 장애인 구간만 골라 root 별로 묶는다. root 를 모르는 리소스는 자기 자신이 root 다.
// 진행 중인 것을 먼저, 그다음 늦게 시작한 것부터.
func Group(stretches []Stretch, root func(uid string) (Ref, bool)) []Incident {
	type item struct {
		root Ref
		s    Stretch
	}
	var items []item
	for _, s := range stretches {
		if !s.Significant() {
			continue
		}
		r, ok := root(s.UID)
		if !ok {
			r = s.Ref
		}
		items = append(items, item{r, s})
	}
	slices.SortFunc(items, func(a, b item) int {
		return cmp.Or(strings.Compare(a.root.UID, b.root.UID), a.s.Start.Compare(b.s.Start), strings.Compare(a.s.UID, b.s.UID))
	})
	var out []Incident
	for _, it := range items {
		if n := len(out); n > 0 && out[n-1].Root.UID == it.root.UID && !it.s.Start.After(out[n-1].End.Add(Gap)) {
			last := &out[n-1]
			last.Stretches = append(last.Stretches, it.s)
			if it.s.End.After(last.End) {
				last.End = it.s.End
			}
			last.Open = last.Open || it.s.Open
			continue
		}
		out = append(out, Incident{Root: it.root, Start: it.s.Start, End: it.s.End, Open: it.s.Open, Stretches: []Stretch{it.s}})
	}
	slices.SortStableFunc(out, func(a, b Incident) int {
		if a.Open != b.Open {
			if a.Open {
				return -1
			}
			return 1
		}
		return b.Start.Compare(a.Start)
	})
	return out
}

// 장애의 대표 이유를 고르는 순서: 원인에 가까운 것을 먼저.
var priority = []string{
	"Quarantined", "OOMKilled", "CrashLoopBackOff", "CreateContainerConfigError", "InvalidImageName", "ImagePullBackOff", "ErrImagePull",
	"FailedScheduling", "NodeNotReady", "NodeStatusUnknown", "PodFailed", "ProgressDeadlineExceeded", "Restarted",
	"NoAvailableReplicas", "InsufficientReplicas",
}

func rank(reason string) int {
	if i := slices.Index(priority, reason); i >= 0 {
		return i
	}
	return len(priority)
}

// Reasons 는 장애의 이유마다 몇 개의 리소스에 나왔는지 센다. 대표 이유가 먼저.
func (in Incident) Reasons() []ReasonCount {
	byReason := map[string]map[string]bool{}
	for _, s := range in.Stretches {
		for _, r := range s.Reasons {
			if byReason[r] == nil {
				byReason[r] = map[string]bool{}
			}
			byReason[r][s.UID] = true
		}
	}
	out := make([]ReasonCount, 0, len(byReason))
	for r, uids := range byReason {
		out = append(out, ReasonCount{Reason: r, Resources: len(uids)})
	}
	slices.SortFunc(out, func(a, b ReasonCount) int {
		return cmp.Or(rank(a.Reason)-rank(b.Reason), b.Resources-a.Resources, strings.Compare(a.Reason, b.Reason))
	})
	return out
}

// ReasonCount 는 이유 하나와 그 이유가 나온 리소스 수다.
type ReasonCount struct {
	Reason    string `json:"reason"`
	Resources int    `json:"resources"`
}

// Totals 는 장애 안의 재시작과 OOM 횟수다.
func (in Incident) Totals() (restarts, oomKills int64) {
	for _, s := range in.Stretches {
		restarts += s.Restarts
		oomKills += s.OOMKills
	}
	return
}

// Severe 는 오류로 보일 장애인가: 짧아도 장애인 이유가 있거나 재시작이 있었다. 아니면 오래 이어진 저하(경고).
func (in Incident) Severe() bool {
	for _, s := range in.Stretches {
		if s.Restarts > 0 {
			return true
		}
		for _, r := range s.Reasons {
			if Hard(r) {
				return true
			}
		}
	}
	return false
}

// Find 는 uid 의 구간 가운데 t 를 담는 것을 찾는다 (시작과 끝 포함).
func Find(stretches []Stretch, uid string, t time.Time) (Stretch, bool) {
	for _, s := range stretches {
		if s.UID == uid && !t.Before(s.Start) && !t.After(s.End) {
			return s, true
		}
	}
	return Stretch{}, false
}
