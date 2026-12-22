package api

import (
	"cmp"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Calico 정책 (crd.projectcalico.org/v1). 계층(Tier)의 order 순, 계층 안에서는 정책 order 순으로 첫 번째로 맞는 규칙이 정한다.
//
//	계층 1 ─ 정책(order 순) ─ 규칙(적힌 순): Allow·Deny 면 끝, Pass 면 다음 계층, Log 는 다음 규칙
//	         이 Pod 를 고른 정책이 있는데 맞는 규칙이 없으면 계층 끝에서 막힌다 (defaultAction: Pass 면 다음 계층)
//	default 계층에는 Kubernetes NetworkPolicy 가 order 1000 자리에 함께 있다
//	어느 계층도 고르지 않았으면 허용

const (
	tierCalico       = "calico"
	calicoNPOrder    = 1000.0      // Kubernetes NetworkPolicy 가 default 계층에서 갖는 순서
	calicoTierOrder0 = 1_000_000.0 // Tier 를 모으지 못했을 때 default 계층의 순서
)

var calicoKinds = map[string]bool{"NetworkPolicy.crd.projectcalico.org": true, "GlobalNetworkPolicy.crd.projectcalico.org": true}

type calicoEntityJSON struct {
	Selector          string            `json:"selector"`
	NamespaceSelector string            `json:"namespaceSelector"`
	NotSelector       string            `json:"notSelector"`
	Nets              []string          `json:"nets"`
	NotNets           []string          `json:"notNets"`
	Ports             []json.RawMessage `json:"ports"`
	NotPorts          []json.RawMessage `json:"notPorts"`
	ServiceAccounts   json.RawMessage   `json:"serviceAccounts"`
	Services          json.RawMessage   `json:"services"`
}

type calicoEntity struct {
	sel, nsSel, notSel calicoSel // 없으면 nil
	nets, notNets      []string
	ports, notPorts    []portSpec
	unsure             bool // 해석하지 않는 조건 (서비스 계정, 서비스)
}

type calicoRuleJSON struct {
	Action      string           `json:"action"`
	Protocol    json.RawMessage  `json:"protocol"`
	NotProtocol json.RawMessage  `json:"notProtocol"`
	Source      calicoEntityJSON `json:"source"`
	Destination calicoEntityJSON `json:"destination"`
	L7          bool             `json:"l7"`
}

type calicoRule struct {
	action          string
	proto, notProto string
	source, dest    calicoEntity
	l7              bool
}

type calicoPolicy struct {
	ref             ResourceRef
	tier            string
	order           *float64
	np              bool // Kubernetes NetworkPolicy 의 자리
	namespace       string
	sel, nsSel      calicoSel
	saSel           bool
	ingressOn       bool
	egressOn        bool
	ingress, egress []calicoRule
}

type calicoTier struct {
	name     string
	order    *float64
	pass     bool // defaultAction: Pass
	policies []calicoPolicy
}

func calicoProto(raw json.RawMessage) string {
	s := strings.Trim(string(raw), `"`)
	switch s {
	case "", "null":
		return ""
	case "6":
		return "TCP"
	case "17":
		return "UDP"
	case "132":
		return "SCTP"
	}
	return strings.ToUpper(s)
}

func calicoPorts(list []json.RawMessage, proto string) []portSpec {
	out := make([]portSpec, 0, len(list))
	for _, raw := range list {
		s := strings.Trim(string(raw), `"`)
		lo, hi, isRange := strings.Cut(s, ":")
		a, errA := strconv.Atoi(lo)
		switch {
		case errA == nil && isRange:
			b, _ := strconv.Atoi(hi) //nolint:errcheck // 읽지 못하면 0 이라 범위가 한 포트로 준다
			out = append(out, portSpec{proto: proto, lo: a, hi: max(a, b)})
		case errA == nil:
			out = append(out, portSpec{proto: proto, lo: a, hi: a})
		default:
			out = append(out, portSpec{proto: proto, name: s})
		}
	}
	return out
}

func parseSelOpt(s string) (calicoSel, error) {
	if strings.TrimSpace(s) == "" {
		return nil, nil
	}
	return parseCalicoSelector(s)
}

func calicoEntityOf(j calicoEntityJSON, proto string) (calicoEntity, error) {
	e := calicoEntity{nets: j.Nets, notNets: j.NotNets, ports: calicoPorts(j.Ports, proto), notPorts: calicoPorts(j.NotPorts, proto)}
	var err, err2, err3 error
	e.sel, err = parseSelOpt(j.Selector)
	e.nsSel, err2 = parseSelOpt(j.NamespaceSelector)
	e.notSel, err3 = parseSelOpt(j.NotSelector)
	present := func(raw json.RawMessage) bool { return len(raw) > 0 && string(raw) != "null" }
	e.unsure = present(j.ServiceAccounts) || present(j.Services)
	return e, cmp.Or(err, err2, err3)
}

// calicoPolicyOf 는 Calico 정책을 읽는다. 호스트 끝점에만 쓰는 정책(doNotTrack, preDNAT, applyOnForward)은 Pod 와 상관없어 ok=false, skip=true.
func calicoPolicyOf(r store.ResourceRow) (p calicoPolicy, ok, skip bool) {
	var d struct {
		Spec struct {
			Tier                   string           `json:"tier"`
			Order                  *float64         `json:"order"`
			Selector               string           `json:"selector"`
			NamespaceSelector      string           `json:"namespaceSelector"`
			ServiceAccountSelector string           `json:"serviceAccountSelector"`
			Types                  []string         `json:"types"`
			DoNotTrack             bool             `json:"doNotTrack"`
			PreDNAT                bool             `json:"preDNAT"`
			ApplyOnForward         bool             `json:"applyOnForward"`
			Ingress                []calicoRuleJSON `json:"ingress"`
			Egress                 []calicoRuleJSON `json:"egress"`
		} `json:"spec"`
	}
	if r.Truncated || json.Unmarshal(r.StatusJSON, &d) != nil {
		return p, false, false
	}
	s := d.Spec
	if s.DoNotTrack || s.PreDNAT || s.ApplyOnForward {
		return p, false, true
	}
	p = calicoPolicy{ref: refOf(r), tier: cmp.Or(s.Tier, "default"), order: s.Order, namespace: r.Namespace, saSel: s.ServiceAccountSelector != ""}
	var err, err2 error
	p.sel, err = parseSelOpt(s.Selector)
	if r.Kind == "GlobalNetworkPolicy.crd.projectcalico.org" {
		p.nsSel, err2 = parseSelOpt(s.NamespaceSelector)
	}
	if cmp.Or(err, err2) != nil {
		return p, false, false
	}
	if len(s.Types) == 0 {
		p.ingressOn, p.egressOn = true, len(s.Egress) > 0
	}
	for _, t := range s.Types {
		p.ingressOn = p.ingressOn || t == "Ingress"
		p.egressOn = p.egressOn || t == "Egress"
	}
	conv := func(list []calicoRuleJSON) ([]calicoRule, bool) {
		out := make([]calicoRule, 0, len(list))
		for _, j := range list {
			rule := calicoRule{action: j.Action, proto: calicoProto(j.Protocol), notProto: calicoProto(j.NotProtocol), l7: j.L7}
			var e1, e2 error
			rule.source, e1 = calicoEntityOf(j.Source, rule.proto)
			rule.dest, e2 = calicoEntityOf(j.Destination, rule.proto)
			if cmp.Or(e1, e2) != nil {
				return nil, false
			}
			out = append(out, rule)
		}
		return out, true
	}
	var okIn, okOut bool
	p.ingress, okIn = conv(s.Ingress)
	p.egress, okOut = conv(s.Egress)
	return p, okIn && okOut, false
}

// calicoTiersOf 는 모은 정책을 계층별로 묶어 계산 순서대로 둔다. default 계층에는 NetworkPolicy 자리를 넣는다.
func calicoTiersOf(policies []calicoPolicy, tiers []store.ResourceRow) []calicoTier {
	byName := map[string]*calicoTier{}
	for _, r := range tiers {
		var d struct {
			Spec struct {
				Order         *float64 `json:"order"`
				DefaultAction string   `json:"defaultAction"`
			} `json:"spec"`
		}
		if json.Unmarshal(r.StatusJSON, &d) == nil {
			byName[r.Name] = &calicoTier{name: r.Name, order: d.Spec.Order, pass: d.Spec.DefaultAction == "Pass"}
		}
	}
	if byName["default"] == nil {
		o := calicoTierOrder0
		byName["default"] = &calicoTier{name: "default", order: &o}
	}
	order := calicoNPOrder
	policies = append(policies, calicoPolicy{tier: "default", order: &order, np: true})
	for _, p := range policies {
		t := byName[p.tier]
		if t == nil {
			t = &calicoTier{name: p.tier}
			byName[p.tier] = t
		}
		t.policies = append(t.policies, p)
	}
	byOrder := func(a, b *float64) int {
		switch {
		case a == nil && b == nil:
			return 0
		case a == nil:
			return 1
		case b == nil:
			return -1
		}
		return cmp.Compare(*a, *b)
	}
	out := make([]calicoTier, 0, len(byName))
	for _, t := range byName {
		slices.SortStableFunc(t.policies, func(a, b calicoPolicy) int {
			return cmp.Or(byOrder(a.order, b.order), cmp.Compare(a.ref.Name, b.ref.Name))
		})
		out = append(out, *t)
	}
	slices.SortFunc(out, func(a, b calicoTier) int { return cmp.Or(byOrder(a.order, b.order), cmp.Compare(a.name, b.name)) })
	return out
}

// calicoPodLookup 은 Calico 가 Pod 끝점에 붙이는 라벨까지 본다.
func calicoPodLookup(p *reachPod) func(string) (string, bool, bool) {
	return func(k string) (string, bool, bool) {
		switch k {
		case "projectcalico.org/namespace":
			return p.row.Namespace, true, true
		case "projectcalico.org/orchestrator":
			return "k8s", true, true
		case "projectcalico.org/serviceaccount":
			return "", false, false
		}
		return p.facts.label(k)
	}
}

func (m *reachModel) calicoNsLookup(ns string) func(string) (string, bool, bool) {
	return func(k string) (string, bool, bool) {
		if k == "projectcalico.org/name" {
			return ns, true, true
		}
		return m.nsLabel(ns, k)
	}
}

func not(x match) match {
	switch x {
	case matchYes:
		return matchNo
	case matchNo:
		return matchYes
	}
	return matchMaybe
}

// calicoPick 은 정책이 Pod 를 그 방향으로 고르는지다.
func (m *reachModel) calicoPick(pol calicoPolicy, p *reachPod, ingress bool) match {
	if ingress && !pol.ingressOn || !ingress && !pol.egressOn {
		return matchNo
	}
	if pol.namespace != "" && pol.namespace != p.row.Namespace {
		return matchNo
	}
	out := matchYes
	if pol.nsSel != nil {
		out = pol.nsSel.eval(m.calicoNsLookup(p.row.Namespace))
	}
	if pol.sel != nil {
		out = both(out, pol.sel.eval(calicoPodLookup(p)))
	}
	if pol.saSel && out != matchNo {
		out = matchMaybe
	}
	return out
}

func netsMatch(nets []string, peer reachPeer) match {
	out := matchNo
	for _, n := range nets {
		block := cidrBlock{CIDR: n}
		switch {
		case peer.pod != nil && peer.pod.ip.IsValid():
			out = better(out, block.contains(peer.pod.ip))
		case peer.pod != nil:
			out = better(out, matchMaybe)
		case peer.ip.IsValid():
			out = better(out, block.contains(peer.ip))
		default:
			out = better(out, nameInCIDR(block))
		}
	}
	return out
}

// calicoEnd 는 규칙의 한쪽(source 나 destination)이 끝점 x 에 맞는지다. 포트는 따로 본다.
func (m *reachModel) calicoEnd(pol calicoPolicy, e calicoEntity, x reachPeer) match {
	out := matchYes
	if e.sel != nil || e.nsSel != nil {
		if x.pod == nil || x.pod.host {
			return matchNo
		}
		if e.nsSel != nil {
			out = e.nsSel.eval(m.calicoNsLookup(x.pod.row.Namespace))
		} else if pol.namespace != "" && x.pod.row.Namespace != pol.namespace {
			return matchNo
		}
		if e.sel != nil {
			out = both(out, e.sel.eval(calicoPodLookup(x.pod)))
		}
	}
	if e.notSel != nil && x.pod != nil && !x.pod.host {
		out = both(out, not(e.notSel.eval(calicoPodLookup(x.pod))))
	}
	if len(e.nets) > 0 {
		out = both(out, netsMatch(e.nets, x))
	}
	if len(e.notNets) > 0 {
		out = both(out, not(netsMatch(e.notNets, x)))
	}
	if e.unsure && out != matchNo {
		out = matchMaybe
	}
	return out
}

// calicoHit 은 규칙이 이 통신에 맞는지와, 포트를 정하지 않은 물음에서 규칙이 정한 포트(some)다.
func (m *reachModel) calicoHit(pol calicoPolicy, r calicoRule, p *reachPod, ingress bool, peer reachPeer, port *portSpec, dst *reachPod) (hit match, full bool, some, except []portSpec) {
	src, dstEnd := reachPeer{pod: p}, peer
	if ingress {
		src, dstEnd = peer, reachPeer{pod: p}
	}
	hit = both(m.calicoEnd(pol, r.source, src), m.calicoEnd(pol, r.dest, dstEnd))
	if hit == matchNo {
		return hit, false, nil, nil
	}
	if len(r.source.ports)+len(r.source.notPorts) > 0 { // 보내는 쪽 포트는 알 수 없다
		hit = both(hit, matchMaybe)
	}
	if port != nil {
		switch {
		case r.proto == "ICMP" || r.proto == "ICMPV6":
			return matchNo, false, nil, nil
		case r.proto != "" && r.proto != port.proto, r.notProto != "" && r.notProto == port.proto:
			return matchNo, false, nil, nil
		}
		if len(r.dest.ports) > 0 {
			covered := matchNo
			for _, spec := range r.dest.ports {
				if s, ok := spec.resolve(dst); ok {
					covered = better(covered, s.covers(*port))
				}
			}
			hit = both(hit, covered)
		}
		for _, spec := range r.dest.notPorts {
			if s, ok := spec.resolve(dst); ok {
				hit = both(hit, not(s.covers(*port)))
			}
		}
		return hit, hit != matchNo, nil, nil
	}
	for _, spec := range r.dest.ports {
		if s, ok := spec.resolve(dst); ok {
			some = append(some, s)
		}
	}
	for _, spec := range r.dest.notPorts {
		if s, ok := spec.resolve(dst); ok {
			except = append(except, s)
		}
	}
	switch {
	case len(r.dest.ports) > 0 && len(some) == 0:
		return matchNo, false, nil, nil
	case len(some) == 0 && r.proto != "":
		some = []portSpec{{proto: r.proto}}
	}
	return hit, len(some) == 0, some, except
}

// partial 은 포트를 정하지 않은 물음에서 포트를 정한 규칙이 남긴 것이다. Allow 한 포트는 아래에서 막혀도 열리고, Deny 한 포트는 열려도 막힌다.
type partial struct {
	tier          string
	ports, except []portSpec
	refs          []ResourceRef
}

func (a partial) apply(res sideResult) sideResult {
	if len(a.ports) > 0 && res.verdict == reachDeny {
		return sideResult{verdict: reachLimited, reason: "allowed", tier: a.tier, policies: a.refs, ports: a.ports, except: a.except}
	}
	if len(a.except) > 0 && (res.verdict == reachAllow || res.verdict == reachLimited) {
		res.verdict, res.except = reachLimited, append(res.except, a.except...)
		for _, r := range a.refs {
			res.policies = addRef(res.policies, r)
		}
	}
	if len(a.ports) > 0 && res.verdict == reachLimited && len(res.ports) > 0 {
		res.ports = append(res.ports, a.ports...)
	}
	return res
}

// calicoSide 는 Calico 계층과 그 안의 NetworkPolicy 로 한쪽을 판정한다.
func (m *reachModel) calicoSide(p *reachPod, ingress bool, peer reachPeer, port *portSpec, dst *reachPod) sideResult {
	acc := partial{tier: tierCalico}
	for _, t := range m.calicoTiers {
		selected, unsure, pass := false, false, false
		var npDeny *sideResult
		var refs []ResourceRef
	policies:
		for _, pol := range t.policies {
			if pol.np {
				r := m.policySide(p, ingress, peer, port, dst)
				if r.reason == "no_policy" {
					continue
				}
				selected = true
				if r.verdict != reachDeny {
					return acc.apply(r)
				}
				npDeny = &r
				continue
			}
			pick := m.calicoPick(pol, p, ingress)
			if pick == matchNo {
				continue
			}
			selected, unsure = true, unsure || pick == matchMaybe
			refs = addRef(refs, pol.ref)
			rules := pol.egress
			if ingress {
				rules = pol.ingress
			}
			for i, r := range rules {
				hit, full, some, except := m.calicoHit(pol, r, p, ingress, peer, port, dst)
				if hit = both(hit, pick); hit == matchNo || r.action == "Log" {
					continue
				}
				step := sideResult{tier: tierCalico, rule: fmt.Sprintf("%s 계층 %d번째 규칙", t.name, i+1), policies: []ResourceRef{pol.ref}}
				if r.l7 {
					step.l7 = []string{"http"}
				}
				switch {
				case r.action == "Pass" && full && hit == matchYes:
					pass = true
					break policies
				case r.action == "Pass":
					continue
				case hit != matchYes:
					step.verdict, step.reason = reachUnknown, "unclear"
					return step
				case !full && r.action == "Allow":
					acc.ports, acc.except = append(acc.ports, some...), append(acc.except, except...)
					acc.refs = addRef(acc.refs, pol.ref)
				case !full:
					acc.except = append(acc.except, some...)
					acc.refs = addRef(acc.refs, pol.ref)
				case r.action == "Allow":
					step.verdict, step.reason = reachAllow, "allowed"
					if len(except) > 0 {
						step.verdict, step.except = reachLimited, except
					}
					return acc.apply(step)
				default: // Deny
					step.verdict, step.reason = reachDeny, "denied"
					return step
				}
			}
		}
		switch {
		case pass, !selected:
			continue
		case unsure:
			return sideResult{verdict: reachUnknown, reason: "unclear", tier: tierCalico, rule: t.name + " 계층", policies: refs}
		case t.pass:
			continue
		case npDeny != nil:
			return acc.apply(*npDeny)
		}
		return acc.apply(sideResult{verdict: reachDeny, reason: "not_listed", tier: tierCalico, rule: t.name + " 계층", policies: refs})
	}
	return acc.apply(sideResult{verdict: reachAllow, reason: "no_policy"})
}
