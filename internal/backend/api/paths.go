package api

import (
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/lens"
)

// 요청이 가는 길: Service 하나로 들어오는 경로(입구 → 경로 규칙)와 나눔(판과 가중치), 판별 Pod 수,
// 그 Service 에 붙은 대상 규칙(DestinationRule 등)과 지표를 모으는 것(ServiceMonitor 등).
// 렌즈의 칸은 배열을 펼쳐 담으므로(spec.http[].route[].weight), 호스트·판·가중치는 같은 길이일 때만 짝짓는다.

type pathsResponse struct {
	At       time.Time     `json:"at"`
	Service  ResourceRef   `json:"service"`
	Pods     int           `json:"pods"` // Service 가 고른 돌고 있는 Pod
	Entries  []pathEntry   `json:"entries"`
	Rules    []pathRule    `json:"rules"`
	Watchers []ResourceRef `json:"watchers"`
}

type pathEntry struct {
	Via     []ResourceRef `json:"via"`   // 입구 (Gateway, Istio Gateway 등). 없으면 빈 목록 (메시 안의 요청)
	Route   ResourceRef   `json:"route"` // 경로 규칙 (VirtualService, HTTPRoute, Ingress 등)
	Hosts   []string      `json:"hosts"`
	Match   []string      `json:"match"`
	Timeout string        `json:"timeout,omitempty"`
	Retries string        `json:"retries,omitempty"`
	Splits  []pathSplit   `json:"splits"` // 이 Service 로 가는 나눔. 판을 나누지 않으면 하나
}

type pathSplit struct {
	Subset string `json:"subset,omitempty"`
	Weight *int   `json:"weight,omitempty"`
	Pods   *int   `json:"pods,omitempty"` // 판의 라벨을 아는 경우만
}

type pathRule struct {
	Ref     ResourceRef  `json:"ref"`
	TLS     string       `json:"tls,omitempty"`
	Outlier string       `json:"outlier,omitempty"`
	Subsets []pathSubset `json:"subsets"`
}

type pathSubset struct {
	Name   string            `json:"name"`
	Labels map[string]string `json:"labels"`
	Pods   int               `json:"pods"`
}

func (s *Server) paths(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	row, ok := st.Get(r.PathValue("uid"))
	if !ok {
		return nil, store.ErrNotFound
	}
	if row.Kind != "Service" {
		return nil, badRequest("Service 만 요청이 가는 길을 보일 수 있다")
	}
	return requestPaths(st, row), nil
}

func lensFields(r store.ResourceRow) map[string]any {
	var d lensDoc
	if json.Unmarshal(r.StatusJSON, &d) != nil {
		return nil
	}
	return d.Lens.Fields
}

func textList(v any) []string {
	switch t := v.(type) {
	case nil:
		return nil
	case []any:
		out := make([]string, 0, len(t))
		for _, x := range t {
			out = append(out, lensText(x))
		}
		return out
	default:
		return []string{lensText(t)}
	}
}

func requestPaths(st *State, svc store.ResourceRow) pathsResponse {
	out := pathsResponse{At: st.At.UTC(), Service: refOf(svc), Entries: []pathEntry{}, Rules: []pathRule{}, Watchers: []ResourceRef{}}

	// Service 가 고른 돌고 있는 Pod 와 그 라벨. 셀렉터로 같은 네임스페이스의 Pod 를 고른다 (EndpointSlice 가 없어도 센다).
	var spec struct {
		Spec struct {
			Selector map[string]string `json:"selector"`
		} `json:"spec"`
	}
	_ = json.Unmarshal(svc.StatusJSON, &spec)
	var pods []podFacts
	if len(spec.Spec.Selector) > 0 {
		for _, p := range st.Rows {
			if p.Kind != "Pod" || p.Namespace != svc.Namespace {
				continue
			}
			var f podFacts
			if json.Unmarshal(p.StatusJSON, &f) != nil || f.Status.Phase == "Succeeded" || f.Status.Phase == "Failed" {
				continue
			}
			if selectorMatch(labelSelector{MatchLabels: spec.Spec.Selector}, f.label) == matchYes {
				pods = append(pods, f)
			}
		}
	}
	out.Pods = len(pods)
	count := func(labels map[string]string) int {
		n := 0
		for _, p := range pods {
			if selectorMatch(labelSelector{MatchLabels: labels}, p.label) == matchYes {
				n++
			}
		}
		return n
	}

	// 대상 규칙: 판의 이름 → 라벨
	subsetLabels := map[string]map[string]string{}
	for _, e := range st.in[svc.UID] {
		src, ok := st.Get(e.Source)
		if !ok {
			continue
		}
		l, isLens := lens.ByStored(src.Kind)
		if !isLens {
			continue
		}
		switch {
		case e.Type == "refers" && l.Role == "route":
			f := lensFields(src)
			rule := pathRule{Ref: refOf(src), Subsets: []pathSubset{}}
			rule.TLS = lensText(f["spec.trafficPolicy.tls.mode"])
			if v := lensText(f["spec.trafficPolicy.outlierDetection.consecutive5xxErrors"]); v != "" {
				rule.Outlier = "연속 5xx " + v + "번이면 뺌"
			}
			names := textList(f["spec.subsets[].name"])
			labels, _ := f["spec.subsets[].labels"].([]any)
			for i, name := range names {
				sub := pathSubset{Name: name, Labels: map[string]string{}}
				if i < len(labels) && len(names) == len(labels) {
					if m, ok := labels[i].(map[string]any); ok {
						for k, v := range m {
							sub.Labels[k] = lensText(v)
						}
					}
				}
				sub.Pods = count(sub.Labels)
				subsetLabels[name] = sub.Labels
				rule.Subsets = append(rule.Subsets, sub)
			}
			out.Rules = append(out.Rules, rule)
		case e.Type == "selects" && l.Role == "observe":
			out.Watchers = append(out.Watchers, refOf(src))
		}
	}

	// 들어오는 경로: 이 Service 로 routes 선을 긋는 것, 그리고 그것으로 routes 선을 긋는 입구
	for _, e := range st.in[svc.UID] {
		if e.Type != "routes" {
			continue
		}
		src, ok := st.Get(e.Source)
		if !ok {
			continue
		}
		entry := pathEntry{Via: []ResourceRef{}, Route: refOf(src), Hosts: []string{}, Match: []string{}, Splits: []pathSplit{}}
		for _, g := range st.in[src.UID] {
			if g.Type != "routes" {
				continue
			}
			if gw, ok := st.Get(g.Source); ok {
				entry.Via = append(entry.Via, refOf(gw))
			}
		}
		if _, isLens := lens.ByStored(src.Kind); isLens {
			f := lensFields(src)
			entry.Hosts = textList(f["spec.hosts[]"])
			for _, m := range textList(f["spec.http[].match[].uri"]) {
				entry.Match = append(entry.Match, strings.ReplaceAll(m, "=", " "))
			}
			entry.Timeout = strings.Join(textList(f["spec.http[].timeout"]), ", ")
			if v := strings.Join(textList(f["spec.http[].retries.attempts"]), ", "); v != "" {
				entry.Retries = v + "번"
			}
			entry.Splits = splitsOf(f, svc, subsetLabels, count)
		}
		if len(entry.Splits) == 0 {
			n := len(pods)
			entry.Splits = []pathSplit{{Pods: &n}}
		}
		out.Entries = append(out.Entries, entry)
	}
	slices.SortFunc(out.Entries, func(a, b pathEntry) int { return strings.Compare(a.Route.Name, b.Route.Name) })
	return out
}

const routeRows = "spec.http[].route[]{destination.host,destination.subset,weight}"

// splitsOf 는 경로 규칙의 목적지 가운데 이 Service 로 가는 것이다.
// 목적지마다 남긴 줄(routeRows)을 쓴다. 그 줄이 없는 예전 에이전트의 기록이면, 에이전트가 같은 값을 합쳐 담았으므로
// 호스트가 이 Service 하나뿐이고 판과 가중치의 개수가 같을 때만 짝짓는다.
func splitsOf(f map[string]any, svc store.ResourceRow, subsetLabels map[string]map[string]string, count func(map[string]string) int) []pathSplit {
	mine := func(h string) bool {
		name, rest, _ := strings.Cut(h, ".")
		ns, _, _ := strings.Cut(rest, ".")
		return name == svc.Name && (ns == "" || ns == svc.Namespace)
	}
	split := func(subset, weight string) pathSplit {
		sp := pathSplit{Subset: subset}
		if w, err := strconv.Atoi(weight); err == nil {
			sp.Weight = &w
		}
		if labels, ok := subsetLabels[subset]; ok && subset != "" {
			n := count(labels)
			sp.Pods = &n
		}
		return sp
	}
	var out []pathSplit
	if rows, ok := f[routeRows].([]any); ok {
		for _, r := range rows {
			m, _ := r.(map[string]any)
			if mine(lensText(m["destination.host"])) {
				out = append(out, split(lensText(m["destination.subset"]), lensText(m["weight"])))
			}
		}
		return out
	}
	hosts := textList(f["spec.http[].route[].destination.host"])
	if len(hosts) != 1 || !mine(hosts[0]) {
		return nil
	}
	subsets := textList(f["spec.http[].route[].destination.subset"])
	weights := textList(f["spec.http[].route[].weight"])
	if len(weights) != len(subsets) {
		weights = make([]string, len(subsets))
	}
	for i, sub := range subsets {
		out = append(out, split(sub, weights[i]))
	}
	return out
}
