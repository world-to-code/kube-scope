package api

import (
	"maps"
	"net/http"
	"slices"
	"sort"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// sharedProblem 은 문제가 있는 리소스와, 그것을 쓰면서 역시 문제가 있는 워크로드다.
// 기록된 관계만 잇는다. 어느 쪽이 원인인지는 판단하지 않는다.
type sharedProblem struct {
	Resource Resource         `json:"resource"`
	Since    *time.Time       `json:"since"`
	Affected []sharedWorkload `json:"affected"`
}

type sharedWorkload struct {
	Root   ResourceRef `json:"root"`
	Status string      `json:"status"` // 문제가 있는 Pod 중 가장 나쁜 상태
	Pods   int         `json:"pods"`   // 문제가 있는 Pod 수
	Since  *time.Time  `json:"since"`  // 그 Pod 중 가장 이른 시작 시각. 하나라도 모르면 null
	uids   []string
}

func isProblem(r store.ResourceRow) bool {
	return slices.Contains(store.ProblemStatuses, normStatus(r.Status))
}

// sharedBy 는 Pod 이 쓰는 Node·PVC·PV 중 문제가 있는 것이다. PV 가 문제면 거기에 묶인 PVC 는 따로 세지 않는다.
func (s *State) sharedBy(pod string) []string {
	var out []string
	bad := func(uid string) bool { r, ok := s.Get(uid); return ok && isProblem(r) }
	for _, e := range s.out[pod] {
		t, _ := s.Get(e.Target)
		switch {
		case e.Type == "runsOn" && bad(e.Target):
			out = append(out, e.Target)
		case e.Type == "uses" && t.Kind == "PersistentVolumeClaim":
			volumes := []string{}
			for _, b := range s.out[e.Target] {
				if b.Type == "binds" && bad(b.Target) {
					volumes = append(volumes, b.Target)
				}
			}
			if len(volumes) == 0 && bad(e.Target) {
				volumes = append(volumes, e.Target)
			}
			out = append(out, volumes...)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// problemUsers 는 문제가 있는 Pod 를 by 가 고른 리소스별, 워크로드별로 모은다.
func (s *State) problemUsers(namespace *string, by func(pod string) []string) map[string]map[string]*sharedWorkload {
	found := map[string]map[string]*sharedWorkload{}
	for _, r := range s.Rows {
		if r.Kind != "Pod" || !isProblem(r) || (namespace != nil && r.Namespace != *namespace) {
			continue
		}
		root := refOf(r)
		if o := s.topOwner(r.UID); o != nil {
			root = *o
		}
		for _, uid := range by(r.UID) {
			if found[uid] == nil {
				found[uid] = map[string]*sharedWorkload{}
			}
			w := found[uid][root.UID]
			if w == nil {
				w = &sharedWorkload{Root: root, Status: normStatus(r.Status)}
				found[uid][root.UID] = w
			}
			if st := normStatus(r.Status); severityRank[st] > severityRank[w.Status] {
				w.Status = st
			}
			w.Pods++
			w.uids = append(w.uids, r.UID)
		}
	}
	return found
}

func sortWorkloads(ws []sharedWorkload) {
	sort.Slice(ws, func(i, j int) bool {
		a, b := ws[i], ws[j]
		if ra, rb := severityRank[a.Status], severityRank[b.Status]; ra != rb {
			return ra > rb
		}
		if a.Root.Namespace != b.Root.Namespace || a.Root.Name != b.Root.Name {
			return refLess(a.Root, b.Root)
		}
		return a.Root.UID < b.Root.UID
	})
}

func (s *State) sharedProblems(namespace *string) []sharedProblem {
	out := []sharedProblem{}
	for uid, roots := range s.problemUsers(namespace, s.sharedBy) {
		r, _ := s.Get(uid)
		p := sharedProblem{Resource: s.Resource(r), Affected: make([]sharedWorkload, 0, len(roots))}
		for _, w := range roots {
			p.Affected = append(p.Affected, *w)
		}
		sortWorkloads(p.Affected)
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool {
		if len(out[i].Affected) != len(out[j].Affected) {
			return len(out[i].Affected) > len(out[j].Affected)
		}
		return out[i].Resource.UID < out[j].Resource.UID
	})
	return out
}

// problemContext 는 문제 목록에 덧붙일 것이다: 문제가 시작된 시각과, 문제가 있는 리소스를 함께 쓰는 워크로드.
func (s *Server) problemContext(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	namespace := parseNamespace(r)
	shared := st.sharedProblems(namespace)
	var uids []string
	for _, row := range st.Rows {
		if isProblem(row) && (namespace == nil || row.Namespace == *namespace) {
			uids = append(uids, row.UID)
		}
	}
	for _, p := range shared {
		uids = append(uids, p.Resource.UID)
	}
	slices.Sort(uids)
	since, err := s.store.ProblemSince(r.Context(), s.cl(r.Context()), slices.Compact(uids), st.At)
	if err != nil {
		return nil, err
	}
	for i := range shared {
		shared[i].Since = earliest(since, shared[i].Resource.UID)
		for j := range shared[i].Affected {
			shared[i].Affected[j].Since = earliest(since, shared[i].Affected[j].uids...)
		}
	}
	users := st.problemUsers(namespace, st.configMapsOf)
	var changes []store.ConfigChange
	if from, to, ok := configWindow(users, since); ok {
		if changes, err = s.store.ConfigChanges(r.Context(), s.cl(r.Context()), slices.Sorted(maps.Keys(users)), from, to); err != nil {
			return nil, err
		}
	}
	return struct {
		At      time.Time            `json:"at"`
		Since   map[string]time.Time `json:"since"`
		Shared  []sharedProblem      `json:"shared"`
		Changed []changedConfig      `json:"changed"`
	}{st.At, since, shared, st.changedBefore(users, changes)}, nil
}

// earliest 는 가장 이른 시각이다. 하나라도 모르면 nil: 모르는 것이 더 먼저일 수 있다.
func earliest(since map[string]time.Time, uids ...string) *time.Time {
	var out *time.Time
	for _, uid := range uids {
		t, ok := since[uid]
		if !ok {
			return nil
		}
		if out == nil || t.Before(*out) {
			out = &t
		}
	}
	return out
}
