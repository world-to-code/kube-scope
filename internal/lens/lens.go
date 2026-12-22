// Package lens 는 생태계 프로젝트(Istio, Linkerd, Flux, KEDA 등)의 리소스를 표 한 줄로 더하는 렌즈 표다.
//
// 렌즈 하나는 볼 종류, 남길 칸, 상태 규칙, 가리키는 것(refs)을 적는다. 에이전트는 표를 읽어 종류를 보고
// 칸·상태·refs 를 담는다. 백엔드는 담긴 refs 로 관계 선을 긋는다. 웹은 같은 표(web/src/lib/lenses.json)로
// 이름과 자리를 정한다. 프로젝트마다 코드를 쓰지 않는다.
package lens

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
)

//go:embed lenses.json
var raw []byte

// Ref 는 렌즈가 가리키는 것을 찾는 규칙이다.
type Ref struct {
	// Path 는 대상의 이름(by=name), 호스트(by=host), 라벨 셀렉터(by=selector)가 있는 경로다.
	Path string `json:"path"`
	// By 는 name, host, selector 중 하나다.
	By string `json:"by"`
	// Kind 는 대상 종류다. KindPath 가 있으면 그 값을 먼저 쓴다. selector 면 Pod(워크로드로 올린다) 또는 Service.
	Kind     string `json:"kind,omitempty"`
	KindPath string `json:"kindPath,omitempty"`
	// NamespacePath 는 대상 네임스페이스가 적힌 경로다. 없으면 렌즈와 같은 네임스페이스다.
	NamespacePath string `json:"namespacePath,omitempty"`
	// Fallback 은 Path 가 비었을 때 쓸 경로다 (ExternalSecret 의 target.name 이 없으면 자기 이름).
	Fallback string `json:"fallback,omitempty"`
	// Type 은 선의 종류다 (routes, protects, scales, refers, selects).
	Type string `json:"type"`
	// In 이면 선의 방향이 대상 → 렌즈다 (Gateway 가 VirtualService 로 보낸다).
	In bool `json:"in,omitempty"`
	// Empty 가 true 면 셀렉터가 없을 때 네임스페이스의 모두를 고른다 (Istio AuthorizationPolicy).
	Empty bool `json:"empty,omitempty"`
}

// Status 는 상태를 읽는 규칙이다. Phase 가 있으면 먼저 보고, 없으면 Ready 조건을 본다. 둘 다 없으면 정상이다.
type Status struct {
	Ready string            `json:"ready,omitempty"`
	Phase string            `json:"phase,omitempty"`
	Map   map[string]string `json:"map,omitempty"`
}

// Column 은 목록에 보일 칸이다. Key 는 Keep 의 경로다.
type Column struct {
	Key   string `json:"key"`
	Label string `json:"label"`
}

// Lens 는 렌즈 한 줄이다.
type Lens struct {
	Group    string   `json:"group"`
	Versions []string `json:"versions"`
	Resource string   `json:"resource"`
	Kind     string   `json:"kind"`
	// As 는 저장할 종류 이름이다. 다른 종류와 Kind 가 같을 때만 쓴다 (예: Gateway.networking.istio.io).
	As      string `json:"as,omitempty"`
	Cluster bool   `json:"cluster,omitempty"`
	Project string `json:"project"`
	Role    string `json:"role"`
	// Shape 는 관계 그래프에서 빌릴 윤곽이다 (기본 종류 이름이나 split, exit). 웹만 쓴다.
	Shape string `json:"shape"`
	// Short 는 관계 그래프 배지의 약칭이다. 웹만 쓴다.
	Short   string   `json:"short"`
	Label   string   `json:"label"`
	Keep    []string `json:"keep"`
	Status  Status   `json:"status"`
	Refs    []Ref    `json:"refs,omitempty"`
	Columns []Column `json:"columns,omitempty"`
}

// Stored 는 저장하는 종류 이름이다.
func (l Lens) Stored() string {
	if l.As != "" {
		return l.As
	}
	return l.Kind
}

// Key 는 "<복수형>.<그룹>" 이다 (KUBESCOPE_EXTRA_RESOURCES 의 이름).
func (l Lens) Key() string { return l.Resource + "." + l.Group }

// Roles 는 렌즈가 쓰는 역할이다. 웹이 메뉴와 자리를 정한다.
var Roles = []string{"route", "mesh", "deploy", "source", "scale", "cert", "secret", "observe", "backup", "data", "serverless", "node"}

// RefTypes 는 렌즈가 그을 수 있는 선의 종류다 (웹의 EdgeType 에 있는 것만).
var RefTypes = []string{"routes", "protects", "scales", "refers", "selects"}

var all []Lens

func init() {
	if err := json.Unmarshal(raw, &all); err != nil {
		panic(fmt.Sprintf("lens: lenses.json: %v", err))
	}
	if err := validate(all); err != nil {
		panic("lens: " + err.Error())
	}
}

func validate(ls []Lens) error {
	roles, types := map[string]bool{}, map[string]bool{}
	for _, r := range Roles {
		roles[r] = true
	}
	for _, t := range RefTypes {
		types[t] = true
	}
	seen, kinds := map[string]bool{}, map[string]string{}
	for _, l := range ls {
		if l.Group == "" || l.Resource == "" || l.Kind == "" || len(l.Versions) == 0 || l.Label == "" || l.Shape == "" || l.Short == "" {
			return fmt.Errorf("%s: group, versions, resource, kind, label 이 필요합니다", l.Key())
		}
		if !roles[l.Role] {
			return fmt.Errorf("%s: 모르는 역할 %q", l.Key(), l.Role)
		}
		if seen[l.Key()] {
			return fmt.Errorf("%s: 두 번 적혔습니다", l.Key())
		}
		seen[l.Key()] = true
		if other, ok := kinds[l.Stored()]; ok {
			return fmt.Errorf("%s: 저장 이름 %q 가 %s 와 같습니다 (as 로 그룹을 붙이세요)", l.Key(), l.Stored(), other)
		}
		kinds[l.Stored()] = l.Key()
		for _, r := range l.Refs {
			if !types[r.Type] {
				return fmt.Errorf("%s: 모르는 선 %q", l.Key(), r.Type)
			}
			if r.By != "name" && r.By != "host" && r.By != "selector" {
				return fmt.Errorf("%s: 모르는 by %q", l.Key(), r.By)
			}
		}
		keep := map[string]bool{}
		for _, k := range l.Keep {
			keep[k] = true
		}
		for _, c := range l.Columns {
			if !keep[c.Key] {
				return fmt.Errorf("%s: 칸 %q 가 keep 에 없습니다", l.Key(), c.Key)
			}
		}
	}
	return nil
}

// All 은 렌즈 표 전체다 (키 순).
func All() []Lens {
	out := append([]Lens(nil), all...)
	sort.Slice(out, func(i, j int) bool { return out[i].Key() < out[j].Key() })
	return out
}

// For 는 그룹과 복수형으로 렌즈를 찾는다 (판은 보지 않는다).
func For(group, resource string) (Lens, bool) {
	for _, l := range all {
		if l.Group == group && l.Resource == resource {
			return l, true
		}
	}
	return Lens{}, false
}

// ByStored 는 저장 이름으로 렌즈를 찾는다.
func ByStored(kind string) (Lens, bool) {
	for _, l := range all {
		if l.Stored() == kind {
			return l, true
		}
	}
	return Lens{}, false
}

// --- 경로 ---

type step struct {
	key  string
	each bool
}

var stepRE = regexp.MustCompile(`\["([^"]+)"\](\[\])?|([^.\[]+)(\[\])?`)

func parse(path string) []step {
	var out []step
	for _, m := range stepRE.FindAllStringSubmatch(path, -1) {
		if m[1] != "" {
			out = append(out, step{m[1], m[2] != ""})
		} else {
			out = append(out, step{m[3], m[4] != ""})
		}
	}
	return out
}

// Values 는 경로에 있는 값들이다. [] 가 붙은 마디는 목록의 항목마다 내려간다.
func Values(obj map[string]any, path string) []any {
	cur := []any{obj}
	for _, s := range parse(path) {
		var next []any
		for _, c := range cur {
			m, ok := c.(map[string]any)
			if !ok {
				continue
			}
			v, ok := m[s.key]
			if !ok || v == nil {
				continue
			}
			if s.each {
				if list, ok := v.([]any); ok {
					next = append(next, list...)
				}
				continue
			}
			next = append(next, v)
		}
		cur = next
	}
	return cur
}

func many(path string) bool { return strings.Contains(path, "[]") }

// rowPath 는 "spec.http[].route[]{destination.host,weight}" 처럼 끝에 {…} 가 붙은 경로를 나눈다.
// 이런 경로는 항목마다 한 줄을 남기므로, 여러 칸이 같은 항목에서 왔다는 것이 유지된다.
func rowPath(path string) (string, []string, bool) {
	i := strings.IndexByte(path, '{')
	if i < 0 || !strings.HasSuffix(path, "}") {
		return "", nil, false
	}
	var subs []string
	for _, s := range strings.Split(path[i+1:len(path)-1], ",") {
		if s = strings.TrimSpace(s); s != "" {
			subs = append(subs, s)
		}
	}
	return path[:i], subs, len(subs) > 0
}

// Rows 는 base 경로의 항목마다 subs 경로의 첫 값을 담은 줄이다. 같은 값을 합치지 않고 순서를 지킨다.
func Rows(obj map[string]any, base string, subs []string) []any {
	var out []any
	for _, item := range Values(obj, base) {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		row := map[string]any{}
		for _, sub := range subs {
			if vals := Values(m, sub); len(vals) > 0 {
				if v := str(vals[0]); v != "" {
					row[sub] = trim(v)
				}
			}
		}
		if len(row) > 0 && len(out) < maxItems {
			out = append(out, row)
		}
	}
	return out
}

func trim(s string) string {
	if len(s) > maxText {
		return s[:maxText]
	}
	return s
}

func str(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case float64:
		if t == float64(int64(t)) {
			return fmt.Sprintf("%d", int64(t))
		}
		return fmt.Sprintf("%g", t)
	case int64:
		return fmt.Sprintf("%d", t)
	case int:
		return fmt.Sprintf("%d", t)
	case bool:
		if t {
			return "true"
		}
		return "false"
	}
	return ""
}

const (
	maxItems = 20
	maxText  = 200
)

// small 은 담을 값이다: 글, 숫자, 참거짓, 글만 담은 작은 map. 그 밖(긴 글, 깊은 객체)은 버린다.
func small(v any) (any, bool) {
	switch t := v.(type) {
	case string:
		if len(t) > maxText {
			return t[:maxText], true
		}
		return t, true
	case float64, int64, int, bool:
		return t, true
	case map[string]any:
		out := map[string]any{}
		for k, x := range t {
			if s := str(x); s != "" && len(out) < maxItems {
				out[k] = s
			}
		}
		return out, len(out) > 0
	case []any:
		var out []any
		for _, x := range t {
			if s, ok := small(x); ok && len(out) < maxItems {
				out = append(out, s)
			}
		}
		return out, len(out) > 0
	}
	return nil, false
}

// --- 담기 ---

// Target 은 렌즈가 가리키는 것 하나다. Name 이 있으면 이름으로, Selector 가 있으면 라벨로 찾는다.
type Target struct {
	Type      string            `json:"type"`
	Kind      string            `json:"kind"`
	Namespace string            `json:"namespace,omitempty"`
	Name      string            `json:"name,omitempty"`
	Selector  map[string]string `json:"selector,omitempty"`
	// All 이면 셀렉터 없이 네임스페이스의 모두다.
	All bool `json:"all,omitempty"`
	In  bool `json:"in,omitempty"`
}

// Extract 는 렌즈가 남길 것이다: fields(경로 → 값)와 refs. 상태 조건은 부르는 쪽이 붙인다.
func (l Lens) Extract(obj map[string]any) map[string]any {
	fields := map[string]any{}
	for _, p := range l.Keep {
		if base, subs, ok := rowPath(p); ok {
			if rows := Rows(obj, base, subs); len(rows) > 0 {
				fields[p] = rows
			}
			continue
		}
		vals := Values(obj, p)
		if len(vals) == 0 {
			continue
		}
		if many(p) {
			if v, ok := small(dedup(vals)); ok {
				fields[p] = v
			}
			continue
		}
		if v, ok := small(vals[0]); ok {
			fields[p] = v
		}
	}
	out := map[string]any{"fields": fields}
	if refs := l.Targets(obj); len(refs) > 0 {
		list := make([]any, 0, len(refs))
		for _, r := range refs {
			list = append(list, r)
		}
		out["refs"] = list
	}
	return map[string]any{"lens": out}
}

func dedup(vals []any) []any {
	seen := map[string]bool{}
	var out []any
	for _, v := range vals {
		if s := str(v); s != "" {
			if seen[s] {
				continue
			}
			seen[s] = true
		}
		out = append(out, v)
	}
	return out
}

func meta(obj map[string]any, key string) string {
	m, _ := obj["metadata"].(map[string]any)
	return str(m[key])
}

// Targets 는 refs 규칙으로 찾은 대상이다. 같은 대상은 한 번만 넣는다.
func (l Lens) Targets(obj map[string]any) []Target {
	ns := meta(obj, "namespace")
	var out []Target
	seen := map[string]bool{}
	add := func(t Target) {
		k := fmt.Sprintf("%s|%s|%s|%s|%v|%v", t.Type, t.Kind, t.Namespace, t.Name, t.Selector, t.All)
		if !seen[k] && len(out) < 50 {
			seen[k] = true
			out = append(out, t)
		}
	}
	for _, r := range l.Refs {
		kind := r.Kind
		if r.KindPath != "" {
			if v := Values(obj, r.KindPath); len(v) > 0 && str(v[0]) != "" {
				kind = str(v[0])
			}
		}
		tns := ns
		if r.NamespacePath != "" {
			if v := Values(obj, r.NamespacePath); len(v) > 0 && str(v[0]) != "" {
				tns = str(v[0])
			}
		}
		if r.By == "selector" {
			vals := Values(obj, r.Path)
			sel := map[string]string{}
			if len(vals) > 0 {
				if m, ok := vals[0].(map[string]any); ok {
					for k, v := range m {
						sel[k] = str(v)
					}
				}
			}
			if len(sel) == 0 && !r.Empty {
				continue
			}
			add(Target{Type: r.Type, Kind: kind, Namespace: tns, Selector: sel, All: len(sel) == 0, In: r.In})
			continue
		}
		vals := Values(obj, r.Path)
		if len(vals) == 0 && r.Fallback != "" {
			vals = Values(obj, r.Fallback)
		}
		for _, v := range vals {
			name, tn := str(v), tns
			if name == "" {
				continue
			}
			if r.By == "host" {
				var ok bool
				if name, tn, ok = host(name, tns); !ok {
					continue
				}
			} else if i := strings.Index(name, "/"); i > 0 {
				tn, name = name[:i], name[i+1:]
			}
			if name == "mesh" && kind == "Gateway.networking.istio.io" {
				continue // 메시 안의 사이드카를 뜻하는 예약어
			}
			if l.Cluster && r.NamespacePath == "" {
				tn = ""
			}
			add(Target{Type: r.Type, Kind: kind, Namespace: tn, Name: name, In: r.In})
		}
	}
	return out
}

// host 는 메시의 호스트 이름을 Service 의 이름과 네임스페이스로 바꾼다.
// "web" 과 "web.shop", "web.shop.svc", "web.shop.svc.cluster.local" 은 클러스터 안이다. 그 밖의 도메인은 바깥이다.
func host(h, ns string) (name, namespace string, ok bool) {
	if h == "" || strings.Contains(h, "*") {
		return "", "", false
	}
	parts := strings.Split(h, ".")
	switch {
	case len(parts) == 1:
		return parts[0], ns, true
	case len(parts) == 2:
		return parts[0], parts[1], true
	case len(parts) >= 3 && parts[2] == "svc":
		return parts[0], parts[1], true
	}
	return "", "", false
}

// --- 상태 ---

var (
	badReason  = regexp.MustCompile(`(?i)fail|error|invalid|notfound|denied|expired|degraded|backoff`)
	waitReason = regexp.MustCompile(`(?i)progress|reconcil|wait|pending|dependencynotready|initializ|creating|issuing`)
)

// Health 는 렌즈의 상태 규칙으로 읽은 상태와 이유다 (healthy, degraded, error, pending).
func (l Lens) Health(obj map[string]any) (string, string) {
	st := l.Status
	if st.Phase != "" {
		if v := Values(obj, st.Phase); len(v) > 0 && str(v[0]) != "" {
			phase := str(v[0])
			if s, ok := st.Map[phase]; ok {
				return s, phase
			}
			return "unknown", phase
		}
		if st.Ready == "" {
			return "pending", "NoStatus"
		}
	}
	if st.Ready == "" {
		return "healthy", ""
	}
	for _, c := range Values(obj, "status.conditions[]") {
		m, ok := c.(map[string]any)
		if !ok || str(m["type"]) != st.Ready {
			continue
		}
		reason := str(m["reason"])
		switch str(m["status"]) {
		case "True":
			return "healthy", ""
		case "False":
			if badReason.MatchString(reason) {
				return "error", reason
			}
			if waitReason.MatchString(reason) {
				return "pending", reason
			}
			if reason == "" {
				reason = st.Ready + "False"
			}
			return "degraded", reason
		}
		if reason == "" {
			reason = st.Ready + "Unknown"
		}
		return "pending", reason
	}
	return "pending", "NoStatus"
}
