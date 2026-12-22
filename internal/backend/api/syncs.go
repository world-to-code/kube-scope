package api

import (
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 새 ReplicaSet 을 만들지 않은 배포: Argo CD 동기화 한 번으로 바뀐 리소스를 묶는다.
//
// 배포 기록(rollouts)은 Deployment 가 새 ReplicaSet 을 만든 때만 센다. CronJob·ConfigMap·Service·NetworkPolicy 를 새로 만들거나
// 파드 틀을 건드리지 않고 Deployment 의 다른 곳을 바꾼 배포는 그래서 빠졌다. Application 의 배포 이력(동기화가 끝난 시각과 커밋)과
// 그 무렵 그 Application 이 관리하는 리소스의 관측을 맞춰 "이 동기화로 무엇이 바뀌었나" 를 만든다.

type syncItem struct {
	deploy
	Changed []syncChange `json:"changed"`
}

type syncChange struct {
	ResourceRef
	Change string `json:"change"` // Created | Updated
}

const (
	// 동기화가 끝난 시각(deployedAt)이 기록되고 리소스는 그 전에 적용된다. 이만큼 앞선 변경까지 그 동기화로 본다.
	syncLead = 3 * time.Minute
	syncLag  = 30 * time.Second
	maxSyncs = 100
)

// syncsOf 는 구간 안에 끝난 동기화 가운데 새 ReplicaSet 배포(rollouts)로 이미 보이는 것 말고도 바뀐 것이 있는 동기화다. 최신순.
// obs 는 rollouts 와 같은 관측(네임스페이스로 걸러져 있다)이라, 고른 네임스페이스에서 바뀐 것이 없는 동기화는 나오지 않는다.
// catalog 는 자세히 수집하지 않는 종류(ServiceMonitor 등)의 생김·마지막 적용이다. 마지막으로 쓴 것만 있어 그 뒤에 또 쓰였으면 앞의 동기화에는 안 보인다.
func syncsOf(st *State, obs []store.ObservationRow, catalog []store.CatalogChange, from, to time.Time, rollouts []*rolloutItem) []*syncItem {
	shown := map[string]bool{} // 배포 기록에 이미 있는 것: 새 ReplicaSet 을 만든 Deployment 와 그 ReplicaSet
	for _, it := range rollouts {
		shown[it.Workload.UID], shown[it.ReplicaSet.UID] = true, true
	}
	out := []*syncItem{}
	for _, r := range st.Rows {
		if r.Kind != "Application" || r.Deleted || len(r.StatusJSON) == 0 {
			continue
		}
		var d appStatus
		if json.Unmarshal(r.StatusJSON, &d) != nil || len(d.Status.History) == 0 {
			continue
		}
		managed := map[[3]string]bool{}
		for _, res := range d.Status.Resources {
			managed[[3]string{res.Kind, res.Namespace, res.Name}] = true
		}
		for _, h := range d.Status.History {
			if h.Revision == "" || h.DeployedAt.Before(from) || h.DeployedAt.After(to) {
				continue
			}
			lo, hi := h.DeployedAt.Add(-syncLead), h.DeployedAt.Add(syncLag)
			seen := map[string]bool{}
			changed := []syncChange{}
			for _, o := range obs {
				if o.Snapshot || seen[o.UID] || shown[o.UID] || o.ObservedAt.Before(lo) || o.ObservedAt.After(hi) {
					continue
				}
				if !managed[[3]string{o.Kind, o.Namespace, o.Name}] && !managed[[3]string{o.Kind, "", o.Name}] {
					continue
				}
				// 새로 생긴 것은 그대로, 바뀐 것은 Argo CD 가 그 무렵 적용한 것만 (상태만 바뀐 관측은 빼려고).
				switch {
				case o.Change == "Created":
				case o.Change == "Updated" && appliedBy(o.ResourceRow, "argocd", lo, hi):
				default:
					continue
				}
				seen[o.UID] = true
				changed = append(changed, syncChange{ResourceRef: refOf(o.ResourceRow), Change: o.Change})
			}
			for _, c := range catalog {
				if c.Kind == "" || seen[c.UID] || shown[c.UID] || (!managed[[3]string{c.Kind, c.Namespace, c.Name}] && !managed[[3]string{c.Kind, "", c.Name}]) {
					continue
				}
				in := func(t *time.Time) bool { return t != nil && !t.Before(lo.Add(-time.Second)) && !t.After(hi) }
				change := ""
				switch {
				case in(c.CreatedAt):
					change = "Created"
				case in(c.ChangedAt) && strings.HasPrefix(c.ChangedBy, "argocd"):
					change = "Updated"
				default:
					continue
				}
				seen[c.UID] = true
				changed = append(changed, syncChange{ResourceRef: ResourceRef{UID: c.UID, Kind: c.Kind, Namespace: c.Namespace, Name: c.Name}, Change: change})
			}
			if len(changed) == 0 {
				continue
			}
			sort.SliceStable(changed, func(i, j int) bool {
				if changed[i].Kind != changed[j].Kind {
					return changed[i].Kind < changed[j].Kind
				}
				return changed[i].Name < changed[j].Name
			})
			out = append(out, &syncItem{deploy: deploy{Application: refOf(r), Revision: h.Revision, DeployedAt: h.DeployedAt.UTC(),
				RepoURL: d.Spec.Source.RepoURL, Path: d.Spec.Source.Path}, Changed: changed})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].DeployedAt.After(out[j].DeployedAt) })
	if len(out) > maxSyncs {
		out = out[:maxSyncs]
	}
	return out
}

// appliedBy 는 관측에 실린 managedFields 요약에 이름이 manager 로 시작하는 도구(argocd, kustomize-controller 등)가
// [lo, hi] 사이에 쓴 기록이 있나다.
func appliedBy(r store.ResourceRow, manager string, lo, hi time.Time) bool {
	var d struct {
		Managers []edit `json:"managers"`
	}
	if json.Unmarshal(r.StatusJSON, &d) != nil {
		return false
	}
	for _, m := range d.Managers {
		// managedFields 의 시각은 초 단위다
		if strings.HasPrefix(m.Manager, manager) && !m.Time.Before(lo.Add(-time.Second)) && !m.Time.After(hi) {
			return true
		}
	}
	return false
}
