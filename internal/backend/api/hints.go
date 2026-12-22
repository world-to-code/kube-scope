package api

import (
	"cmp"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
)

// YAML 추천이 쓰는 지금 클러스터의 값: 노드 라벨과 taint, 한 네임스페이스의 Pod 라벨, 돌고 있는 이미지.
// 보는 사람의 범위로 걸러진 상태(s.state)에서 모은다. 볼 수 없는 노드·Pod 의 값은 나오지 않는다.
const (
	hintKeys   = 100 // 라벨 키
	hintValues = 20  // 키 하나의 값
	hintTaints = 50
	hintImages = 200
)

type taintHint struct {
	Key    string `json:"key"`
	Value  string `json:"value,omitempty"`
	Effect string `json:"effect"`
}

type manifestHints struct {
	NodeLabels map[string][]string `json:"nodeLabels"`
	Taints     []taintHint         `json:"taints"`
	// PodLabels 는 namespace 를 줬을 때 그 네임스페이스 Pod 의 라벨이다 (셀렉터 추천).
	// namespace 는 쉼표로 여럿을 줄 수 있고 "*" 면 모든 네임스페이스다 (namespaceSelector 가 고른 곳의 Pod)
	PodLabels map[string][]string `json:"podLabels"`
	// NamespaceLabels 는 네임스페이스의 라벨이다 (namespaceSelector 추천)
	NamespaceLabels map[string][]string `json:"namespaceLabels"`
	// Images 는 돌고 있는 Pod 의 이미지(저장소:태그)다. 같은 저장소의 다른 태그를 고를 때 쓴다
	Images []string `json:"images"`
}

type hintFacts struct {
	Meta struct {
		Labels map[string]string `json:"labels"`
	} `json:"meta"`
	Spec struct {
		Taints     []taintHint `json:"taints"`
		Containers []struct {
			Image string `json:"image"`
		} `json:"containers"`
	} `json:"spec"`
}

// counter 는 라벨 키·값을 많이 쓰인 순으로 모은다.
type counter map[string]map[string]int

func (c counter) add(labels map[string]string) {
	for k, v := range labels {
		if c[k] == nil {
			c[k] = map[string]int{}
		}
		c[k][v]++
	}
}

func (c counter) top() map[string][]string {
	keys := make([]string, 0, len(c))
	uses := map[string]int{}
	for k, vs := range c {
		keys = append(keys, k)
		for _, n := range vs {
			uses[k] += n
		}
	}
	slices.SortFunc(keys, func(a, b string) int { return cmp.Or(uses[b]-uses[a], cmp.Compare(a, b)) })
	out := map[string][]string{}
	for _, k := range keys[:min(len(keys), hintKeys)] {
		vals := make([]string, 0, len(c[k]))
		for v := range c[k] {
			vals = append(vals, v)
		}
		slices.SortFunc(vals, func(a, b string) int { return cmp.Or(c[k][b]-c[k][a], cmp.Compare(a, b)) })
		out[k] = vals[:min(len(vals), hintValues)]
	}
	return out
}

func (s *Server) manifestHints(r *http.Request) (any, error) {
	ns := r.URL.Query().Get("namespace")
	anyNS, want := ns == "*", map[string]bool{}
	for _, n := range strings.Split(ns, ",") {
		if n = strings.TrimSpace(n); n != "" {
			want[n] = true
		}
	}
	st, err := s.state(r.Context(), s.now())
	if err != nil {
		return nil, err
	}
	nodes, pods, spaces := counter{}, counter{}, counter{}
	taints := []taintHint{}
	seenTaint, seenImage := map[taintHint]bool{}, map[string]bool{}
	images := []string{}
	for _, row := range st.Rows {
		if row.Kind != "Node" && row.Kind != "Pod" && row.Kind != "Namespace" {
			continue
		}
		var f hintFacts
		if json.Unmarshal(row.StatusJSON, &f) != nil {
			continue
		}
		switch row.Kind {
		case "Namespace":
			spaces.add(f.Meta.Labels)
		case "Node":
			nodes.add(f.Meta.Labels)
			for _, t := range f.Spec.Taints {
				if t.Key != "" && !seenTaint[t] && len(taints) < hintTaints {
					seenTaint[t] = true
					taints = append(taints, t)
				}
			}
		case "Pod":
			if anyNS || want[row.Namespace] {
				pods.add(f.Meta.Labels)
			}
			for _, c := range f.Spec.Containers {
				if c.Image != "" && !seenImage[c.Image] && len(images) < hintImages {
					seenImage[c.Image] = true
					images = append(images, c.Image)
				}
			}
		}
	}
	slices.Sort(images)
	return manifestHints{NodeLabels: nodes.top(), Taints: taints, PodLabels: pods.top(), NamespaceLabels: spaces.top(), Images: images}, nil
}
