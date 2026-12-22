package api

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Flux 가 관리하는 워크로드의 배포. Flux 는 Argo CD 처럼 배포 이력을 남기지 않는다.
// 그래서 관리하는 Kustomization·HelmRelease 를 Flux 가 붙이는 라벨로 찾고,
// KubeScope 가 남긴 그 리소스의 기록에서 배포 무렵에 적용돼 있던 리비전을 읽는다.

// fluxOwners 는 Flux 가 적용한 리소스에 붙이는 라벨과 그 라벨이 가리키는 종류, 리비전 칸이다.
var fluxOwners = []struct{ kind, name, namespace, revision string }{
	{"Kustomization", "kustomize.toolkit.fluxcd.io/name", "kustomize.toolkit.fluxcd.io/namespace", "status.lastAppliedRevision"},
	{"HelmRelease", "helm.toolkit.fluxcd.io/name", "helm.toolkit.fluxcd.io/namespace", "status.lastAttemptedRevision"},
}

// fluxOwnerKind 는 Flux 가 적용을 맡는 종류다. 그 자신에게는 "어디서 왔나" 를 붙이지 않는다.
func fluxOwnerKind(kind string) bool { return kind == "Kustomization" || kind == "HelmRelease" }

type labelsDoc struct {
	Meta struct {
		Labels map[string]string `json:"labels"`
	} `json:"meta"`
}

// fluxManager 는 row 나 그 소유자(ReplicaSet → Deployment 등)를 적용한 Flux 리소스와, 라벨이 붙어 있던 리소스다.
func fluxManager(st *State, row store.ResourceRow) (mgr, via store.ResourceRow, revisionKey string, ok bool) {
	for cur, hops := row, 0; hops < 5; hops++ {
		var d labelsDoc
		if json.Unmarshal(cur.StatusJSON, &d) == nil {
			for _, f := range fluxOwners {
				name, ns := d.Meta.Labels[f.name], d.Meta.Labels[f.namespace]
				if name == "" {
					continue
				}
				for _, r := range st.Rows {
					if r.Kind == f.kind && r.Name == name && r.Namespace == ns && !r.Deleted {
						return r, cur, f.revision, true
					}
				}
			}
		}
		up, found := st.Get(controllerOf(cur.OwnerRefs))
		if !found {
			break
		}
		cur = up
	}
	return store.ResourceRow{}, store.ResourceRow{}, "", false
}

// fluxRevision 은 Flux 의 리비전 표기에서 커밋을 꺼낸다: "main@sha1:abc…" → "abc…".
// HelmRelease 의 차트 버전("1.4.2")처럼 커밋이 아니면 그대로 둔다.
func fluxRevision(s string) string {
	if i := strings.LastIndex(s, ":"); i >= 0 && strings.Contains(s[:i], "sha") {
		return s[i+1:]
	}
	return s
}

// fluxOrigin 은 row 의 기준(anchor, 대개 새 ReplicaSet)이 생길 때 Flux 가 적용해 둔 리비전이다. Flux 가 관리하지 않거나 기록이 없으면 nil.
func (s *Server) fluxOrigin(ctx context.Context, st *State, row, anchor store.ResourceRow) *origin {
	mgr, via, key, ok := fluxManager(st, anchor)
	if !ok || anchor.FirstSeenAt.IsZero() {
		return nil
	}
	// 적용이 끝난 뒤에 리비전이 기록되고 리소스는 적용 도중에 생기므로, 조금 뒤의 기록까지 본다 (originOf 와 같은 여유).
	past, err := s.store.ResourceAt(ctx, s.cl(ctx), mgr.UID, anchor.FirstSeenAt.Add(2*time.Minute))
	if err != nil {
		return nil
	}
	f := lensFields(past)
	rev, _ := f[key].(string)
	if rev == "" {
		return nil
	}
	o := &origin{deploy: deploy{Application: refOf(mgr), Revision: fluxRevision(rev), DeployedAt: past.ObservedAt.UTC()},
		AnchoredAt: anchor.FirstSeenAt.UTC(), Anchor: refOf(anchor)}
	if via.UID != row.UID {
		v := refOf(via)
		o.Via = &v
	}
	// Kustomization 은 GitRepository 의 커밋이라 저장소와 경로를 알면 커밋 설명을 붙일 수 있다.
	if mgr.Kind == "Kustomization" {
		o.RepoURL, o.Path = fluxSource(st, mgr)
	}
	return o
}

// fluxController 는 Flux 가 리소스를 적용할 때 managedFields 에 남기는 이름의 앞부분이다.
var fluxController = map[string]string{"Kustomization": "kustomize-controller", "HelmRelease": "helm-controller"}

// fluxSyncs 는 새 ReplicaSet 없이 끝난 Flux 의 적용이다: Kustomization·HelmRelease 의 리비전이 바뀐 때와 그 무렵 그것이 적용한 리소스.
// 구간 안의 첫 기록은 앞 리비전을 몰라 바뀐 것인지 알 수 없으므로 세지 않는다.
func fluxSyncs(st *State, obs []store.ObservationRow, from, to time.Time, rollouts []*rolloutItem) []*syncItem {
	shown := map[string]bool{}
	for _, it := range rollouts {
		shown[it.Workload.UID], shown[it.ReplicaSet.UID] = true, true
	}
	last := map[string]string{} // Flux 리소스 uid → 앞 기록의 리비전
	out := []*syncItem{}
	for _, o := range obs {
		var key string
		for _, f := range fluxOwners {
			if f.kind == o.Kind {
				key = f.revision
			}
		}
		if key == "" || o.Deleted {
			continue
		}
		rev, _ := lensFields(o.ResourceRow)[key].(string)
		prev, known := last[o.UID]
		last[o.UID] = rev
		if !known || rev == "" || rev == prev || o.ObservedAt.Before(from) || o.ObservedAt.After(to) {
			continue
		}
		at := o.ObservedAt
		lo, hi := at.Add(-syncLead), at.Add(syncLag)
		seen := map[string]bool{}
		changed := []syncChange{}
		for _, c := range obs {
			if c.Snapshot || seen[c.UID] || shown[c.UID] || c.ObservedAt.Before(lo) || c.ObservedAt.After(hi) || !fluxApplied(c.ResourceRow, o.ResourceRow) {
				continue
			}
			if c.Change != "Created" && !(c.Change == "Updated" && appliedBy(c.ResourceRow, fluxController[o.Kind], lo, hi)) {
				continue
			}
			seen[c.UID] = true
			changed = append(changed, syncChange{ResourceRef: refOf(c.ResourceRow), Change: c.Change})
		}
		if len(changed) == 0 {
			continue
		}
		sort.SliceStable(changed, func(i, j int) bool {
			return changed[i].Kind < changed[j].Kind || (changed[i].Kind == changed[j].Kind && changed[i].Name < changed[j].Name)
		})
		d := deploy{Application: refOf(o.ResourceRow), Revision: fluxRevision(rev), DeployedAt: at.UTC()}
		if mgr, ok := st.Get(o.UID); ok && o.Kind == "Kustomization" {
			d.RepoURL, d.Path = fluxSource(st, mgr)
		}
		out = append(out, &syncItem{deploy: d, Changed: changed})
	}
	return out
}

// fluxApplied 는 r 에 mgr(Kustomization·HelmRelease)가 적용했다는 Flux 의 라벨이 있나다.
func fluxApplied(r, mgr store.ResourceRow) bool {
	var d labelsDoc
	if json.Unmarshal(r.StatusJSON, &d) != nil {
		return false
	}
	for _, f := range fluxOwners {
		if f.kind == mgr.Kind && d.Meta.Labels[f.name] == mgr.Name && d.Meta.Labels[f.namespace] == mgr.Namespace {
			return true
		}
	}
	return false
}

// fluxSource 는 Kustomization 이 읽는 Git 저장소 주소와 경로다. GitRepository 가 아니면 주소는 비운다.
func fluxSource(st *State, ks store.ResourceRow) (repoURL, path string) {
	f := lensFields(ks)
	path, _ = f["spec.path"].(string)
	path = strings.TrimPrefix(path, "./")
	if kind, _ := f["spec.sourceRef.kind"].(string); kind == "GitRepository" {
		name, _ := f["spec.sourceRef.name"].(string)
		for _, r := range st.Rows {
			if r.Kind == "GitRepository" && r.Name == name && r.Namespace == ks.Namespace && !r.Deleted {
				repoURL, _ = lensFields(r)["spec.url"].(string)
			}
		}
	}
	return repoURL, path
}
