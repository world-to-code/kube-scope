package api

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/lens"
)

// 렌즈 종류(생태계 프로젝트의 리소스)는 에이전트가 담은 칸(fields)과 대상(refs)으로 목록 칸과 관계 선을 만든다.

func init() {
	for _, l := range lens.All() {
		if !slices.Contains(Kinds, l.Stored()) {
			Kinds = append(Kinds, l.Stored())
		}
	}
}

type lensDoc struct {
	Lens struct {
		Fields map[string]any `json:"fields"`
		Refs   []lens.Target  `json:"refs"`
	} `json:"lens"`
}

type labeled struct {
	uid   string
	facts podFacts
}

// lensEdges 는 렌즈의 refs 를 선으로 바꾼다. 이름은 종류·네임스페이스·이름으로, 셀렉터는 그 네임스페이스의
// 돌고 있는 Pod(또는 Service)의 라벨로 찾는다. 같은 선은 한 번만.
func lensEdges(rows []store.ResourceRow) []Edge {
	named := map[[3]string]string{}
	labels := map[string]map[string][]labeled{} // 종류 → 네임스페이스 → 라벨
	for _, r := range rows {
		named[[3]string{r.Kind, r.Namespace, r.Name}] = r.UID
		if r.Kind != "Pod" && r.Kind != "Service" {
			continue
		}
		var p podFacts
		if json.Unmarshal(r.StatusJSON, &p) != nil || p.Status.Phase == "Succeeded" || p.Status.Phase == "Failed" {
			continue
		}
		if labels[r.Kind] == nil {
			labels[r.Kind] = map[string][]labeled{}
		}
		labels[r.Kind][r.Namespace] = append(labels[r.Kind][r.Namespace], labeled{r.UID, p})
	}
	var out []Edge
	seen := map[Edge]bool{}
	add := func(src, dst, typ string, in bool) {
		e := Edge{Source: src, Target: dst, Type: typ}
		if in {
			e.Source, e.Target = dst, src
		}
		if e.Source != e.Target && !seen[e] {
			seen[e] = true
			out = append(out, e)
		}
	}
	for _, r := range rows {
		if _, ok := lens.ByStored(r.Kind); !ok || len(r.StatusJSON) == 0 {
			continue
		}
		var d lensDoc
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			continue
		}
		for _, t := range d.Lens.Refs {
			if t.Selector != nil || t.All {
				sel := labelSelector{MatchLabels: t.Selector}
				for _, c := range labels[t.Kind][t.Namespace] {
					if t.All || selectorMatch(sel, c.facts.label) == matchYes {
						add(r.UID, c.uid, t.Type, t.In)
					}
				}
				continue
			}
			if uid, ok := named[[3]string{t.Kind, t.Namespace, t.Name}]; ok {
				add(r.UID, uid, t.Type, t.In)
			} else if uid, ok := named[[3]string{t.Kind, "", t.Name}]; ok { // 클러스터 범위 대상
				add(r.UID, uid, t.Type, t.In)
			}
		}
	}
	return out
}

// summarizeLens 는 렌즈의 목록 칸이다 (키는 렌즈 표의 columns 의 key, 값은 글로 바꾼 것).
func summarizeLens(r store.ResourceRow, s *Summary) {
	l, ok := lens.ByStored(r.Kind)
	if !ok || len(l.Columns) == 0 {
		return
	}
	var d lensDoc
	if json.Unmarshal(r.StatusJSON, &d) != nil {
		return
	}
	for _, c := range l.Columns {
		if v := lensText(d.Lens.Fields[c.Key]); v != "" {
			if s.Extra == nil {
				s.Extra = map[string]string{}
			}
			s.Extra[c.Key] = v
		}
	}
}

func lensText(v any) string {
	switch t := v.(type) {
	case nil:
		return ""
	case string:
		return t
	case float64:
		if t == float64(int64(t)) {
			return fmt.Sprintf("%d", int64(t))
		}
		return fmt.Sprintf("%g", t)
	case bool:
		if t {
			return "true"
		}
		return "false"
	case []any:
		parts := make([]string, 0, len(t))
		for _, x := range t {
			if s := lensText(x); s != "" {
				parts = append(parts, s)
			}
		}
		return strings.Join(parts, ", ")
	case map[string]any:
		parts := make([]string, 0, len(t))
		for k, x := range t {
			parts = append(parts, k+"="+lensText(x))
		}
		slices.Sort(parts)
		return strings.Join(parts, ", ")
	}
	return ""
}
