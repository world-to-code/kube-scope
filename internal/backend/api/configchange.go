package api

import (
	"encoding/json"
	"sort"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// changeBefore 는 문제가 시작되기 전 이 시간 안의 변경만 잇는다.
const changeBefore = time.Hour

// changedConfig 는 값이 바뀐 ConfigMap 과, 그것을 쓰면서 그 뒤 1시간 안에 문제가 시작된 워크로드다.
// 연결과 시간 순서만 맞는다. 원인이라는 뜻은 아니다.
type changedConfig struct {
	Resource   ResourceRef      `json:"resource"`
	At         time.Time        `json:"at"`
	Keys       []string         `json:"keys"`
	KeysMore   bool             `json:"keysMore"`
	KeysHidden bool             `json:"keysHidden"`
	Affected   []sharedWorkload `json:"affected"`
}

// configMapsOf 는 Pod 가 쓰는 ConfigMap 이다.
func (s *State) configMapsOf(pod string) []string {
	var out []string
	for _, e := range s.out[pod] {
		if t, ok := s.Get(e.Target); ok && e.Type == "uses" && t.Kind == "ConfigMap" {
			out = append(out, e.Target)
		}
	}
	return out
}

// configWindow 는 users 에 시작 시각을 채우고, 변경을 찾을 구간을 돌려준다. 시작 시각을 아는 것이 없으면 false.
func configWindow(users map[string]map[string]*sharedWorkload, since map[string]time.Time) (from, to time.Time, ok bool) {
	for _, roots := range users {
		for _, w := range roots {
			w.Since = earliest(since, w.uids...)
			if w.Since == nil {
				continue
			}
			if !ok || w.Since.Before(from) {
				from = *w.Since
			}
			if !ok || w.Since.After(to) {
				to = *w.Since
			}
			ok = true
		}
	}
	return from.Add(-changeBefore), to, ok
}

// changedBefore 는 워크로드마다 문제가 시작되기 직전의 변경 하나를 잇는다. changes 는 최신순이다.
func (s *State) changedBefore(users map[string]map[string]*sharedWorkload, changes []store.ConfigChange) []changedConfig {
	out := []changedConfig{}
	linked := map[*sharedWorkload]bool{}
	for _, c := range changes {
		r, ok := s.Get(c.UID)
		if !ok {
			continue
		}
		item := changedConfig{Resource: refOf(r), At: c.At, Keys: c.Keys, KeysMore: c.More, KeysHidden: c.Hidden}
		if item.Keys == nil {
			item.Keys = []string{}
		}
		for _, w := range users[c.UID] {
			if linked[w] || w.Since == nil || c.At.After(*w.Since) || w.Since.Sub(c.At) > changeBefore {
				continue
			}
			linked[w] = true
			item.Affected = append(item.Affected, *w)
		}
		if len(item.Affected) > 0 {
			sortWorkloads(item.Affected)
			out = append(out, item)
		}
	}
	// 여러 워크로드에 걸친 변경부터. 같으면 최신순 그대로.
	sort.SliceStable(out, func(i, j int) bool { return len(out[i].Affected) > len(out[j].Affected) })
	return out
}

// configSteps 는 그림에 이어진 ConfigMap 의 값이 바뀐 것을 재연의 단계로 만든다.
// obs 는 이력 권한과 키별 권한으로 이미 거른 것이다.
func configSteps(obs []store.ObservationRow, related []*storyMember) []storyStep {
	linked := map[string]bool{}
	for _, m := range related {
		linked[m.UID] = m.Kind == "ConfigMap"
	}
	var out []storyStep
	for _, o := range obs {
		if !linked[o.UID] || o.Snapshot || o.Deleted || o.Change != "Updated" {
			continue
		}
		var d struct {
			Keys   *[]string `json:"changedKeys"`
			More   bool      `json:"changedKeysMore"`
			Hidden bool      `json:"keysHidden"`
		}
		if json.Unmarshal(o.StatusJSON, &d) != nil || d.Keys == nil {
			continue // 라벨만 바뀐 것 등
		}
		out = append(out, storyStep{At: o.ObservedAt.UTC(), Type: "config", Object: refOf(o.ResourceRow), Reason: "DataChanged",
			Keys: *d.Keys, KeysMore: d.More, KeysHidden: d.Hidden})
	}
	return out
}
