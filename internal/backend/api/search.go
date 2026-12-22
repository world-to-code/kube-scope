package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"k8s.io/apimachinery/pkg/labels"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Match 는 이름 밖의 검색 조건이다: 라벨 선택자, 어노테이션, 이미지, 노드. 에이전트가 모은 상태로 거른다.
type Match struct {
	Labels      labels.Selector // nil: 조건 없음
	Annotations []annotationReq
	Image       string // 소문자, 포함
	Node        string // 소문자, 포함
}

// annotationReq 는 어노테이션 조건 하나다. value 의 * 는 아무 글자다.
type annotationReq struct {
	key    string
	value  string
	op     string // exists | missing | eq | ne
	glob   bool
	lowVal string
}

func (m Match) empty() bool {
	return m.Labels == nil && len(m.Annotations) == 0 && m.Image == "" && m.Node == ""
}

const maxSearchParam = 1024

// parseMatch 는 질의 label, annotation, image, node 를 읽는다.
func parseMatch(r *http.Request) (Match, error) {
	q := r.URL.Query()
	var m Match
	for _, k := range []string{"label", "annotation", "image", "node"} {
		if len(q.Get(k)) > maxSearchParam {
			return m, badRequest("%s 가 너무 길다", k)
		}
	}
	if s := strings.TrimSpace(q.Get("label")); s != "" {
		sel, err := labels.Parse(s)
		if err != nil {
			return m, badRequest("label 이 올바른 라벨 선택자가 아니다: %v", err)
		}
		m.Labels = sel
	}
	if s := strings.TrimSpace(q.Get("annotation")); s != "" {
		reqs, err := parseAnnotations(s)
		if err != nil {
			return m, err
		}
		m.Annotations = reqs
	}
	m.Image = strings.ToLower(strings.TrimSpace(q.Get("image")))
	m.Node = strings.ToLower(strings.TrimSpace(q.Get("node")))
	return m, nil
}

// parseAnnotations 는 쉼표로 나눈 key, !key, key=value, key!=value 를 읽는다.
func parseAnnotations(s string) ([]annotationReq, error) {
	var out []annotationReq
	for _, part := range strings.Split(s, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		var a annotationReq
		switch {
		case strings.HasPrefix(part, "!"):
			a = annotationReq{key: strings.TrimSpace(part[1:]), op: "missing"}
		case strings.Contains(part, "!="):
			k, v, _ := strings.Cut(part, "!=")
			a = annotationReq{key: strings.TrimSpace(k), value: v, op: "ne"}
		case strings.Contains(part, "="):
			k, v, _ := strings.Cut(part, "=")
			a = annotationReq{key: strings.TrimSpace(k), value: strings.TrimPrefix(v, "="), op: "eq"}
		default:
			a = annotationReq{key: part, op: "exists"}
		}
		if a.key == "" || strings.ContainsAny(a.key, " \t=!") || utf8.RuneCountInString(a.key) > 317 {
			return nil, badRequest("annotation 의 키가 올바르지 않다: %q", part)
		}
		a.glob = strings.Contains(a.value, "*")
		a.lowVal = strings.ToLower(a.value)
		out = append(out, a)
	}
	return out, nil
}

func (a annotationReq) match(as map[string]string) bool {
	v, ok := as[a.key]
	switch a.op {
	case "exists":
		return ok
	case "missing":
		return !ok
	}
	eq := ok && a.equal(v)
	if a.op == "ne" {
		return !eq
	}
	return eq
}

func (a annotationReq) equal(v string) bool {
	if !a.glob {
		return v == a.value
	}
	return wildcard(a.lowVal, strings.ToLower(v))
}

// wildcard 는 * 만 특수 문자로 보는 맞춤이다.
func wildcard(pat, s string) bool {
	parts := strings.Split(pat, "*")
	if !strings.HasPrefix(s, parts[0]) {
		return false
	}
	s = s[len(parts[0]):]
	last := parts[len(parts)-1]
	for _, p := range parts[1 : len(parts)-1] {
		i := strings.Index(s, p)
		if i < 0 {
			return false
		}
		s = s[i+len(p):]
	}
	return len(parts) == 1 && s == "" || len(parts) > 1 && strings.HasSuffix(s, last)
}

// searchFields 는 Match 가 보는 상태의 일부다.
type searchFields struct {
	Meta struct {
		Labels      map[string]string `json:"labels"`
		Annotations map[string]string `json:"annotations"`
	} `json:"meta"`
	Spec struct {
		NodeName string `json:"nodeName"`
	} `json:"spec"`
}

func (m Match) match(r store.ResourceRow) bool {
	if m.empty() {
		return true
	}
	var f searchFields
	if len(r.StatusJSON) > 0 {
		_ = json.Unmarshal(r.StatusJSON, &f)
	}
	if m.Labels != nil && !m.Labels.Matches(labels.Set(f.Meta.Labels)) {
		return false
	}
	for _, a := range m.Annotations {
		if !a.match(f.Meta.Annotations) {
			return false
		}
	}
	if m.Node != "" && (r.Kind != "Pod" || !strings.Contains(strings.ToLower(f.Spec.NodeName), m.Node)) {
		return false
	}
	if m.Image != "" && !hasImage(r.StatusJSON, m.Image) {
		return false
	}
	return true
}

// hasImage 는 상태 어디에든 있는 컨테이너 이미지("image" 값)에 needle 이 들었는지 본다.
func hasImage(raw json.RawMessage, needle string) bool {
	if len(raw) == 0 {
		return false
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return false
	}
	var walk func(any) bool
	walk = func(x any) bool {
		switch t := x.(type) {
		case map[string]any:
			for k, c := range t {
				if s, ok := c.(string); ok && k == "image" && strings.Contains(strings.ToLower(s), needle) {
					return true
				}
				if k != "meta" && walk(c) {
					return true
				}
			}
		case []any:
			for _, c := range t {
				if walk(c) {
					return true
				}
			}
		}
		return false
	}
	return walk(v)
}
