package api

import (
	"encoding/json"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 보안 보기: 네트워크 정책이 어느 Pod 를 고르는지, Pod 의 권한 설정, 어드미션 정책의 검사 결과.
//
// 네트워크는 "정책이 그 방향을 다루는가" 만 계산한다. 실제로 오간 통신이 아니고, 정책이 있어도 모두 허용일 수 있다.
// 확실하지 않으면(잘린 정책, 해석하지 않는 라벨) none 이 아니라 unknown 이다.

// 한 방향(들어오는/나가는 통신)에 대한 판단.
const (
	coverCovered = "covered" // 이 방향을 다루는 정책이 있다: 정책이 허용한 것만 통한다
	coverNone    = "none"    // 다루는 정책이 없다: 모두 통한다
	coverExempt  = "exempt"  // hostNetwork: Pod 정책의 대상이 아니다
	coverUnknown = "unknown"
)

// maxLabels 는 에이전트가 싣는 라벨의 상한이다. 이만큼이면 잘렸을 수 있다.
const maxLabels = 60

// SecurityCollected 는 그 시각에 무엇이 수집돼 있었는지다. false 면 "없다" 가 아니라 "모른다" 이다.
type SecurityCollected struct {
	NetworkPolicies bool `json:"networkPolicies"`
	PodSettings     bool `json:"podSettings"`
	Reports         bool `json:"reports"`
}

// Finding 은 Pod 권한 설정에서 눈에 띄는 점이다.
type Finding struct {
	Code       string   `json:"code"`
	Severity   string   `json:"severity"`   // high: 노드나 다른 Pod 에 닿을 수 있다, low: 더 조일 수 있다
	Containers []string `json:"containers"` // Pod 전체의 설정이면 비어 있다
}

// PodSecurity 는 Pod 하나의 보안 상태다.
type PodSecurity struct {
	Pod      ResourceRef   `json:"pod"`
	Owner    *ResourceRef  `json:"owner"` // 최상위 소유자
	Ingress  string        `json:"ingress"`
	Egress   string        `json:"egress"`
	Policies []ResourceRef `json:"policies"`
	Findings []Finding     `json:"findings"`
	Settings bool          `json:"settings"` // 권한 설정이 수집됐나
	Partial  bool          `json:"partial"`  // 컨테이너가 많아 일부만 봤다
	// Role 은 노드 권한이 원래 필요한 구성 요소인지다. node: DaemonSet 노드 에이전트, storage: CSI 저장소 드라이버,
	// system: kube-system, component: 그런 구성 요소가 있는 네임스페이스에서 오퍼레이터가 만든 Pod. 앱이면 "".
	Role string `json:"role,omitempty"`
	// custom: 소유자가 기본 워크로드가 아닌 오퍼레이터의 리소스다
	custom bool
}

// NamespacePSA 는 네임스페이스에 지금 걸린 Pod 보안 기준 라벨이다 (pod-security.kubernetes.io/*). 없으면 "".
type NamespacePSA struct {
	Name    string `json:"name"`
	Enforce string `json:"enforce"`
	Warn    string `json:"warn"`
	Audit   string `json:"audit"`
}

// NetworkPolicyInfo 는 네트워크 정책 하나와 그것이 고르는 Pod 다.
type NetworkPolicyInfo struct {
	ResourceRef
	Pods     []string        `json:"pods"`
	Readable bool            `json:"readable"` // false: 너무 커서 내용이 잘렸다
	Detail   json.RawMessage `json:"detail"`
}

// AdmissionPolicy 는 Kyverno 정책 하나다.
type AdmissionPolicy struct {
	ResourceRef
	Actions   []string `json:"actions"`
	Resources []string `json:"resources"`
}

// PolicyResult 는 정책 하나의 검사 결과 수다.
type PolicyResult struct {
	Policy string         `json:"policy"`
	Counts map[string]int `json:"counts"`
}

// Violation 은 통과하지 못한 검사 하나다.
type Violation struct {
	Policy   string       `json:"policy"`
	Rule     string       `json:"rule"`
	Result   string       `json:"result"`
	Severity string       `json:"severity"`
	Resource ResourceRef  `json:"resource"`
	Exists   bool         `json:"exists"`
	Owner    *ResourceRef `json:"owner"`
}

// Security 는 보안 보기의 응답이다.
type Security struct {
	At        time.Time           `json:"at"`
	Collected SecurityCollected   `json:"collected"`
	Pods      []PodSecurity       `json:"pods"`
	Policies  []NetworkPolicyInfo `json:"policies"`
	Admission []AdmissionPolicy   `json:"admission"`
	Results   []PolicyResult      `json:"results"`
	// ResultsOmitted 는 보고서가 길어 싣지 못한 결과 수다. 0 이 아니면 Results 의 수는 실제보다 적다.
	ResultsOmitted int         `json:"resultsOmitted"`
	Violations     []Violation `json:"violations"`
	// Namespaces 는 보는 네임스페이스에 지금 걸린 Pod 보안 기준이다
	Namespaces []NamespacePSA `json:"namespaces"`
}

// ── 라벨 선택자 ───────────────────────────────────────────────────────────────

type labelSelector struct {
	MatchLabels      map[string]string `json:"matchLabels"`
	MatchExpressions []struct {
		Key      string   `json:"key"`
		Operator string   `json:"operator"`
		Values   []string `json:"values"`
	} `json:"matchExpressions"`
}

type match int

const (
	matchNo match = iota
	matchYes
	matchMaybe
)

// selectorMatch 는 선택자가 라벨에 맞는지 본다. lookup 의 known 이 false 면 그 라벨은 알 수 없다.
// 조건은 모두 맞아야 하므로, 하나라도 확실히 어긋나면 나머지를 몰라도 no 다.
func selectorMatch(sel labelSelector, lookup func(key string) (value string, present, known bool)) match {
	out := matchYes
	check := func(key string, ok func(v string, present bool) (result, valid bool)) bool {
		v, present, known := lookup(key)
		if !known {
			out = matchMaybe
			return true
		}
		res, valid := ok(v, present)
		if !valid {
			out = matchMaybe
			return true
		}
		return res
	}
	for k, want := range sel.MatchLabels {
		if !check(k, func(v string, present bool) (bool, bool) { return present && v == want, true }) {
			return matchNo
		}
	}
	for _, e := range sel.MatchExpressions {
		if !check(e.Key, func(v string, present bool) (bool, bool) {
			switch e.Operator {
			case "In":
				return present && slices.Contains(e.Values, v), true
			case "NotIn":
				return !present || !slices.Contains(e.Values, v), true
			case "Exists":
				return present, true
			case "DoesNotExist":
				return !present, true
			}
			return false, false
		}) {
			return matchNo
		}
	}
	return out
}

// podFacts 는 보안 판단에 쓰는 Pod 의 수집 내용이다.
type podFacts struct {
	Meta struct {
		Labels map[string]string `json:"labels"`
	} `json:"meta"`
	Status struct {
		Phase string `json:"phase"`
	} `json:"status"`
	Spec struct {
		Security       *podSettings `json:"security"`
		ServiceAccount string       `json:"serviceAccountName"`
		Mesh           string       `json:"mesh"` // Istio: sidecar, ambient
		Containers     []struct {
			Name  string `json:"name"`
			Image string `json:"image"`
		} `json:"containers"`
	} `json:"spec"`
}

type podSettings struct {
	HostNetwork bool `json:"hostNetwork"`
	HostPID     bool `json:"hostPID"`
	HostIPC     bool `json:"hostIPC"`
	HostPath    bool `json:"hostPath"`
	Omitted     int  `json:"containersOmitted"`
	Containers  []struct {
		Name         string   `json:"name"`
		Privileged   bool     `json:"privileged"`
		NoEscalation bool     `json:"noPrivilegeEscalation"`
		RunAsNonRoot bool     `json:"runAsNonRoot"`
		RunAsUser    *int64   `json:"runAsUser"`
		Seccomp      string   `json:"seccomp"`
		CapAdd       []string `json:"capAdd"`
		CapDrop      []string `json:"capDrop"`
		HostPort     bool     `json:"hostPort"`
	} `json:"containers"`
}

func (p podFacts) label(key string) (string, bool, bool) {
	v, ok := p.Meta.Labels[key]
	return v, ok, ok || len(p.Meta.Labels) < maxLabels
}

// ciliumLabel 은 Cilium 선택자의 라벨을 찾는다. 출처 접두사(k8s:, any:)를 떼고, 네임스페이스 이름은 Pod 에서 읽는다.
// 그 밖의 Cilium 라벨(네임스페이스의 라벨, 서비스 계정 등)은 수집하지 않으므로 모른다.
func (p podFacts) ciliumLabel(namespace string) func(string) (string, bool, bool) {
	return func(key string) (string, bool, bool) {
		if src, rest, ok := strings.Cut(key, ":"); ok {
			if src != "k8s" && src != "any" {
				return "", false, false
			}
			key = rest
		}
		if key == "io.kubernetes.pod.namespace" {
			return namespace, true, true
		}
		if strings.HasPrefix(key, "io.cilium.") || strings.HasPrefix(key, "reserved.") {
			return "", false, false
		}
		return p.label(key)
	}
}

// ── 네트워크 정책 ─────────────────────────────────────────────────────────────

type policyRule struct {
	selector        labelSelector
	cilium          bool
	ingress, egress bool // 이 규칙에 걸리면 그 방향이 기본 차단이 된다
}

// policyRules 는 정책을 규칙으로 바꾼다. 내용이 없거나 풀 수 없으면 false.
func policyRules(r store.ResourceRow) ([]policyRule, bool) {
	if r.Truncated || len(r.StatusJSON) == 0 {
		return nil, false
	}
	if r.Kind == "NetworkPolicy" {
		var d struct {
			Spec *struct {
				PodSelector labelSelector     `json:"podSelector"`
				PolicyTypes []string          `json:"policyTypes"`
				Egress      []json.RawMessage `json:"egress"`
			} `json:"spec"`
		}
		if json.Unmarshal(r.StatusJSON, &d) != nil || d.Spec == nil {
			return nil, false
		}
		rule := policyRule{selector: d.Spec.PodSelector, ingress: slices.Contains(d.Spec.PolicyTypes, "Ingress"), egress: slices.Contains(d.Spec.PolicyTypes, "Egress")}
		if len(d.Spec.PolicyTypes) == 0 {
			rule.ingress, rule.egress = true, len(d.Spec.Egress) > 0
		}
		return []policyRule{rule}, true
	}
	var d struct {
		Rules []struct {
			EndpointSelector *labelSelector    `json:"endpointSelector"`
			Ingress          []json.RawMessage `json:"ingress"`
			IngressDeny      []json.RawMessage `json:"ingressDeny"`
			Egress           []json.RawMessage `json:"egress"`
			EgressDeny       []json.RawMessage `json:"egressDeny"`
			DefaultDeny      struct {
				Ingress *bool `json:"ingress"`
				Egress  *bool `json:"egress"`
			} `json:"enableDefaultDeny"`
		} `json:"rules"`
	}
	if json.Unmarshal(r.StatusJSON, &d) != nil || d.Rules == nil {
		return nil, false
	}
	out := []policyRule{}
	for _, x := range d.Rules {
		if x.EndpointSelector == nil {
			continue // 노드를 고르는 규칙(nodeSelector)은 Pod 와 상관없다
		}
		rule := policyRule{selector: *x.EndpointSelector, cilium: true,
			ingress: len(x.Ingress)+len(x.IngressDeny) > 0, egress: len(x.Egress)+len(x.EgressDeny) > 0}
		if v := x.DefaultDeny.Ingress; v != nil {
			rule.ingress = *v
		}
		if v := x.DefaultDeny.Egress; v != nil {
			rule.egress = *v
		}
		out = append(out, rule)
	}
	return out, true
}

type parsedPolicy struct {
	info  NetworkPolicyInfo
	rules []policyRule
}

// cover 는 Pod 하나에 걸리는 정책과 방향별 판단을 돌려준다. 걸린 정책에는 Pod 를 적어 둔다.
func cover(pod store.ResourceRow, facts podFacts, policies []*parsedPolicy) (ingress, egress string, hits []ResourceRef) {
	var in, out match
	raise := func(dst *match, on bool, m match) {
		if on && (m == matchYes || *dst == matchNo) {
			*dst = m
		}
	}
	for _, p := range policies {
		if p.info.Namespace != "" && p.info.Namespace != pod.Namespace {
			continue
		}
		if !p.info.Readable { // 무엇을 고르는지 모른다
			raise(&in, true, matchMaybe)
			raise(&out, true, matchMaybe)
			continue
		}
		hit := false
		for _, rule := range p.rules {
			lookup := facts.label
			if rule.cilium {
				lookup = facts.ciliumLabel(pod.Namespace)
			}
			m := selectorMatch(rule.selector, lookup)
			if m == matchNo {
				continue
			}
			hit = hit || m == matchYes
			raise(&in, rule.ingress, m)
			raise(&out, rule.egress, m)
		}
		if hit {
			p.info.Pods = append(p.info.Pods, pod.UID)
			hits = append(hits, p.info.ResourceRef)
		}
	}
	word := map[match]string{matchNo: coverNone, matchYes: coverCovered, matchMaybe: coverUnknown}
	return word[in], word[out], hits
}

// ── Pod 권한 설정 ─────────────────────────────────────────────────────────────

// baselineCaps 는 Pod Security Standards 의 baseline 이 더해도 된다고 보는 권한이다.
var baselineCaps = []string{"AUDIT_WRITE", "CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID", "KILL", "MKNOD", "NET_BIND_SERVICE",
	"SETFCAP", "SETGID", "SETPCAP", "SETUID", "SYS_CHROOT"}

// findings 는 Pod Security Standards 의 주요 항목에 비춰 본 것이다 (전부는 아니다: AppArmor, SELinux, sysctl, procMount 는 보지 않는다).
func (s *podSettings) findings() []Finding {
	out := []Finding{}
	for _, f := range []struct {
		on   bool
		code string
	}{{s.HostNetwork, "hostNetwork"}, {s.HostPID, "hostPID"}, {s.HostIPC, "hostIPC"}, {s.HostPath, "hostPath"}} {
		if f.on {
			out = append(out, Finding{Code: f.code, Severity: "high", Containers: []string{}})
		}
	}
	add := func(code, severity string, on func(i int) bool) {
		var names []string
		for i := range s.Containers {
			if on(i) {
				names = append(names, s.Containers[i].Name)
			}
		}
		if names != nil {
			out = append(out, Finding{Code: code, Severity: severity, Containers: names})
		}
	}
	capName := func(c string) string { return strings.TrimPrefix(strings.ToUpper(c), "CAP_") }
	add("privileged", "high", func(i int) bool { return s.Containers[i].Privileged })
	add("capabilities", "high", func(i int) bool {
		return slices.ContainsFunc(s.Containers[i].CapAdd, func(c string) bool { return !slices.Contains(baselineCaps, capName(c)) })
	})
	add("hostPort", "high", func(i int) bool { return s.Containers[i].HostPort })
	add("seccompUnconfined", "high", func(i int) bool { return s.Containers[i].Seccomp == "Unconfined" })
	add("mayRunAsRoot", "low", func(i int) bool {
		c := s.Containers[i]
		if c.RunAsUser != nil {
			return *c.RunAsUser == 0
		}
		return !c.RunAsNonRoot
	})
	add("nonRootNotDeclared", "low", func(i int) bool {
		c := s.Containers[i]
		return c.RunAsUser != nil && *c.RunAsUser != 0 && !c.RunAsNonRoot // restricted 는 runAsNonRoot 를 적어야 통과한다
	})
	add("capabilitiesAdded", "low", func(i int) bool {
		return slices.ContainsFunc(s.Containers[i].CapAdd, func(c string) bool {
			return slices.Contains(baselineCaps, capName(c)) && capName(c) != "NET_BIND_SERVICE"
		})
	})
	// privileged 면 아래 둘은 이미 뜻이 없다
	add("privilegeEscalation", "low", func(i int) bool { return !s.Containers[i].Privileged && !s.Containers[i].NoEscalation })
	add("capabilitiesNotDropped", "low", func(i int) bool {
		return !s.Containers[i].Privileged && !slices.ContainsFunc(s.Containers[i].CapDrop, func(c string) bool { return capName(c) == "ALL" })
	})
	add("noSeccomp", "low", func(i int) bool { return s.Containers[i].Seccomp == "" })
	return out
}

// ── 응답 ──────────────────────────────────────────────────────────────────────

const psaLabel = "pod-security.kubernetes.io/"

// 기본 워크로드 종류. 이 밖의 소유자는 오퍼레이터의 리소스다.
var builtinOwner = map[string]bool{"Deployment": true, "ReplicaSet": true, "StatefulSet": true, "DaemonSet": true, "Job": true, "CronJob": true}

// componentRole 은 노드 권한이 원래 필요한 구성 요소인지를 Pod 자신의 기록으로 가린다.
func (s *State) componentRole(r store.ResourceRow, f podFacts) string {
	for _, o := range r.OwnerRefs {
		if o.Kind == "DaemonSet" {
			return "node"
		}
	}
	for _, c := range f.Spec.Containers {
		if strings.Contains(c.Name, "csi") || c.Name == "node-driver-registrar" || strings.Contains(c.Image, "/sig-storage/") {
			return "storage"
		}
	}
	if r.Namespace == "kube-system" {
		return "system"
	}
	return ""
}

// markComponents 는 노드 에이전트나 저장소 드라이버가 있는 네임스페이스에서, 오퍼레이터의 리소스가 만든 Pod 도
// 그 구성 요소의 일부로 본다 (Longhorn 의 instance-manager 처럼 드라이버가 띄우는 Pod).
func markComponents(pods []PodSecurity) {
	has := map[string]bool{}
	for _, p := range pods {
		if p.Role == "node" || p.Role == "storage" {
			has[p.Pod.Namespace] = true
		}
	}
	for i := range pods {
		p := &pods[i]
		if p.Role == "" && has[p.Pod.Namespace] && (p.custom || p.Owner != nil && !builtinOwner[p.Owner.Kind]) {
			p.Role = "component"
		}
	}
}

// topOwner 는 최상위 소유자다. 소유자가 없으면 nil.
// static Pod 의 소유자인 Node 는 워크로드가 아니므로 뺀다 (kube-apiserver 가 노드 이름으로 보이게 된다).
func (s *State) topOwner(uid string) *ResourceRef {
	owners := s.Owners(uid)
	for i := len(owners) - 1; i >= 0; i-- {
		if owners[i].Kind != "Node" {
			return &owners[i].ResourceRef
		}
	}
	return nil
}

func refLess(a, b ResourceRef) bool {
	if a.Namespace != b.Namespace {
		return a.Namespace < b.Namespace
	}
	if a.Kind != b.Kind {
		return a.Kind < b.Kind
	}
	return a.Name < b.Name
}

// Security 는 namespace(nil 이면 전체)의 보안 상태를 만든다.
func (s *State) Security(namespace *string) Security {
	out := Security{At: s.At, Namespaces: []NamespacePSA{}, Pods: []PodSecurity{}, Policies: []NetworkPolicyInfo{}, Admission: []AdmissionPolicy{}, Results: []PolicyResult{}, Violations: []Violation{}}
	in := func(ns string) bool { return namespace == nil || *namespace == ns }

	var policies []*parsedPolicy
	counts := map[string]map[string]int{}
	for _, r := range s.security {
		switch r.Kind {
		case "NetworkPolicy", "CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy":
			out.Collected.NetworkPolicies = true
			rules, ok := policyRules(r)
			p := &parsedPolicy{info: NetworkPolicyInfo{ResourceRef: refOf(r), Pods: []string{}, Readable: ok, Detail: json.RawMessage("{}")}, rules: rules}
			if ok {
				p.info.Detail = policyDetail(r.StatusJSON)
			}
			policies = append(policies, p)
		case "ValidatingPolicy", "ImageValidatingPolicy", "NamespacedValidatingPolicy", "NamespacedImageValidatingPolicy", "ClusterPolicy", "Policy":
			if r.Namespace != "" && !in(r.Namespace) { // 네임스페이스 정책은 그 네임스페이스를 볼 때만
				continue
			}
			var d struct {
				Spec struct {
					Actions   []string `json:"validationActions"`
					Resources []string `json:"resources"`
				} `json:"spec"`
			}
			json.Unmarshal(r.StatusJSON, &d) //nolint:errcheck // 풀 수 없으면 이름만 보여 준다
			out.Admission = append(out.Admission, AdmissionPolicy{ResourceRef: refOf(r), Actions: append([]string{}, d.Spec.Actions...), Resources: append([]string{}, d.Spec.Resources...)})
		case "PolicyReport":
			out.Collected.Reports = true
			if in(r.Namespace) {
				out.ResultsOmitted += s.addReport(r, counts, &out.Violations)
			}
		}
	}
	sort.Slice(policies, func(i, j int) bool { return refLess(policies[i].info.ResourceRef, policies[j].info.ResourceRef) })
	sort.Slice(out.Admission, func(i, j int) bool { return refLess(out.Admission[i].ResourceRef, out.Admission[j].ResourceRef) })

	for _, r := range s.Rows {
		if r.Kind != "Pod" {
			continue
		}
		var facts podFacts
		readable := !r.Truncated && len(r.StatusJSON) > 0 && json.Unmarshal(r.StatusJSON, &facts) == nil
		set := facts.Spec.Security
		if readable && set != nil {
			out.Collected.PodSettings = true
		}
		if !in(r.Namespace) || facts.Status.Phase == "Succeeded" || facts.Status.Phase == "Failed" {
			continue // 끝난 Pod 는 통신도 실행도 하지 않는다
		}
		p := PodSecurity{Pod: refOf(r), Owner: s.topOwner(r.UID), Ingress: coverUnknown, Egress: coverUnknown, Policies: []ResourceRef{}, Findings: []Finding{}}
		p.Role = s.componentRole(r, facts)
		for _, o := range r.OwnerRefs {
			if o.Kind != "" && o.Kind != "Node" && !builtinOwner[o.Kind] {
				p.custom = true
			}
		}
		if readable && set != nil {
			p.Settings, p.Partial, p.Findings = true, set.Omitted > 0, set.findings()
		}
		switch {
		case p.Settings && set.HostNetwork:
			p.Ingress, p.Egress = coverExempt, coverExempt
		case p.Settings && out.Collected.NetworkPolicies:
			ingress, egress, hits := cover(r, facts, policies)
			p.Ingress, p.Egress = ingress, egress
			p.Policies = append(p.Policies, hits...)
		}
		out.Pods = append(out.Pods, p)
	}
	markComponents(out.Pods)
	for _, r := range s.Rows {
		if r.Kind != "Namespace" || !in(r.Name) {
			continue
		}
		var m struct {
			Meta struct {
				Labels map[string]string `json:"labels"`
			} `json:"meta"`
		}
		json.Unmarshal(r.StatusJSON, &m) //nolint:errcheck // 라벨을 모르면 걸린 기준이 없다고 본다
		l := m.Meta.Labels
		out.Namespaces = append(out.Namespaces, NamespacePSA{Name: r.Name, Enforce: l[psaLabel+"enforce"], Warn: l[psaLabel+"warn"], Audit: l[psaLabel+"audit"]})
	}
	sort.Slice(out.Namespaces, func(i, j int) bool { return out.Namespaces[i].Name < out.Namespaces[j].Name })
	sort.Slice(out.Pods, func(i, j int) bool { return refLess(out.Pods[i].Pod, out.Pods[j].Pod) })
	for _, p := range policies {
		if in(p.info.Namespace) || len(p.info.Pods) > 0 { // 클러스터 전체 정책은 이 네임스페이스의 Pod 를 고를 때만
			sort.Strings(p.info.Pods)
			out.Policies = append(out.Policies, p.info)
		}
	}
	for name, c := range counts {
		out.Results = append(out.Results, PolicyResult{Policy: name, Counts: c})
	}
	sort.Slice(out.Results, func(i, j int) bool { return out.Results[i].Policy < out.Results[j].Policy })
	sort.SliceStable(out.Violations, func(i, j int) bool {
		a, b := out.Violations[i], out.Violations[j]
		if a.Policy != b.Policy {
			return a.Policy < b.Policy
		}
		return refLess(a.Resource, b.Resource)
	})
	return out
}

// policyDetail 은 규칙만 남긴다 (라벨, 어노테이션, 만든 시각은 뺀다).
func policyDetail(raw json.RawMessage) json.RawMessage {
	var d struct {
		Spec  json.RawMessage `json:"spec,omitempty"`
		Rules json.RawMessage `json:"rules,omitempty"`
	}
	if json.Unmarshal(raw, &d) != nil {
		return json.RawMessage("{}")
	}
	b, err := json.Marshal(d)
	if err != nil {
		return json.RawMessage("{}")
	}
	return b
}

// addReport 는 보고서 하나의 결과를 더하고, 싣지 못한 결과 수를 돌려준다.
func (s *State) addReport(r store.ResourceRow, counts map[string]map[string]int, violations *[]Violation) int {
	var d struct {
		Scope   ResourceRef `json:"scope"`
		Omitted int         `json:"resultsOmitted"`
		Results []struct {
			Policy   string `json:"policy"`
			Rule     string `json:"rule"`
			Result   string `json:"result"`
			Severity string `json:"severity"`
		} `json:"results"`
	}
	if json.Unmarshal(r.StatusJSON, &d) != nil {
		return 0
	}
	if d.Scope.Namespace == "" {
		d.Scope.Namespace = r.Namespace
	}
	_, exists := s.byUID[d.Scope.UID]
	for _, x := range d.Results {
		if counts[x.Policy] == nil {
			counts[x.Policy] = map[string]int{}
		}
		counts[x.Policy][x.Result]++
		if x.Result == "pass" || x.Result == "skip" {
			continue
		}
		*violations = append(*violations, Violation{Policy: x.Policy, Rule: x.Rule, Result: x.Result, Severity: x.Severity,
			Resource: d.Scope, Exists: exists, Owner: s.topOwner(d.Scope.UID)})
	}
	return d.Omitted
}

func (s *Server) security(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	// 정책을 일부만 볼 수 있으면 보호된 Pod 가 "정책 없음" 으로 나온다. 틀린 답 대신 거절한다.
	scope := store.ScopeFrom(r.Context())
	if !scope.SeesAll(store.StateAction(at), append([]string{"Pod"}, store.SecurityGateKinds...)...) {
		return nil, &apiError{http.StatusForbidden, "forbidden", "보안 화면은 Pod와 모든 정책을 클러스터 전체에서 볼 수 있어야 열립니다"}
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	out := st.Security(parseNamespace(r))
	// 조건에 없는 Kyverno 정책은 하나씩 볼 수 있는지 본다
	out.Admission = slices.DeleteFunc(out.Admission, func(a AdmissionPolicy) bool {
		return !slices.Contains(store.SecurityGateKinds, a.Kind) && !scope.Sees(store.StateAction(at), a.Kind, a.Namespace, a.Name)
	})
	return out, nil
}
