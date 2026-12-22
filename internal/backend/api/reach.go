package api

import (
	"cmp"
	"encoding/json"
	"maps"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 통신 확인: 수집한 네트워크 정책으로 "여기서 저기로 보낼 수 있나" 를 계산한다. 실제로 요청을 보내지 않는다.
//
// 보내는 쪽의 나가는 정책과 받는 쪽의 들어오는 정책이 모두 허용해야 통한다. 확실하지 않으면(잘린 정책, 해석하지 않는
// 조건, 수집하지 않는 라벨) 통한다거나 막힌다고 하지 않고 unknown 이다. 상대가 듣고 있는지, 방화벽, 서비스 메시의
// 규칙은 보지 않는다.

const (
	reachAllow   = "allow"
	reachLimited = "limited" // 정해진 포트만
	reachDeny    = "deny"
	reachMixed   = "mixed" // 같은 워크로드의 Pod 마다 다르다 (배포 중이거나 일부만 격리)
	reachUnknown = "unknown"
)

// ReachWorkload 는 통신을 확인할 수 있는 워크로드와 방향별 정책 적용 여부다.
type ReachWorkload struct {
	Target  ResourceRef `json:"target"`
	Pods    int         `json:"pods"`
	Ingress string      `json:"ingress"`
	Egress  string      `json:"egress"`
	// Labels 는 모든 Pod 가 같이 가진 라벨이다 (배포마다 바뀌는 것은 뺀다). 이 워크로드만 고르는 정책을 만들 때 쓴다.
	Labels map[string]string `json:"labels"`
	// Networks 는 Pod 가 Multus 로 더 붙은 보조 네트워크다 ("shop/macvlan (net1)"). 이 계산은 주 네트워크만 본다.
	Networks []string `json:"networks,omitempty"`
}

// ReachPeer 는 고른 워크로드와 상대 하나 사이의 한 방향이다.
type ReachPeer struct {
	Target  ResourceRef `json:"target"`
	Pods    int         `json:"pods"`
	Verdict string      `json:"verdict"`
	Ports   []string    `json:"ports"` // limited 일 때 통하는 포트
	Except  []string    `json:"except"`
	// Blocked 는 막은 쪽이다: egress(보내는 쪽), ingress(받는 쪽), both. 막히지 않았으면 비어 있다.
	Blocked string `json:"blocked"`
}

// ReachOutside 는 클러스터 밖과의 한 방향이다.
type ReachOutside struct {
	Verdict string              `json:"verdict"`
	Items   []ReachOutsideEntry `json:"items"` // limited 일 때 허용된 곳
}

// ReachOutsideEntry 는 정책이 허용한 클러스터 밖의 주소다.
type ReachOutsideEntry struct {
	Address string   `json:"address"`
	Ports   []string `json:"ports"` // 비어 있으면 모든 포트
}

// ReachMap 은 워크로드 목록과, 고른 워크로드가 주고받을 수 있는 상대다.
type ReachMap struct {
	At        time.Time `json:"at"`
	Collected bool      `json:"collected"` // false: 정책이 없거나 아직 수집되지 않았다
	Cilium    bool      `json:"cilium"`    // 도메인으로 허용하는 정책을 쓸 수 있다
	// 정책을 실제로 지키는 것. 없으면 아래 결과는 정책 설정으로 계산한 것일 뿐이다.
	Enforcement ReachEnforcement `json:"enforcement"`
	// Unenforced 는 지키는 것이 모르는 정책이라 계산에서 뺀 것이다 (예: Cilium 만 있는 클러스터의 AdminNetworkPolicy).
	Unenforced []ResourceRef   `json:"unenforced"`
	Workloads  []ReachWorkload `json:"workloads"`
	Subject    *ReachWorkload  `json:"subject"`
	In         []ReachPeer     `json:"in"`
	Out        []ReachPeer     `json:"out"`
	OutsideIn  *ReachOutside   `json:"outsideIn"`
	OutsideOut *ReachOutside   `json:"outsideOut"`
}

// ReachStep 은 요청이 지나는 관문 하나다.
type ReachStep struct {
	Kind     string        `json:"kind"` // dns, egress, service, ingress
	Verdict  string        `json:"verdict"`
	Reason   string        `json:"reason"`
	Policies []ResourceRef `json:"policies"`
	Ports    []string      `json:"ports"`
	Except   []string      `json:"except"`
	L7       []string      `json:"l7"` // 허용하지만 HTTP 등의 내용으로 더 제한하는 규칙의 종류
	// Tier 는 결과를 정한 층이다: admin(AdminNetworkPolicy), baseline(BaselineAdminNetworkPolicy). NetworkPolicy·Cilium 정책이면 비어 있다.
	Tier string `json:"tier,omitempty"`
	Rule string `json:"rule,omitempty"` // 관리자 층에서 결과를 정한 규칙의 이름
}

// ReachTo 는 받는 곳이다.
type ReachTo struct {
	Kind   string       `json:"kind"` // workload, service, ip, name
	Target *ResourceRef `json:"target"`
	Host   string       `json:"host"`
	Pods   int          `json:"pods"`
}

// ReachCheck 는 한 곳에서 한 곳으로 보내는 요청의 판정이다.
type ReachCheck struct {
	At         time.Time   `json:"at"`
	From       ResourceRef `json:"from"`
	To         ReachTo     `json:"to"`
	Port       int         `json:"port"`       // 0: 정하지 않음
	TargetPort string      `json:"targetPort"` // Service 가 Pod 로 넘기는 포트
	Protocol   string      `json:"protocol"`
	Verdict    string      `json:"verdict"`
	Steps      []ReachStep `json:"steps"`
}

// ── 포트 ─────────────────────────────────────────────────────────────────────

// portSpec 은 포트 조건이다. proto 가 비면 모든 프로토콜, lo 가 0 이고 name 이 비면 모든 포트.
type portSpec struct {
	proto  string
	lo, hi int
	name   string
}

func (p portSpec) String() string {
	out := cmp.Or(p.name, "*")
	if p.lo > 0 {
		out = strconv.Itoa(p.lo)
		if p.hi > p.lo {
			out += "-" + strconv.Itoa(p.hi)
		}
	}
	if p.proto != "" {
		out += "/" + p.proto
	}
	return out
}

func portStrings(ps []portSpec) []string {
	out := []string{}
	for _, p := range ps {
		if s := p.String(); !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

func parsePort(raw json.RawMessage, end int, proto, fallback string) portSpec {
	p := portSpec{proto: strings.ToUpper(cmp.Or(proto, fallback))}
	if p.proto == "ANY" {
		p.proto = ""
	}
	s := strings.Trim(string(raw), `"`)
	if s == "" || s == "null" {
		return p
	}
	if n, err := strconv.Atoi(s); err == nil {
		p.lo, p.hi = n, max(n, end)
		return p
	}
	p.name = s
	return p
}

// resolve 는 이름으로 적은 포트를 받는 Pod 의 컨테이너 포트로 바꾼다. 알 수 없으면 이름을 남긴다.
func (p portSpec) resolve(dst *reachPod) (portSpec, bool) {
	if p.name == "" || dst == nil || len(dst.ports) == 0 {
		return p, true
	}
	for _, c := range dst.ports {
		if c.name == p.name && (p.proto == "" || c.proto == p.proto) {
			return portSpec{proto: c.proto, lo: c.lo, hi: c.lo}, true
		}
	}
	return p, false // 받는 Pod 에 그런 이름의 포트가 없다
}

// covers 는 이 조건이 정해진 포트 하나를 담는지다.
func (p portSpec) covers(want portSpec) match {
	switch {
	case p.proto != "" && p.proto != want.proto:
		return matchNo
	case p.name != "" || want.name != "":
		if p.name == want.name {
			return matchYes
		}
		return matchMaybe
	case p.lo == 0 || p.lo <= want.lo && want.lo <= max(p.hi, p.lo):
		return matchYes
	}
	return matchNo
}

// intersect 는 두 쪽이 모두 허용한 포트다.
func intersect(a, b []portSpec) []portSpec {
	var out []portSpec
	for _, x := range a {
		for _, y := range b {
			if x.proto != "" && y.proto != "" && x.proto != y.proto {
				continue
			}
			z := portSpec{proto: cmp.Or(x.proto, y.proto)}
			switch {
			case x.name != "" || y.name != "":
				if x.name != "" && y.name != "" && x.name != y.name {
					continue
				}
				z.name = cmp.Or(x.name, y.name)
			case x.lo == 0:
				z.lo, z.hi = y.lo, y.hi
			case y.lo == 0:
				z.lo, z.hi = x.lo, x.hi
			default:
				z.lo, z.hi = max(x.lo, y.lo), min(max(x.hi, x.lo), max(y.hi, y.lo))
				if z.lo > z.hi {
					continue
				}
			}
			out = append(out, z)
		}
	}
	return out
}

// ── 정책의 규칙 ───────────────────────────────────────────────────────────────

type cidrBlock struct {
	CIDR   string   `json:"cidr"`
	Except []string `json:"except"`
}

func (b cidrBlock) contains(ip netip.Addr) match {
	p, err := netip.ParsePrefix(b.CIDR)
	if err != nil {
		if a, err := netip.ParseAddr(b.CIDR); err == nil { // Cilium 은 주소 하나도 받는다
			return yesNo(a == ip)
		}
		return matchMaybe // CIDR 묶음을 이름으로 가리킨 것
	}
	if !p.Contains(ip) {
		return matchNo
	}
	for _, e := range b.Except {
		if x, err := netip.ParsePrefix(e); err == nil && x.Contains(ip) {
			return matchNo
		}
	}
	return matchYes
}

func yesNo(ok bool) match {
	if ok {
		return matchYes
	}
	return matchNo
}

type k8sPeer struct {
	PodSelector       *labelSelector `json:"podSelector"`
	NamespaceSelector *labelSelector `json:"namespaceSelector"`
	IPBlock           *cidrBlock     `json:"ipBlock"`
}

type fqdnRule struct {
	MatchName    string `json:"matchName"`
	MatchPattern string `json:"matchPattern"`
}

// peerRule 은 규칙 한 줄이다: 어떤 상대와 어떤 포트.
type peerRule struct {
	any       bool // 상대를 정하지 않음: 모든 곳
	k8s       []k8sPeer
	endpoints []labelSelector
	entities  []string
	cidrs     []cidrBlock
	fqdns     []fqdnRule
	uncertain bool // 해석하지 않는 조건이 있다 (서비스, 노드, 그룹 등)

	ports    []portSpec
	allPorts bool
	l7       []string
}

type reachRule struct {
	policyRule
	ref                                ResourceRef
	allowIn, denyIn, allowOut, denyOut []peerRule
}

type rawCiliumEntry struct {
	FromEndpoints *[]labelSelector `json:"fromEndpoints"`
	ToEndpoints   *[]labelSelector `json:"toEndpoints"`
	FromEntities  *[]string        `json:"fromEntities"`
	ToEntities    *[]string        `json:"toEntities"`
	FromCIDR      *[]string        `json:"fromCIDR"`
	ToCIDR        *[]string        `json:"toCIDR"`
	FromCIDRSet   *[]cidrBlock     `json:"fromCIDRSet"`
	ToCIDRSet     *[]cidrBlock     `json:"toCIDRSet"`
	ToFQDNs       *[]fqdnRule      `json:"toFQDNs"`
	ToServices    json.RawMessage  `json:"toServices"`
	FromNodes     json.RawMessage  `json:"fromNodes"`
	ToNodes       json.RawMessage  `json:"toNodes"`
	ICMPs         json.RawMessage  `json:"icmps"`
	Other         []string         `json:"other"`
	ToPorts       []struct {
		Ports []struct {
			Port     json.RawMessage `json:"port"`
			EndPort  int             `json:"endPort"`
			Protocol string          `json:"protocol"`
		} `json:"ports"`
		L7 []string `json:"l7"`
	} `json:"toPorts"`
}

func first[T any](a, b *[]T) (list []T, set bool) {
	if a != nil {
		return *a, true
	}
	if b != nil {
		return *b, true
	}
	return nil, false
}

func (e rawCiliumEntry) rule() (peerRule, bool) {
	var out peerRule
	var limited, set bool
	out.endpoints, set = first(e.FromEndpoints, e.ToEndpoints)
	limited = limited || set
	out.entities, set = first(e.FromEntities, e.ToEntities)
	limited = limited || set
	cidrs, set := first(e.FromCIDR, e.ToCIDR)
	limited = limited || set
	for _, c := range cidrs {
		out.cidrs = append(out.cidrs, cidrBlock{CIDR: c})
	}
	sets, set := first(e.FromCIDRSet, e.ToCIDRSet)
	limited = limited || set
	out.cidrs = append(out.cidrs, sets...)
	if e.ToFQDNs != nil {
		out.fqdns, limited = *e.ToFQDNs, true
	}
	if len(e.ToServices)+len(e.FromNodes)+len(e.ToNodes) > 0 {
		out.uncertain, limited = true, true
	}
	if len(e.Other) > 0 {
		out.uncertain = true
	}
	out.any = !limited && !out.uncertain
	if len(e.ToPorts) == 0 {
		if len(e.ICMPs) > 0 {
			return out, false // ICMP 만 다루는 규칙: TCP 와 UDP 에는 걸리지 않는다
		}
		out.allPorts = true
	}
	for _, tp := range e.ToPorts {
		if len(tp.Ports) == 0 {
			out.allPorts = true
		}
		for _, p := range tp.Ports {
			out.ports = append(out.ports, parsePort(p.Port, p.EndPort, p.Protocol, ""))
		}
		out.l7 = append(out.l7, tp.L7...)
	}
	return out, true
}

// reachRules 는 정책의 규칙을 상대와 포트까지 푼다. 읽을 수 없으면 false.
func reachRules(r store.ResourceRow) ([]reachRule, bool) {
	base, ok := policyRules(r)
	if !ok {
		return nil, false
	}
	out := make([]reachRule, len(base))
	for i, b := range base {
		out[i] = reachRule{policyRule: b, ref: refOf(r)}
	}
	if r.Kind == "NetworkPolicy" {
		type entry struct {
			From  []k8sPeer `json:"from"`
			To    []k8sPeer `json:"to"`
			Ports []struct {
				Port     json.RawMessage `json:"port"`
				EndPort  int             `json:"endPort"`
				Protocol string          `json:"protocol"`
			} `json:"ports"`
		}
		var d struct {
			Spec struct {
				Ingress []entry `json:"ingress"`
				Egress  []entry `json:"egress"`
			} `json:"spec"`
		}
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			return nil, false
		}
		conv := func(list []entry) []peerRule {
			var rules []peerRule
			for _, e := range list {
				peers := append(e.From, e.To...)
				p := peerRule{any: len(peers) == 0, k8s: peers, allPorts: len(e.Ports) == 0}
				for _, x := range e.Ports {
					p.ports = append(p.ports, parsePort(x.Port, x.EndPort, x.Protocol, "TCP"))
				}
				rules = append(rules, p)
			}
			return rules
		}
		out[0].allowIn, out[0].allowOut = conv(d.Spec.Ingress), conv(d.Spec.Egress)
		return out, true
	}
	var d struct {
		Rules []struct {
			EndpointSelector json.RawMessage  `json:"endpointSelector"`
			Ingress          []rawCiliumEntry `json:"ingress"`
			IngressDeny      []rawCiliumEntry `json:"ingressDeny"`
			Egress           []rawCiliumEntry `json:"egress"`
			EgressDeny       []rawCiliumEntry `json:"egressDeny"`
		} `json:"rules"`
	}
	if json.Unmarshal(r.StatusJSON, &d) != nil {
		return nil, false
	}
	conv := func(list []rawCiliumEntry) []peerRule {
		var rules []peerRule
		for _, e := range list {
			if p, ok := e.rule(); ok {
				rules = append(rules, p)
			}
		}
		return rules
	}
	i := 0
	for _, x := range d.Rules {
		if len(x.EndpointSelector) == 0 || string(x.EndpointSelector) == "null" {
			continue // policyRules 와 같은 것을 건너뛴다
		}
		out[i].allowIn, out[i].denyIn = conv(x.Ingress), conv(x.IngressDeny)
		out[i].allowOut, out[i].denyOut = conv(x.Egress), conv(x.EgressDeny)
		i++
	}
	return out, true
}

// ── 상대 맞추기 ───────────────────────────────────────────────────────────────

type reachPod struct {
	row      store.ResourceRow
	facts    podFacts
	ip       netip.Addr
	ports    []portSpec
	settings bool
	host     bool     // hostNetwork
	networks []string // Multus 보조 네트워크
	mesh     string   // Istio 메시: sidecar, ambient
}

// reachPeer 는 상대다: Pod, 클러스터 밖의 주소, 이름 가운데 하나.
type reachPeer struct {
	pod  *reachPod
	ip   netip.Addr
	name string
}

type reachModel struct {
	selected  map[selectKey]selectHit
	state     *State
	rules     []reachRule
	unread    []store.ResourceRow // 내용이 잘린 정책
	nsLabels  map[string]map[string]string
	pods      []*reachPod
	collected bool
	cilium    bool

	admin, baseline []adminPolicy       // 계산 순서대로
	unenforced      []store.ResourceRow // 지키는 것이 모르는 정책
	calicoTiers     []calicoTier        // Calico 정책이 있을 때만. 계산 순서대로
	antreaTop       []antreaPolicy      // Baseline 앞의 Antrea 정책. 계산 순서대로
	antreaBase      []antreaPolicy      // Baseline 계층
	authz           []meshAuthz         // Istio AuthorizationPolicy
	peerAuth        []meshPeerAuth      // Istio PeerAuthentication
	meshUnread      []store.ResourceRow // 내용을 읽지 못한 Istio 정책
}

func (m *reachModel) nsLabel(ns, key string) (string, bool, bool) {
	if key == "kubernetes.io/metadata.name" {
		return ns, true, true
	}
	labels, known := m.nsLabels[ns]
	v, ok := labels[key]
	return v, ok, ok || known && len(labels) < maxLabels
}

const ciliumNSLabels = "io.cilium.k8s.namespace.labels."

func (m *reachModel) ciliumLookup(p *reachPod) func(string) (string, bool, bool) {
	plain := p.facts.ciliumLabel(p.row.Namespace)
	return func(key string) (string, bool, bool) {
		bare := strings.TrimPrefix(strings.TrimPrefix(key, "k8s:"), "any:")
		if rest, ok := strings.CutPrefix(bare, ciliumNSLabels); ok {
			return m.nsLabel(p.row.Namespace, rest)
		}
		return plain(key)
	}
}

func selectorKeys(sel labelSelector) []string {
	var out []string
	for k := range sel.MatchLabels {
		out = append(out, k)
	}
	for _, e := range sel.MatchExpressions {
		out = append(out, e.Key)
	}
	return out
}

func better(a, b match) match {
	if a == matchYes || b == matchYes {
		return matchYes
	}
	return max(a, b)
}

func both(a, b match) match {
	if a == matchNo || b == matchNo {
		return matchNo
	}
	if a == matchYes && b == matchYes {
		return matchYes
	}
	return matchMaybe
}

// matches 는 규칙 한 줄의 상대 조건에 맞는지 본다.
func (m *reachModel) matches(policy ResourceRef, r peerRule, peer reachPeer) match {
	if r.any {
		return matchYes
	}
	out := matchNo
	if r.uncertain {
		out = matchMaybe
	}
	for _, p := range r.k8s {
		out = better(out, m.matchK8s(policy.Namespace, p, peer))
	}
	for _, sel := range r.endpoints {
		out = better(out, m.matchEndpoint(policy, sel, peer))
	}
	for _, e := range r.entities {
		out = better(out, matchEntity(e, peer))
	}
	for _, c := range r.cidrs {
		switch {
		case peer.pod != nil: // Cilium 은 관리하는 Pod 를 주소로 고르지 않는다. 노드의 주소는 설정에 따라 다르다
			if peer.pod.host && peer.pod.ip.IsValid() && c.contains(peer.pod.ip) != matchNo {
				out = better(out, matchMaybe)
			}
		case peer.ip.IsValid():
			out = better(out, c.contains(peer.ip))
		default:
			out = better(out, nameInCIDR(c))
		}
	}
	for _, f := range r.fqdns {
		switch {
		case peer.name != "":
			out = better(out, yesNo(f.matches(peer.name)))
		case peer.ip.IsValid():
			out = better(out, matchMaybe) // 어느 이름의 주소인지 모른다
		}
	}
	return out
}

// nameInCIDR: 이름이 어느 주소가 될지 모르므로 모든 주소를 담을 때만 확실하다. 주소 하나만 적은 규칙은 이름으로 부르는 곳이 아니라고
// 본다. 모른다고 하면 IP 하나를 허용한 것만으로 모든 도메인의 답이 없어진다.
func nameInCIDR(c cidrBlock) match {
	if (c.CIDR == "0.0.0.0/0" || c.CIDR == "::/0") && len(c.Except) == 0 {
		return matchYes
	}
	if p, err := netip.ParsePrefix(c.CIDR); err == nil && p.IsSingleIP() {
		return matchNo
	}
	return matchMaybe
}

func (m *reachModel) matchK8s(ns string, p k8sPeer, peer reachPeer) match {
	if p.IPBlock != nil {
		switch {
		case peer.pod == nil && !peer.ip.IsValid():
			return nameInCIDR(*p.IPBlock)
		case peer.pod == nil:
			return p.IPBlock.contains(peer.ip)
		case !peer.pod.ip.IsValid():
			return matchMaybe
		case p.IPBlock.contains(peer.pod.ip) == matchNo, m.cilium && !peer.pod.host:
			return matchNo
		}
		return matchMaybe // Pod 의 주소에 ipBlock 을 적용하는지는 CNI 마다 다르다
	}
	if peer.pod == nil || peer.pod.host { // hostNetwork Pod 의 통신은 노드의 통신이라 라벨로 고르지 않는다
		return matchNo
	}
	out := matchYes
	if p.NamespaceSelector != nil {
		out = selectorMatch(*p.NamespaceSelector, func(k string) (string, bool, bool) { return m.nsLabel(peer.pod.row.Namespace, k) })
	} else if peer.pod.row.Namespace != ns {
		return matchNo
	}
	if p.PodSelector != nil {
		out = both(out, selectorMatch(*p.PodSelector, peer.pod.facts.label))
	}
	return out
}

func (m *reachModel) matchEndpoint(policy ResourceRef, sel labelSelector, peer reachPeer) match {
	if peer.pod == nil || peer.pod.host {
		return matchNo
	}
	scoped := slices.ContainsFunc(selectorKeys(sel), func(k string) bool {
		return strings.Contains(k, "io.kubernetes.pod.namespace") || strings.Contains(k, "io.cilium.k8s.namespace.")
	})
	if policy.Namespace != "" && !scoped && peer.pod.row.Namespace != policy.Namespace {
		return matchNo
	}
	return selectorMatch(sel, m.ciliumLookup(peer.pod))
}

func matchEntity(entity string, peer reachPeer) match {
	switch entity {
	case "all":
		return matchYes
	case "world", "world-ipv4", "world-ipv6":
		if peer.pod != nil {
			return matchNo
		}
		if v6 := entity == "world-ipv6"; entity != "world" {
			if !peer.ip.IsValid() {
				return matchMaybe
			}
			return yesNo(peer.ip.Is6() == v6)
		}
		return matchYes
	case "cluster":
		return yesNo(peer.pod != nil)
	case "host", "remote-node":
		if peer.pod != nil && peer.pod.host || peer.ip.IsValid() && peer.ip.IsPrivate() {
			return matchMaybe // 같은 노드인지, 노드의 주소인지에 따라 다르다
		}
		return matchNo
	case "kube-apiserver":
		if peer.pod != nil && !peer.pod.host || peer.name != "" {
			return matchNo
		}
		return matchMaybe
	case "none", "init", "health", "unmanaged":
		return matchNo
	}
	return matchMaybe
}

// matches 는 Cilium 의 이름 규칙이다. * 는 점을 넘지 않고, 앞에 오는 **. 는 여러 단계를 담는다.
func (f fqdnRule) matches(name string) bool {
	name = strings.TrimSuffix(strings.ToLower(name), ".")
	if f.MatchName != "" && strings.TrimSuffix(strings.ToLower(f.MatchName), ".") == name {
		return true
	}
	pattern := strings.TrimSuffix(strings.ToLower(f.MatchPattern), ".")
	if pattern == "" {
		return false
	}
	if pattern == "*" {
		return true
	}
	expr := regexp.QuoteMeta(pattern)
	expr = strings.ReplaceAll(expr, `\*\*\.`, `([-a-z0-9_]+\.)+`)
	expr = strings.ReplaceAll(expr, `\*`, `[-a-z0-9_]*`)
	re, err := regexp.Compile("^" + expr + "$")
	return err == nil && re.MatchString(name)
}

// ── 한쪽의 판정 ───────────────────────────────────────────────────────────────

type sideResult struct {
	verdict  string
	reason   string // no_policy, allowed, not_listed, denied, host_network, unclear
	policies []ResourceRef
	ports    []portSpec
	except   []portSpec
	l7       []string
	tier     string // 결과를 정한 관리자 층. NetworkPolicy 층이면 비어 있다
	rule     string
}

func addRef(list []ResourceRef, r ResourceRef) []ResourceRef {
	if slices.ContainsFunc(list, func(x ResourceRef) bool { return x.UID == r.UID }) {
		return list
	}
	return append(list, r)
}

type selectKey struct {
	pod     *reachPod
	ingress bool
}

type selectHit struct {
	rules      []reachRule
	sure       []bool
	restricted match
}

// selecting 은 Pod 에 걸리는 규칙과 그 방향이 기본 차단인지다. 모든 쌍을 볼 때 같은 것을 거듭 계산하지 않게 기억한다.
func (m *reachModel) selecting(p *reachPod, ingress bool) ([]reachRule, []bool, match) {
	key := selectKey{p, ingress}
	hit, ok := m.selected[key]
	if !ok {
		hit.rules, hit.sure, hit.restricted = m.selectRules(p, ingress)
		if m.selected == nil {
			m.selected = map[selectKey]selectHit{}
		}
		m.selected[key] = hit
	}
	return hit.rules, hit.sure, hit.restricted
}

// selectRules 는 Pod 에 걸리는 규칙과, 그 방향이 기본 차단인지다.
func (m *reachModel) selectRules(p *reachPod, ingress bool) (rules []reachRule, sure []bool, restricted match) {
	for _, r := range m.rules {
		if r.ref.Namespace != "" && r.ref.Namespace != p.row.Namespace {
			continue
		}
		lookup := p.facts.label
		if r.cilium {
			lookup = m.ciliumLookup(p)
		}
		hit := selectorMatch(r.selector, lookup)
		if hit == matchNo {
			continue
		}
		rules, sure = append(rules, r), append(sure, hit == matchYes)
		if ingress && r.ingress || !ingress && r.egress {
			restricted = better(restricted, hit)
		}
	}
	for _, r := range m.unread {
		if r.Namespace == "" || r.Namespace == p.row.Namespace {
			restricted = better(restricted, matchMaybe)
		}
	}
	return rules, sure, restricted
}

func (m *reachModel) coverage(p *reachPod, ingress bool) string {
	if p.host {
		return coverExempt
	}
	if !p.settings || !m.collected {
		return coverUnknown
	}
	_, _, restricted := m.selecting(p, ingress)
	return map[match]string{matchNo: coverNone, matchYes: coverCovered, matchMaybe: coverUnknown}[restricted]
}

// side 는 p 의 한 방향 정책이 상대와의 통신을 허용하는지다. port 가 nil 이면 통하는 포트를 모은다. dst 는 받는 Pod.
func (m *reachModel) side(p *reachPod, ingress bool, peer reachPeer, port *portSpec, dst *reachPod) sideResult {
	if p.host {
		return sideResult{verdict: reachAllow, reason: "host_network"}
	}
	if !p.settings || !m.collected {
		return sideResult{verdict: reachUnknown, reason: "unclear"}
	}
	inner := func() sideResult {
		if len(m.calicoTiers) > 0 {
			return m.calicoSide(p, ingress, peer, port, dst)
		}
		return m.policySide(p, ingress, peer, port, dst)
	}
	if len(m.antreaTop)+len(m.antreaBase) > 0 {
		npLayer := inner
		inner = func() sideResult { return m.antreaSide(p, ingress, peer, port, dst, npLayer) }
	}
	res := m.withAdmin(p, ingress, peer, port, dst, inner)
	if ingress {
		res = m.meshSide(p, peer, port, res)
	}
	return res
}

// policySide 는 NetworkPolicy·Cilium 정책 층의 판정이다.
func (m *reachModel) policySide(p *reachPod, ingress bool, peer reachPeer, port *portSpec, dst *reachPod) sideResult {
	rules, sure, restricted := m.selecting(p, ingress)
	var allowed, maybe, denied, maybeDenied bool
	var res sideResult
	var allowing, limiting, denying []ResourceRef
	scan := func(list []peerRule, certain bool, ref ResourceRef, deny bool) {
		for _, r := range list {
			hit := m.matches(ref, r, peer)
			if hit == matchNo {
				continue
			}
			if !certain {
				hit = matchMaybe
			}
			full := r.allPorts
			var some []portSpec
			if !full {
				covered := matchNo
				for _, spec := range r.ports {
					s, ok := spec.resolve(dst)
					if !ok {
						continue
					}
					if port != nil {
						covered = better(covered, s.covers(*port))
					} else if s.lo == 0 && s.name == "" && s.proto == "" {
						full = true
					} else {
						some = append(some, s)
					}
				}
				if port != nil {
					if hit = both(hit, covered); hit == matchNo {
						continue
					}
					full = true
				} else if !full && len(some) == 0 {
					continue
				}
			}
			switch {
			case deny && hit == matchYes && full:
				denied = true
				denying = addRef(denying, ref)
			case deny && hit == matchYes:
				res.except = append(res.except, some...)
				denying = addRef(denying, ref)
			case deny:
				maybeDenied = true
			case hit == matchYes && full:
				allowed = true
				allowing = addRef(allowing, ref)
				res.l7 = append(res.l7, r.l7...)
			case hit == matchYes:
				res.ports = append(res.ports, some...)
				allowing = addRef(allowing, ref)
				res.l7 = append(res.l7, r.l7...)
			default:
				maybe = true
			}
		}
	}
	for i, r := range rules {
		allow, deny := r.allowOut, r.denyOut
		if ingress {
			allow, deny = r.allowIn, r.denyIn
		}
		scan(allow, sure[i], r.ref, false)
		scan(deny, sure[i], r.ref, true)
		if sure[i] && (ingress && r.ingress || !ingress && r.egress) {
			limiting = addRef(limiting, r.ref)
		}
	}
	slices.Sort(res.l7)
	res.l7 = slices.Compact(res.l7)
	switch {
	case denied:
		return sideResult{verdict: reachDeny, reason: "denied", policies: denying}
	case maybeDenied:
		return sideResult{verdict: reachUnknown, reason: "unclear", policies: limiting}
	case allowed || restricted == matchNo:
		res.ports, res.policies = nil, allowing
		res.verdict, res.reason = reachAllow, "allowed"
		if restricted == matchNo {
			res.reason, res.policies, res.l7 = "no_policy", nil, nil
		}
		if len(res.except) > 0 {
			res.verdict, res.reason, res.policies = reachLimited, "allowed", append(res.policies, denying...)
		}
		return res
	case restricted == matchMaybe || maybe:
		return sideResult{verdict: reachUnknown, reason: "unclear", policies: limiting}
	case len(res.ports) > 0:
		res.verdict, res.reason, res.policies = reachLimited, "allowed", allowing
		return res
	case ingress && peer.pod != nil && peer.pod.host: // 같은 노드에서 오는 통신은 정책과 상관없이 통한다
		return sideResult{verdict: reachUnknown, reason: "unclear", policies: limiting}
	}
	return sideResult{verdict: reachDeny, reason: "not_listed", policies: limiting}
}

type pairResult struct {
	verdict       string
	blocked       string
	ports, except []portSpec
	out, in       sideResult
}

// between 은 Pod 에서 Pod 로 가는 통신이다.
func (m *reachModel) between(from, to *reachPod, port *portSpec) pairResult {
	res := pairResult{out: m.side(from, false, reachPeer{pod: to}, port, to), in: m.side(to, true, reachPeer{pod: from}, port, to)}
	o, i := res.out, res.in
	switch {
	case o.verdict == reachDeny && i.verdict == reachDeny:
		res.verdict, res.blocked = reachDeny, "both"
	case o.verdict == reachDeny:
		res.verdict, res.blocked = reachDeny, "egress"
	case i.verdict == reachDeny:
		res.verdict, res.blocked = reachDeny, "ingress"
	case o.verdict == reachUnknown || i.verdict == reachUnknown:
		res.verdict = reachUnknown
	default:
		res.verdict = reachAllow
		res.except = append(slices.Clone(o.except), i.except...)
		switch {
		case len(o.ports) > 0 && len(i.ports) > 0:
			if res.ports = intersect(o.ports, i.ports); len(res.ports) == 0 { // 두 쪽이 허용한 포트가 겹치지 않는다
				res.verdict, res.blocked, res.except = reachDeny, "both", nil
				return res
			}
		case len(o.ports) > 0:
			res.ports = o.ports
		default:
			res.ports = i.ports
		}
		if len(res.ports)+len(res.except) > 0 {
			res.verdict = reachLimited
		}
	}
	return res
}

// ── 워크로드 ──────────────────────────────────────────────────────────────────

type reachGroup struct {
	target   ResourceRef
	pods     []*reachPod
	variants []*reachPod // 정책이 다르게 볼 수 있는 Pod 만 하나씩
}

var volatileLabels = []string{"pod-template-hash", "controller-revision-hash", "pod-template-generation", "statefulset.kubernetes.io/pod-name", "apps.kubernetes.io/pod-index", "controller-uid", "batch.kubernetes.io/controller-uid", "job-name", "batch.kubernetes.io/job-name"}

func (m *reachModel) variantKey(p *reachPod) string {
	labels := map[string]string{}
	for k, v := range p.facts.Meta.Labels {
		if !slices.Contains(volatileLabels, k) {
			labels[k] = v
		}
	}
	b, _ := json.Marshal([]any{labels, p.host, p.settings, len(p.ports)}) //nolint:errcheck // 문자열 맵이라 실패하지 않는다
	return string(b)
}

func newReachModel(s *State) *reachModel {
	m := &reachModel{state: s, nsLabels: map[string]map[string]string{}}
	enf := enforcement(s)
	var calico []calicoPolicy
	var tiers, antreaTiers, antrea []store.ResourceRow
	for _, r := range s.security {
		switch r.Kind {
		case "Tier.crd.antrea.io":
			antreaTiers = append(antreaTiers, r)
		case "ClusterNetworkPolicy.crd.antrea.io", "NetworkPolicy.crd.antrea.io":
			if !enf.knows("Antrea 정책") {
				m.unenforced = append(m.unenforced, r)
				continue
			}
			m.collected = true
			antrea = append(antrea, r)
		case "Tier.crd.projectcalico.org":
			tiers = append(tiers, r)
		case "NetworkPolicy.crd.projectcalico.org", "GlobalNetworkPolicy.crd.projectcalico.org":
			if !enf.knows("Calico 정책") {
				m.unenforced = append(m.unenforced, r)
				continue
			}
			m.collected = true
			switch p, ok, skip := calicoPolicyOf(r); {
			case skip:
			case ok:
				calico = append(calico, p)
			default:
				m.unread = append(m.unread, r)
			}
		case "AdminNetworkPolicy", "BaselineAdminNetworkPolicy":
			if !enf.knows(r.Kind) {
				m.unenforced = append(m.unenforced, r)
				continue
			}
			m.collected = true
			p, ok := adminPolicyOf(r)
			switch {
			case !ok:
				m.unread = append(m.unread, r)
			case p.tier == tierAdmin:
				m.admin = append(m.admin, p)
			default:
				m.baseline = append(m.baseline, p)
			}
		case "NetworkPolicy", "CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy":
			m.collected = true
			if rules, ok := reachRules(r); ok {
				m.rules = append(m.rules, rules...)
			} else {
				m.unread = append(m.unread, r)
			}
			m.cilium = m.cilium || r.Kind != "NetworkPolicy"
		}
	}
	sortAdmin(m.admin)
	sortAdmin(m.baseline)
	if len(calico) > 0 {
		m.calicoTiers = calicoTiersOf(calico, tiers)
	}
	prios := antreaTierPrios(antreaTiers)
	for _, r := range antrea {
		switch p, ok := antreaPolicyOf(r, prios); {
		case !ok:
			m.unread = append(m.unread, r)
		case p.tierPrio >= antreaBaselinePrio:
			m.antreaBase = append(m.antreaBase, p)
		default:
			m.antreaTop = append(m.antreaTop, p)
		}
	}
	sortAntrea(m.antreaTop)
	sortAntrea(m.antreaBase)
	m.authz, m.peerAuth, m.meshUnread = meshPolicies(s.Rows)
	for _, r := range s.Rows {
		switch r.Kind {
		case "Namespace":
			var f podFacts
			if !r.Truncated && json.Unmarshal(r.StatusJSON, &f) == nil && f.Meta.Labels != nil {
				m.nsLabels[r.Name] = f.Meta.Labels
			}
		case "Pod":
			p := &reachPod{row: r}
			var more struct {
				Spec struct {
					Containers []struct {
						Ports []struct {
							Name          string `json:"name"`
							ContainerPort int    `json:"containerPort"`
							Protocol      string `json:"protocol"`
						} `json:"ports"`
					} `json:"containers"`
				} `json:"spec"`
				Status struct {
					PodIP string `json:"podIP"`
				} `json:"status"`
			}
			var multus struct {
				Spec struct {
					Networks []struct {
						Name      string `json:"name"`
						Interface string `json:"interface"`
					} `json:"networks"`
				} `json:"spec"`
			}
			if !r.Truncated && len(r.StatusJSON) > 0 && json.Unmarshal(r.StatusJSON, &p.facts) == nil && json.Unmarshal(r.StatusJSON, &more) == nil {
				p.mesh = p.facts.Spec.Mesh
				if set := p.facts.Spec.Security; set != nil {
					p.settings, p.host = true, set.HostNetwork
				}
				p.ip, _ = netip.ParseAddr(more.Status.PodIP) //nolint:errcheck // 없으면 비어 있는 주소
				if json.Unmarshal(r.StatusJSON, &multus) == nil {
					for _, n := range multus.Spec.Networks {
						label := n.Name
						if n.Interface != "" {
							label += " (" + n.Interface + ")"
						}
						p.networks = append(p.networks, label)
					}
				}
				for _, c := range more.Spec.Containers {
					for _, x := range c.Ports {
						p.ports = append(p.ports, portSpec{proto: cmp.Or(x.Protocol, "TCP"), lo: x.ContainerPort, hi: x.ContainerPort, name: x.Name})
					}
				}
			}
			if phase := p.facts.Status.Phase; phase == "Succeeded" || phase == "Failed" {
				continue
			}
			m.pods = append(m.pods, p)
			if p.facts.Meta.Labels["k8s-app"] == "cilium" {
				m.cilium = true
			}
		}
	}
	return m
}

func (m *reachModel) group(target ResourceRef, pods []*reachPod) *reachGroup {
	g := &reachGroup{target: target, pods: pods}
	seen := map[string]bool{}
	for _, p := range pods {
		if k := m.variantKey(p); !seen[k] {
			seen[k] = true
			g.variants = append(g.variants, p)
		}
	}
	return g
}

// groups 는 최상위 소유자로 묶은 Pod 다.
func (m *reachModel) groups() []*reachGroup {
	pods, refs := map[string][]*reachPod{}, map[string]ResourceRef{}
	for _, p := range m.pods {
		ref := refOf(p.row)
		if o := m.state.topOwner(p.row.UID); o != nil {
			ref = *o
		}
		refs[ref.UID] = ref
		pods[ref.UID] = append(pods[ref.UID], p)
	}
	out := make([]*reachGroup, 0, len(pods))
	for uid, list := range pods {
		out = append(out, m.group(refs[uid], list))
	}
	slices.SortFunc(out, func(a, b *reachGroup) int {
		return cmp.Or(strings.Compare(a.target.Namespace, b.target.Namespace), strings.Compare(a.target.Name, b.target.Name), strings.Compare(a.target.UID, b.target.UID))
	})
	return out
}

// namespacePrefix 가 붙은 uid 는 네임스페이스의 모든 Pod 를 한 덩어리로 본다.
const namespacePrefix = "ns:"

func namespaceGroup(groups []*reachGroup, ns string) *reachGroup {
	out := &reachGroup{target: ResourceRef{UID: namespacePrefix + ns, Kind: "Namespace", Namespace: ns, Name: ns}}
	for _, g := range groups {
		if g.target.Namespace == ns {
			out.pods, out.variants = append(out.pods, g.pods...), append(out.variants, g.variants...)
		}
	}
	if len(out.pods) == 0 {
		return nil
	}
	return out
}

// without 은 g 의 Pod 를 뺀 묶음이다. 남는 것이 없으면 nil.
func (r *reachGroup) without(g *reachGroup) *reachGroup {
	in := func(p *reachPod) bool { return slices.Contains(g.pods, p) }
	out := &reachGroup{target: r.target, pods: slices.DeleteFunc(slices.Clone(r.pods), in), variants: slices.DeleteFunc(slices.Clone(r.variants), in)}
	if len(out.variants) == 0 {
		return nil
	}
	return out
}

func (m *reachModel) find(groups []*reachGroup, uid string) *reachGroup {
	if ns, ok := strings.CutPrefix(uid, namespacePrefix); ok {
		return namespaceGroup(groups, ns)
	}
	for _, g := range groups {
		if g.target.UID == uid {
			return g
		}
	}
	for _, p := range m.pods { // Pod 하나만 볼 수도 있다
		if p.row.UID == uid {
			return m.group(refOf(p.row), []*reachPod{p})
		}
	}
	return nil
}

// groupBetween 은 두 워크로드 사이다. Pod 마다 답이 다르면 mixed 로 하고, 가장 많이 막힌 것을 근거로 든다.
func (m *reachModel) groupBetween(from, to *reachGroup, port *portSpec) pairResult {
	var out pairResult
	rank := map[string]int{reachAllow: 1, reachLimited: 2, reachUnknown: 3, reachDeny: 4}
	mixed := false
	for _, a := range from.variants {
		for _, b := range to.variants {
			r := m.between(a, b, port)
			if out.verdict != "" && out.verdict != r.verdict {
				mixed = true
			}
			if rank[r.verdict] > rank[out.verdict] {
				out = r
			}
		}
	}
	if mixed {
		out.verdict = reachMixed
	}
	return out
}

func (m *reachModel) workload(g *reachGroup) ReachWorkload {
	merge := func(ingress bool) string {
		out := ""
		for _, p := range g.variants {
			if c := m.coverage(p, ingress); out == "" {
				out = c
			} else if out != c {
				return coverUnknown
			}
		}
		return cmp.Or(out, coverUnknown)
	}
	labels := map[string]string{}
	for i, p := range g.pods {
		if i == 0 {
			for k, v := range p.facts.Meta.Labels {
				if !slices.Contains(volatileLabels, k) {
					labels[k] = v
				}
			}
			continue
		}
		maps.DeleteFunc(labels, func(k, v string) bool { return p.facts.Meta.Labels[k] != v })
	}
	var nets []string
	for _, p := range g.pods {
		for _, n := range p.networks {
			if !slices.Contains(nets, n) {
				nets = append(nets, n)
			}
		}
	}
	return ReachWorkload{Target: g.target, Pods: len(g.pods), Ingress: merge(true), Egress: merge(false), Labels: labels, Networks: nets}
}

// outside 는 클러스터 밖과의 통신이다. 막혀 있으면 정책이 허용한 주소를 모은다.
func (m *reachModel) outside(p *reachPod, ingress bool) *ReachOutside {
	out := &ReachOutside{Verdict: reachUnknown, Items: []ReachOutsideEntry{}}
	switch m.coverage(p, ingress) {
	case coverNone, coverExempt:
		out.Verdict = reachAllow
		return out
	case coverUnknown:
		return out
	}
	rules, _, _ := m.selecting(p, ingress)
	add := func(address string, r peerRule) {
		e := ReachOutsideEntry{Address: address, Ports: portStrings(r.ports)}
		if r.allPorts {
			e.Ports = []string{}
		}
		if !slices.ContainsFunc(out.Items, func(x ReachOutsideEntry) bool { return x.Address == e.Address && slices.Equal(x.Ports, e.Ports) }) {
			out.Items = append(out.Items, e)
		}
	}
	cidr := func(b cidrBlock) string {
		s := cmp.Or(b.CIDR, "?")
		if len(b.Except) > 0 {
			s += " − " + strings.Join(b.Except, ", ")
		}
		return s
	}
	for _, r := range rules {
		list := r.allowOut
		if ingress {
			list = r.allowIn
		}
		for _, x := range list {
			if x.any || slices.Contains(x.entities, "all") || slices.Contains(x.entities, "world") {
				add("*", x)
				continue
			}
			for _, k := range x.k8s {
				if k.IPBlock != nil {
					add(cidr(*k.IPBlock), x)
				}
			}
			for _, c := range x.cidrs {
				add(cidr(c), x)
			}
			for _, f := range x.fqdns {
				add(cmp.Or(f.MatchName, f.MatchPattern), x)
			}
		}
	}
	out.Verdict = reachDeny
	if len(out.Items) > 0 {
		out.Verdict = reachLimited
	}
	if slices.ContainsFunc(out.Items, func(e ReachOutsideEntry) bool { return e.Address == "*" && len(e.Ports) == 0 }) {
		out.Verdict, out.Items = reachAllow, []ReachOutsideEntry{}
	}
	return out
}

// groupOutside 는 묶음의 모든 Pod 를 합친 것이다. Pod 마다 다르면 mixed 로 하고 허용한 주소를 모은다.
func (m *reachModel) groupOutside(g *reachGroup, ingress bool) *ReachOutside {
	var out *ReachOutside
	mixed := false
	for _, p := range g.variants {
		r := m.outside(p, ingress)
		if out == nil {
			out = r
			continue
		}
		mixed = mixed || r.Verdict != out.Verdict || !slices.EqualFunc(r.Items, out.Items, sameEntry)
		for _, e := range r.Items {
			if !slices.ContainsFunc(out.Items, func(x ReachOutsideEntry) bool { return sameEntry(x, e) }) {
				out.Items = append(out.Items, e)
			}
		}
	}
	if mixed {
		out.Verdict = reachMixed
	}
	return out
}

func sameEntry(a, b ReachOutsideEntry) bool {
	return a.Address == b.Address && slices.Equal(a.Ports, b.Ports)
}

// Reach 는 namespace(nil 이면 전체)의 워크로드와, uid 가 주고받을 수 있는 상대를 만든다. uid 를 찾지 못하면 Subject 가 nil 이다.
func (s *State) Reach(namespace *string, uid string) ReachMap {
	m := newReachModel(s)
	groups := m.groups()
	out := ReachMap{At: s.At, Collected: m.collected, Cilium: m.cilium, Enforcement: enforcement(s), Unenforced: []ResourceRef{}, Workloads: []ReachWorkload{}, In: []ReachPeer{}, Out: []ReachPeer{}}
	for _, r := range m.unenforced {
		out.Unenforced = append(out.Unenforced, refOf(r))
	}
	for _, g := range groups {
		if namespace == nil || g.target.Namespace == *namespace {
			out.Workloads = append(out.Workloads, m.workload(g))
		}
	}
	subject := m.find(groups, uid)
	if subject == nil {
		return out
	}
	w := m.workload(subject)
	out.Subject = &w
	peer := func(g *reachGroup, r pairResult) ReachPeer {
		return ReachPeer{Target: g.target, Pods: len(g.pods), Verdict: r.verdict, Ports: portStrings(r.ports), Except: portStrings(r.except), Blocked: r.blocked}
	}
	for _, g := range groups {
		if g.target.UID == subject.target.UID {
			continue
		}
		from := subject
		if subject.target.Kind == "Namespace" && g.target.Namespace == subject.target.Namespace { // 자기 자신과의 통신은 뺀다
			if from = subject.without(g); from == nil {
				continue
			}
		}
		out.Out = append(out.Out, peer(g, m.groupBetween(from, g, nil)))
		out.In = append(out.In, peer(g, m.groupBetween(g, from, nil)))
	}
	out.OutsideOut, out.OutsideIn = m.groupOutside(subject, false), m.groupOutside(subject, true)
	return out
}

// ── 주소 하나 확인 ────────────────────────────────────────────────────────────

type serviceFacts struct {
	Spec struct {
		Type      string            `json:"type"`
		ClusterIP string            `json:"clusterIP"`
		Selector  map[string]string `json:"selector"`
		Ports     []struct {
			Port       int             `json:"port"`
			TargetPort json.RawMessage `json:"targetPort"`
			Protocol   string          `json:"protocol"`
		} `json:"ports"`
	} `json:"spec"`
}

func step(kind string, r sideResult) ReachStep {
	return ReachStep{Kind: kind, Verdict: r.verdict, Reason: r.reason, Policies: append([]ResourceRef{}, r.policies...),
		Ports: portStrings(r.ports), Except: portStrings(r.except), L7: append([]string{}, r.l7...), Tier: r.tier, Rule: r.rule}
}

func bareStep(kind, verdict, reason string) ReachStep {
	return step(kind, sideResult{verdict: verdict, reason: reason})
}

// findService 는 클러스터 안의 이름(web, web.shop, web.shop.svc.cluster.local)이나 ClusterIP 가 가리키는 Service 다.
func (m *reachModel) findService(host, namespace string) (store.ResourceRow, serviceFacts, bool) {
	name, ns := host, namespace
	ip, err := netip.ParseAddr(host)
	if err != nil {
		parts := strings.Split(strings.TrimSuffix(strings.ToLower(host), "."), ".")
		name = parts[0]
		if len(parts) > 1 {
			ns = parts[1]
		}
		if len(parts) > 2 && parts[2] != "svc" {
			return store.ResourceRow{}, serviceFacts{}, false
		}
	}
	for _, r := range m.state.Rows {
		if r.Kind != "Service" {
			continue
		}
		var f serviceFacts
		if err != nil && (r.Name != name || r.Namespace != ns) || json.Unmarshal(r.StatusJSON, &f) != nil {
			continue
		}
		if err == nil && f.Spec.ClusterIP != ip.String() {
			continue
		}
		return r, f, true
	}
	return store.ResourceRow{}, serviceFacts{}, false
}

func (m *reachModel) podsWith(ns string, labels map[string]string) []*reachPod {
	var out []*reachPod
	for _, p := range m.pods {
		if p.row.Namespace == ns && len(labels) > 0 && selectorMatch(labelSelector{MatchLabels: labels}, p.facts.label) == matchYes {
			out = append(out, p)
		}
	}
	return out
}

// check 는 from 에서 host(워크로드의 uid, Service 이름, 주소, 바깥 이름)로 보내는 요청을 따라간다.
func (m *reachModel) check(from *reachGroup, groups []*reachGroup, host string, port int, proto string) ReachCheck {
	out := ReachCheck{At: m.state.At, From: from.target, To: ReachTo{Host: host}, Port: port, Protocol: proto, Steps: []ReachStep{}}
	var want *portSpec
	if port > 0 {
		want = &portSpec{proto: proto, lo: port, hi: port}
	}
	finish := func() ReachCheck {
		rank := map[string]int{reachAllow: 1, reachLimited: 2, reachUnknown: 3, reachMixed: 4, reachDeny: 5}
		for _, s := range out.Steps {
			if rank[s.Verdict] > rank[out.Verdict] {
				out.Verdict = s.Verdict
			}
		}
		return out
	}
	toPods := func(to *reachGroup) {
		out.To.Pods = len(to.pods)
		r := m.groupBetween(from, to, want)
		out.Steps = append(out.Steps, step("egress", r.out), step("ingress", r.in))
		finish()
		if r.verdict == reachMixed || r.verdict == reachDeny {
			out.Verdict = r.verdict // 두 쪽의 포트가 겹치지 않는 것까지 본 답
		}
	}
	merge := func(kind string, eval func(p *reachPod) sideResult) {
		var worst sideResult
		rank := map[string]int{reachAllow: 1, reachLimited: 2, reachUnknown: 3, reachDeny: 4}
		mixed := false
		for _, p := range from.variants {
			r := eval(p)
			mixed = mixed || worst.verdict != "" && worst.verdict != r.verdict
			if rank[r.verdict] > rank[worst.verdict] {
				worst = r
			}
		}
		if mixed {
			worst.verdict = reachMixed
		}
		out.Steps = append(out.Steps, step(kind, worst))
	}
	resolveName := func() { // 이름으로 부르면 DNS 에 먼저 물어봐야 한다
		dns := m.podsWith("kube-system", map[string]string{"k8s-app": "kube-dns"})
		if len(dns) == 0 || dns[0].host {
			return
		}
		r := m.groupBetween(from, m.group(refOf(dns[0].row), dns), &portSpec{proto: "UDP", lo: 53, hi: 53})
		side := r.out
		if r.blocked == "ingress" || r.out.verdict == reachAllow && r.in.verdict != reachAllow {
			side = r.in
		}
		side.l7 = nil
		out.Steps = append(out.Steps, step("dns", side))
	}

	if g := m.find(groups, host); g != nil {
		if rest := g.without(from); g.target.Kind == "Namespace" && rest != nil { // 자기 자신에게 보내는 것은 뺀다
			g = rest
		}
		out.To = ReachTo{Kind: "workload", Target: &g.target, Host: g.target.Name}
		toPods(g)
		return out
	}
	ip, err := netip.ParseAddr(host)
	if row, svc, ok := m.findService(host, from.target.Namespace); ok {
		ref := refOf(row)
		out.To = ReachTo{Kind: "service", Target: &ref, Host: host}
		if err != nil {
			resolveName()
		}
		if port == 0 && len(svc.Spec.Ports) > 0 {
			out.Port, out.Protocol = svc.Spec.Ports[0].Port, cmp.Or(svc.Spec.Ports[0].Protocol, "TCP")
			want = &portSpec{proto: out.Protocol, lo: out.Port, hi: out.Port}
		}
		pods := m.podsWith(row.Namespace, svc.Spec.Selector)
		if len(svc.Spec.Ports) > 0 {
			i := slices.IndexFunc(svc.Spec.Ports, func(p struct {
				Port       int             `json:"port"`
				TargetPort json.RawMessage `json:"targetPort"`
				Protocol   string          `json:"protocol"`
			}) bool {
				return p.Port == out.Port && cmp.Or(p.Protocol, "TCP") == out.Protocol
			})
			if i < 0 {
				out.Steps = append(out.Steps, bareStep("service", reachDeny, "port_not_served"))
				return finish()
			}
			if target := parsePort(svc.Spec.Ports[i].TargetPort, 0, out.Protocol, ""); target.lo > 0 || target.name != "" {
				want = &target
				if len(pods) > 0 {
					if t, ok := target.resolve(pods[0]); ok {
						want = &t
					}
				}
				out.TargetPort = target.String()
			}
		}
		switch {
		case len(svc.Spec.Selector) == 0:
			out.Steps = append(out.Steps, bareStep("service", reachUnknown, "no_selector"))
			return finish()
		case len(pods) == 0:
			out.Steps = append(out.Steps, bareStep("service", reachDeny, "no_backend"))
			return finish()
		}
		out.Steps = append(out.Steps, bareStep("service", reachAllow, "served"))
		dnsSteps := slices.Clone(out.Steps)
		toPods(m.group(ref, pods))
		if slices.ContainsFunc(dnsSteps, func(s ReachStep) bool { return s.Verdict == reachDeny }) {
			out.Verdict = reachDeny
		}
		return out
	}
	if err == nil {
		for _, p := range m.pods {
			if p.ip == ip && !p.host {
				ref := refOf(p.row)
				out.To = ReachTo{Kind: "workload", Target: &ref, Host: host}
				toPods(m.group(ref, []*reachPod{p}))
				return out
			}
		}
		out.To.Kind = "ip"
		for _, p := range m.pods { // 노드의 주소는 바깥 주소와 다르게 다룬다
			if p.ip == ip {
				merge("egress", func(f *reachPod) sideResult { return m.side(f, false, reachPeer{pod: p}, want, nil) })
				return finish()
			}
		}
		merge("egress", func(p *reachPod) sideResult { return m.side(p, false, reachPeer{ip: ip}, want, nil) })
		return finish()
	}
	out.To.Kind = "name"
	resolveName()
	merge("egress", func(p *reachPod) sideResult { return m.side(p, false, reachPeer{name: host}, want, nil) })
	return finish()
}

var hostName = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9._:-]{0,251}[A-Za-z0-9.])?$`)

func (s *Server) reachState(r *http.Request) (*State, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	// 정책을 일부만 볼 수 있으면 막힌 곳이 통하는 것으로 나온다. 보안 화면과 같은 조건으로 연다.
	if !store.ScopeFrom(r.Context()).SeesAll(store.StateAction(at), append([]string{"Pod"}, store.SecurityGateKinds...)...) {
		return nil, &apiError{http.StatusForbidden, "forbidden", "보안 화면은 Pod와 모든 정책을 클러스터 전체에서 볼 수 있어야 열립니다"}
	}
	return s.state(r.Context(), at)
}

func (s *Server) reach(r *http.Request) (any, error) {
	st, err := s.reachState(r)
	if err != nil {
		return nil, err
	}
	return st.Reach(parseNamespace(r), r.URL.Query().Get("uid")), nil
}

// reachTarget 은 받는 곳 하나다.
type reachTarget struct {
	Host     string `json:"host"`
	Port     int    `json:"port"` // 0: 정하지 않음
	Protocol string `json:"protocol"`
}

func (t *reachTarget) check() error {
	t.Host, t.Protocol = strings.TrimSpace(t.Host), cmp.Or(strings.ToUpper(t.Protocol), "TCP")
	if _, err := netip.ParseAddr(t.Host); err != nil && !hostName.MatchString(t.Host) {
		return badRequest("받는 곳은 워크로드, 이름, IP 여야 한다: %q", t.Host)
	}
	if t.Port < 0 || t.Port > 65535 {
		return badRequest("port 는 1 부터 65535 까지의 수여야 한다")
	}
	if t.Protocol != "TCP" && t.Protocol != "UDP" && t.Protocol != "SCTP" {
		return badRequest("protocol 은 TCP, UDP, SCTP 가운데 하나여야 한다")
	}
	return nil
}

func (s *Server) reachCheck(r *http.Request) (any, error) {
	q := r.URL.Query()
	t := reachTarget{Host: q.Get("to"), Protocol: q.Get("protocol")}
	if raw := q.Get("port"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			return nil, badRequest("port 는 1 부터 65535 까지의 수여야 한다")
		}
		t.Port = n
	}
	if err := t.check(); err != nil {
		return nil, err
	}
	st, err := s.reachState(r)
	if err != nil {
		return nil, err
	}
	m := newReachModel(st)
	groups := m.groups()
	from := m.find(groups, q.Get("from"))
	if from == nil {
		return nil, &apiError{http.StatusNotFound, "not_found", "보내는 워크로드를 찾을 수 없습니다"}
	}
	return m.check(from, groups, t.Host, t.Port, t.Protocol), nil
}
