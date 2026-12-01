package api

import (
	"context"
	"encoding/json"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// hideRefs 는 상세가 이름이나 uid 로 가리키는 다른 리소스 중, 이 요청이 볼 수 없는 것을 뺀다.
// st 는 이미 권한으로 걸러져 있으므로 여기에 없으면 없거나 볼 수 없는 것이다 (둘을 구분하지 않는다).
func hideRefs(ctx context.Context, st *State, r store.ResourceRow) json.RawMessage {
	if store.ScopeFrom(ctx) == nil || len(r.StatusJSON) == 0 {
		return r.StatusJSON
	}
	var doc map[string]any
	if json.Unmarshal(r.StatusJSON, &doc) != nil {
		return nil // 모르는 모양이면 내보내지 않는다
	}
	switch r.Kind {
	case "EndpointSlice", "Endpoints":
		hideTargets(st, doc)
	case "Pod", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob":
		spec, _ := doc["spec"].(map[string]any)
		if spec == nil {
			return r.StatusJSON
		}
		names := map[string]map[string]bool{"ConfigMap": {}, "PersistentVolumeClaim": {}}
		for _, o := range st.Rows {
			if set := names[o.Kind]; set != nil && o.Namespace == r.Namespace {
				set[o.Name] = true
			}
		}
		hideVolumes(names, spec)
		if tmpl, ok := spec["template"].(map[string]any); ok {
			hideVolumes(names, tmpl)
		}
		if uses, ok := spec["uses"].(map[string]any); ok {
			for field, kind := range map[string]string{"configMaps": "ConfigMap", "persistentVolumeClaims": "PersistentVolumeClaim"} {
				if _, ok := uses[field]; ok {
					uses[field] = keep(uses[field], names[kind])
				}
			}
		}
	default:
		return r.StatusJSON
	}
	out, err := json.Marshal(doc)
	if err != nil {
		return nil
	}
	return out
}

func keep(v any, allowed map[string]bool) []any {
	list, _ := v.([]any)
	out := []any{}
	for _, it := range list {
		if s, ok := it.(string); ok && allowed[s] {
			out = append(out, s)
		}
	}
	return out
}

func hideVolumes(names map[string]map[string]bool, spec map[string]any) {
	vols, _ := spec["volumes"].([]any)
	for _, v := range vols {
		vol, _ := v.(map[string]any)
		name, has := vol["source"].(string)
		if !has {
			continue
		}
		kind := "ConfigMap"
		if vol["type"] == "persistentVolumeClaim" {
			kind = "PersistentVolumeClaim"
		}
		if !names[kind][name] {
			delete(vol, "source")
			vol["sourceHidden"] = true
		}
	}
}

func hideTargets(st *State, doc map[string]any) {
	seen := map[string]bool{}
	for uid := range st.byUID {
		seen[uid] = true
	}
	if _, ok := doc["targets"]; ok {
		doc["targets"] = keep(doc["targets"], seen)
	}
	eps, _ := doc["endpoints"].([]any)
	for _, v := range eps {
		ep, _ := v.(map[string]any)
		target, has := ep["target"].(map[string]any)
		if !has {
			continue
		}
		if uid, _ := target["uid"].(string); !seen[uid] {
			delete(ep, "target")
			delete(ep, "hostname") // StatefulSet 이면 Pod 이름과 같다
			ep["targetHidden"] = true
		}
	}
}
