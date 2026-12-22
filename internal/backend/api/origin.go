package api

import (
	"encoding/json"
	"sort"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 어디서 왔나: 리소스 하나가 만들어질 때 적용돼 있던 Argo CD 배포(커밋)를 찾는다.
//
// 따로 기록하는 것은 없다. 소유자를 따라 올라가 Argo CD Application 이 관리하는 리소스를 찾고,
// 그 Application 의 배포 이력에서 기준 시각에 적용돼 있던 것을 고른다.
// 기준 시각은 파드 틀이 정해진 때다: ReplicaSet 아래의 파드면 그 ReplicaSet 을 처음 본 때,
// 그 밖(StatefulSet·DaemonSet 의 파드, 관리되는 리소스 자신)은 그 리소스를 처음 본 때.
// 수집을 시작하기 전부터 있던 리소스는 "처음 본 때" 가 실제 생성보다 늦으므로 basis 로 알린다.

type origin struct {
	deploy
	// Via 는 Application 이 직접 관리하는 리소스다 (파드라면 그 위의 Deployment). 자기 자신이면 없다.
	Via *ResourceRef `json:"via,omitempty"`
	// AnchoredAt 은 배포를 고른 기준 시각이고 Anchor 는 그 시각이 누구의 것인가다 (ReplicaSet 또는 자기 자신).
	AnchoredAt time.Time   `json:"anchoredAt"`
	Anchor     ResourceRef `json:"anchor"`
}

// templateKind 는 워크로드가 파드 틀을 바꿀 때마다 새로 만드는 종류다.
var templateKind = map[string]string{"Deployment": "ReplicaSet", "Rollout": "ReplicaSet", "StatefulSet": "ControllerRevision", "DaemonSet": "ControllerRevision"}

type appStatus struct {
	Spec struct {
		Source struct {
			RepoURL string `json:"repoURL"`
			Path    string `json:"path"`
		} `json:"source"`
	} `json:"spec"`
	Status struct {
		History []struct {
			Revision   string    `json:"revision"`
			DeployedAt time.Time `json:"deployedAt"`
		} `json:"history"`
		Resources []struct {
			Kind, Namespace, Name string
		} `json:"resources"`
	} `json:"status"`
}

// originOf 는 row 가 만들어질 때 적용돼 있던 배포다. 관리하는 Application 이 없거나 이력이 거기까지 닿지 않으면 nil.
func originOf(st *State, row store.ResourceRow) *origin {
	chain, anchor := anchorOf(st, row)
	if anchor.FirstSeenAt.IsZero() {
		return nil
	}
	return argoOrigin(st, chain, anchor)
}

// anchorOf 는 row 의 소유자 사슬(자신 포함)과 배포를 고를 기준 리소스다.
func anchorOf(st *State, row store.ResourceRow) ([]store.ResourceRow, store.ResourceRow) {
	// 소유자를 따라 올라간다: 파드 → ReplicaSet → Deployment. 고리가 있어도 다섯 단계에서 멈춘다.
	chain := []store.ResourceRow{row}
	for cur, hops := row, 0; hops < 5; hops++ {
		var next *store.ResourceRow
		for _, o := range cur.OwnerRefs {
			if up, ok := st.Get(o.UID); ok && (o.Controller || next == nil) {
				next = &up
			}
		}
		if next == nil {
			break
		}
		chain = append(chain, *next)
		cur = *next
	}
	anchor := row
	for _, c := range chain {
		if c.Kind == "ReplicaSet" {
			anchor = c
			break
		}
	}
	// 워크로드 자신이면 "지금 버전" 이 나온 배포를 고른다: 가장 최근에 만든 파드 틀
	// (Deployment 는 ReplicaSet, StatefulSet·DaemonSet 은 ControllerRevision). 워크로드를 처음 본 때는 대개 이력보다 오래됐다.
	if tmpl := templateKind[row.Kind]; tmpl != "" {
		for _, r := range st.Rows {
			if r.Kind != tmpl || r.Deleted || r.FirstSeenAt.IsZero() || controllerOf(r.OwnerRefs) != row.UID {
				continue
			}
			if anchor.UID == row.UID || r.FirstSeenAt.After(anchor.FirstSeenAt) {
				anchor = r
			}
		}
	}
	return chain, anchor
}

// argoOrigin 은 사슬(chain[0] 이 그 리소스 자신) 가운데 하나를 관리하는 Argo CD Application 의 이력에서 anchor 무렵의 배포를 고른다.
func argoOrigin(st *State, chain []store.ResourceRow, anchor store.ResourceRow) *origin {
	var best *origin
	for _, r := range st.Rows {
		if r.Kind != "Application" || len(r.StatusJSON) == 0 {
			continue
		}
		var d appStatus
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			continue
		}
		var via *store.ResourceRow
		for i := range chain {
			for _, res := range d.Status.Resources {
				if res.Kind == chain[i].Kind && res.Name == chain[i].Name && (res.Namespace == chain[i].Namespace || res.Namespace == "") {
					via = &chain[i]
					break
				}
			}
			if via != nil {
				break
			}
		}
		if via == nil {
			continue
		}
		hist := d.Status.History
		sort.Slice(hist, func(i, j int) bool { return hist[i].DeployedAt.Before(hist[j].DeployedAt) })
		// 동기화가 끝난 시각이 기록되고 리소스는 동기화 도중에 생기므로, 조금 뒤에 끝난 배포까지 본다 (deploysOf 와 같은 여유).
		limit := anchor.FirstSeenAt.Add(2 * time.Minute)
		for i := len(hist) - 1; i >= 0; i-- {
			if hist[i].DeployedAt.After(limit) || hist[i].Revision == "" {
				continue
			}
			o := &origin{deploy: deploy{Application: refOf(r), Revision: hist[i].Revision, DeployedAt: hist[i].DeployedAt.UTC(), RepoURL: d.Spec.Source.RepoURL, Path: d.Spec.Source.Path},
				AnchoredAt: anchor.FirstSeenAt.UTC(), Anchor: refOf(anchor)}
			if via.UID != chain[0].UID {
				ref := refOf(*via)
				o.Via = &ref
			}
			if best == nil || o.DeployedAt.After(best.DeployedAt) {
				best = o
			}
			break
		}
	}
	return best
}
