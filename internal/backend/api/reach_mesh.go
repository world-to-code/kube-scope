package api

import (
	"encoding/json"
	"fmt"
	"net/netip"
	"slices"
	"strconv"
	"strings"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Istio 메시 층. 받는 Pod 가 메시에 들었으면(사이드카나 ambient) 네트워크 정책이 열어 둔 통신도 메시가 한 번 더 거른다.
//
//	PeerAuthentication STRICT: 메시 밖에서 오는 평문은 받지 않는다
//	AuthorizationPolicy: CUSTOM → DENY → ALLOW. ALLOW 정책이 하나라도 걸려 있으면 맞는 규칙이 있어야 통한다
//
// 메서드·경로 같은 HTTP 조건은 요청마다 달라 "일부 요청만" 으로 적는다. 루트 네임스페이스는 istio-system 으로 본다.

const (
	tierIstio     = "istio"
	meshRootNS    = "istio-system"
	meshAuthzKind = "AuthorizationPolicy.security.istio.io"
	meshPeerKind  = "PeerAuthentication"
)

type meshSource struct {
	Principals        []string `json:"principals"`
	NotPrincipals     []string `json:"notPrincipals"`
	Namespaces        []string `json:"namespaces"`
	NotNamespaces     []string `json:"notNamespaces"`
	IPBlocks          []string `json:"ipBlocks"`
	NotIPBlocks       []string `json:"notIpBlocks"`
	RequestPrincipals []string `json:"requestPrincipals"`
	RemoteIPBlocks    []string `json:"remoteIpBlocks"`
}

type meshOperation struct {
	Ports    []string `json:"ports"`
	NotPorts []string `json:"notPorts"`
	Methods  []string `json:"methods"`
	Paths    []string `json:"paths"`
	Hosts    []string `json:"hosts"`
	NotPaths []string `json:"notPaths"`
}

type meshRule struct {
	From []struct {
		Source meshSource `json:"source"`
	} `json:"from"`
	To []struct {
		Operation meshOperation `json:"operation"`
	} `json:"to"`
	When json.RawMessage `json:"when"`
}

type meshAuthz struct {
	ref       ResourceRef
	namespace string
	selector  map[string]string
	action    string
	rules     []meshRule
}

type meshPeerAuth struct {
	namespace string
	selector  map[string]string
	mode      string
	ports     map[int]string
	ref       ResourceRef
}

// meshPolicies 는 수집한 Istio 정책을 읽는다. 웨이포인트·게이트웨이에 거는 정책(targetRef)은 사이드카와 상관없어 뺀다.
func meshPolicies(rows []store.ResourceRow) (authz []meshAuthz, peers []meshPeerAuth, unread []store.ResourceRow) {
	for _, r := range rows {
		if r.Deleted || r.Kind != meshAuthzKind && r.Kind != meshPeerKind {
			continue
		}
		var d struct {
			Spec *struct {
				Selector *struct {
					MatchLabels map[string]string `json:"matchLabels"`
				} `json:"selector"`
				TargetRef  json.RawMessage `json:"targetRef"`
				TargetRefs json.RawMessage `json:"targetRefs"`
				Action     string          `json:"action"`
				Rules      []meshRule      `json:"rules"`
				Mtls       *struct {
					Mode string `json:"mode"`
				} `json:"mtls"`
				PortLevelMtls map[string]struct {
					Mode string `json:"mode"`
				} `json:"portLevelMtls"`
			} `json:"spec"`
		}
		if r.Truncated || json.Unmarshal(r.StatusJSON, &d) != nil || d.Spec == nil {
			unread = append(unread, r)
			continue
		}
		s := d.Spec
		var sel map[string]string
		if s.Selector != nil {
			sel = s.Selector.MatchLabels
		}
		if r.Kind == meshPeerKind {
			pa := meshPeerAuth{namespace: r.Namespace, selector: sel, ports: map[int]string{}, ref: refOf(r)}
			if s.Mtls != nil {
				pa.mode = s.Mtls.Mode
			}
			for k, v := range s.PortLevelMtls {
				if n, err := strconv.Atoi(k); err == nil {
					pa.ports[n] = v.Mode
				}
			}
			peers = append(peers, pa)
			continue
		}
		if rawSet(s.TargetRef) || rawSet(s.TargetRefs) {
			continue
		}
		authz = append(authz, meshAuthz{ref: refOf(r), namespace: r.Namespace, selector: sel, action: cmpOr(s.Action, "ALLOW"), rules: s.Rules})
	}
	return authz, peers, unread
}

func cmpOr(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// meshApplies 는 정책이 Pod 에 걸리는지다: 루트 네임스페이스면 메시 전체, 아니면 그 네임스페이스. 선택자가 있으면 라벨까지.
func meshApplies(ns string, sel map[string]string, p *reachPod) (bool, int) {
	scope := 0 // 0: 메시 전체, 1: 네임스페이스, 2: 워크로드
	switch {
	case ns == meshRootNS:
	case ns == p.row.Namespace:
		scope = 1
	default:
		return false, 0
	}
	if len(sel) > 0 {
		for k, v := range sel {
			if got, ok := p.facts.Meta.Labels[k]; !ok || got != v {
				return false, 0
			}
		}
		scope = 2
	}
	return true, scope
}

// mtlsMode 는 Pod 의 그 포트에 적용되는 PeerAuthentication 모드와 정책이다. 워크로드 > 네임스페이스 > 메시 전체, 포트 설정이 앞선다.
func (m *reachModel) mtlsMode(p *reachPod, port *portSpec) (string, ResourceRef) {
	best, bestScope := "", -1
	var ref ResourceRef
	for _, pa := range m.peerAuth {
		ok, scope := meshApplies(pa.namespace, pa.selector, p)
		if !ok || scope <= bestScope {
			continue
		}
		mode := pa.mode
		if port != nil && scope == 2 {
			if pm, ok := pa.ports[port.lo]; ok {
				mode = pm
			}
		}
		if mode == "" || mode == "UNSET" {
			continue // 위 단계의 설정을 따른다
		}
		best, bestScope, ref = mode, scope, pa.ref
	}
	return cmpOr(best, "PERMISSIVE"), ref
}

func meshPattern(pattern, v string) bool {
	switch {
	case pattern == "*":
		return v != ""
	case strings.HasPrefix(pattern, "*"):
		return strings.HasSuffix(v, pattern[1:])
	case strings.HasSuffix(pattern, "*"):
		return strings.HasPrefix(v, pattern[:len(pattern)-1])
	}
	return pattern == v
}

func anyPattern(list []string, v string) bool {
	return slices.ContainsFunc(list, func(p string) bool { return meshPattern(p, v) })
}

// principal 은 상대 Pod 의 SPIFFE 이름에서 신뢰 도메인을 뗀 것이다 ("ns/shop/sa/web"). 메시 밖이면 없다.
func principal(peer reachPeer) string {
	if peer.pod == nil || peer.pod.mesh == "" {
		return ""
	}
	return "ns/" + peer.pod.row.Namespace + "/sa/" + cmpOr(peer.pod.facts.Spec.ServiceAccount, "default")
}

func principalMatch(list []string, peer reachPeer) bool {
	id := principal(peer)
	if id == "" {
		return false
	}
	return slices.ContainsFunc(list, func(p string) bool {
		if p == "*" {
			return true
		}
		// 신뢰 도메인(cluster.local 등)은 모르므로 "<도메인>/ns/…" 의 뒷부분으로 맞춘다
		if _, rest, ok := strings.Cut(p, "/ns/"); ok {
			p = "ns/" + rest
		}
		return meshPattern(p, id) || meshPattern(p, "*/"+id)
	})
}

func ipIn(list []string, peer reachPeer) match {
	ip := peer.ip
	if peer.pod != nil {
		ip = peer.pod.ip
	}
	if !ip.IsValid() {
		return matchMaybe
	}
	for _, c := range list {
		if !strings.Contains(c, "/") {
			c += "/32"
		}
		if p, err := netip.ParsePrefix(c); err == nil && p.Contains(ip) {
			return matchYes
		}
	}
	return matchNo
}

// sourceMatch 는 규칙의 from 한 칸이 상대에 맞는지다. 이름(principal)과 네임스페이스는 mTLS 로 오는 상대만 가진다.
func sourceMatch(s meshSource, peer reachPeer) match {
	out := matchYes
	ns := ""
	if peer.pod != nil && peer.pod.mesh != "" {
		ns = peer.pod.row.Namespace
	}
	if len(s.Principals) > 0 && !principalMatch(s.Principals, peer) {
		return matchNo
	}
	if len(s.NotPrincipals) > 0 && principalMatch(s.NotPrincipals, peer) {
		return matchNo
	}
	if len(s.Namespaces) > 0 && (ns == "" || !anyPattern(s.Namespaces, ns)) {
		return matchNo
	}
	if len(s.NotNamespaces) > 0 && ns != "" && anyPattern(s.NotNamespaces, ns) {
		return matchNo
	}
	if len(s.IPBlocks) > 0 {
		out = both(out, ipIn(s.IPBlocks, peer))
	}
	if len(s.NotIPBlocks) > 0 {
		out = both(out, not(ipIn(s.NotIPBlocks, peer)))
	}
	if len(s.RequestPrincipals)+len(s.RemoteIPBlocks) > 0 && out != matchNo {
		out = matchMaybe // JWT 와 프록시 뒤의 주소는 요청마다 다르다
	}
	return out
}

// ruleMatch 는 규칙이 상대·포트에 맞는지와, 맞더라도 HTTP 조건으로 일부 요청만인지(l7)다.
func ruleMatch(r meshRule, peer reachPeer, port *portSpec) (hit match, l7 bool) {
	hit = matchYes
	if len(r.From) > 0 {
		hit = matchNo
		for _, f := range r.From {
			hit = better(hit, sourceMatch(f.Source, peer))
		}
	}
	if hit == matchNo {
		return hit, false
	}
	if len(r.To) > 0 {
		to := matchNo
		for _, t := range r.To {
			o := t.Operation
			ok := matchYes
			if len(o.Ports) > 0 {
				ok = matchMaybe
				if port != nil {
					ok = yesNo(slices.Contains(o.Ports, strconv.Itoa(port.lo)))
				}
			}
			if len(o.NotPorts) > 0 && port != nil && slices.Contains(o.NotPorts, strconv.Itoa(port.lo)) {
				ok = matchNo
			}
			if ok != matchNo && len(o.Methods)+len(o.Paths)+len(o.Hosts)+len(o.NotPaths) > 0 {
				l7 = true
			}
			to = better(to, ok)
		}
		hit = both(hit, to)
	}
	if rawSet(r.When) && hit != matchNo {
		hit = matchMaybe
	}
	return hit, l7
}

// meshSide 는 받는 쪽(ingress)의 결과에 메시 층을 얹는다. 네트워크 정책이 막은 통신은 그대로 둔다.
func (m *reachModel) meshSide(p *reachPod, peer reachPeer, port *portSpec, res sideResult) sideResult {
	if p.mesh == "" || res.verdict == reachDeny || len(m.authz)+len(m.peerAuth) == 0 && len(m.meshUnread) == 0 {
		return res
	}
	if len(m.meshUnread) > 0 {
		return sideResult{verdict: reachUnknown, reason: "unclear", tier: tierIstio, policies: refsOf(m.meshUnread)}
	}
	step := func(verdict, reason, rule string, ref ResourceRef) sideResult {
		return sideResult{verdict: verdict, reason: reason, tier: tierIstio, rule: rule, policies: []ResourceRef{ref}}
	}
	if mode, ref := m.mtlsMode(p, port); mode == "STRICT" && (peer.pod == nil || peer.pod.mesh == "") {
		return step(reachDeny, "denied", "PeerAuthentication STRICT: 메시 밖의 평문", ref)
	}
	var allows []meshAuthz
	l7 := false
	for _, action := range []string{"CUSTOM", "DENY", "ALLOW"} {
		for _, a := range m.authz {
			if a.action != action {
				continue
			}
			if ok, _ := meshApplies(a.namespace, a.selector, p); !ok {
				continue
			}
			if action == "ALLOW" {
				allows = append(allows, a)
				continue
			}
			for i, r := range a.rules {
				hit, partial := ruleMatch(r, peer, port)
				switch {
				case hit == matchNo:
				case action == "CUSTOM":
					return step(reachUnknown, "unclear", fmt.Sprintf("CUSTOM %d번째 규칙 (외부 인가)", i+1), a.ref)
				case partial:
					l7 = true // 일부 요청만 막는다
				case hit == matchYes:
					return step(reachDeny, "denied", fmt.Sprintf("DENY %d번째 규칙", i+1), a.ref)
				default:
					return step(reachUnknown, "unclear", fmt.Sprintf("DENY %d번째 규칙", i+1), a.ref)
				}
			}
		}
	}
	out := res
	if len(allows) > 0 {
		decided := false
		var maybe *sideResult
		for _, a := range allows {
			for i, r := range a.rules {
				hit, partial := ruleMatch(r, peer, port)
				switch {
				case hit == matchYes:
					decided, l7 = true, l7 || partial
					out.policies = addRef(out.policies, a.ref)
				case hit == matchMaybe && maybe == nil:
					s := step(reachUnknown, "unclear", fmt.Sprintf("ALLOW %d번째 규칙", i+1), a.ref)
					maybe = &s
				}
			}
		}
		switch {
		case !decided && maybe != nil:
			return *maybe
		case !decided:
			refs := make([]ResourceRef, 0, len(allows))
			for _, a := range allows {
				refs = addRef(refs, a.ref)
			}
			return sideResult{verdict: reachDeny, reason: "not_listed", tier: tierIstio, rule: "ALLOW 정책에 맞는 규칙 없음", policies: refs}
		}
	}
	if l7 && !slices.Contains(out.l7, "http") {
		out.l7 = append(out.l7, "http")
	}
	return out
}

func refsOf(rows []store.ResourceRow) []ResourceRef {
	out := make([]ResourceRef, 0, len(rows))
	for _, r := range rows {
		out = append(out, refOf(r))
	}
	return out
}
