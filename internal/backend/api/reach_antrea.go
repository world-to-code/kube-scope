package api

import (
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Antrea 정책 (crd.antrea.io/v1beta1). 계층(Tier)의 priority 순, 계층 안에서는 정책 priority 순, 그다음 규칙 순서로
// 첫 번째로 맞는 규칙이 정한다. Calico 와 달리 계층 끝에서 막지 않는다.
//
//	Emergency(50) … Application(250) ─ Allow·Drop·Reject 면 끝, Pass 면 남은 계층을 건너뛰고 NetworkPolicy 로
//	NetworkPolicy·Cilium 정책
//	Baseline(253) ─ NetworkPolicy 가 고르지 않은 Pod 에만 (Pass 뒤에도)

const (
	tierAntrea            = "antrea"
	antreaBaselinePrio    = 253
	antreaApplicationTier = "application"
)

var antreaBuiltinTiers = map[string]int{"emergency": 50, "securityops": 100, "networkops": 150, "platform": 200, "application": 250, "baseline": 253}

type antreaPeerJSON struct {
	PodSelector       *labelSelector `json:"podSelector"`
	NamespaceSelector *labelSelector `json:"namespaceSelector"`
	Namespaces        *struct {
		Match string `json:"match"`
	} `json:"namespaces"`
	IPBlock        *cidrBlock      `json:"ipBlock"`
	FQDN           string          `json:"fqdn"`
	Group          string          `json:"group"`
	ServiceAccount json.RawMessage `json:"serviceAccount"`
	NodeSelector   json.RawMessage `json:"nodeSelector"`
	Service        json.RawMessage `json:"service"`
	Scope          string          `json:"scope"`
}

type antreaRuleJSON struct {
	Name      string           `json:"name"`
	Action    string           `json:"action"`
	From      []antreaPeerJSON `json:"from"`
	To        []antreaPeerJSON `json:"to"`
	AppliedTo []antreaPeerJSON `json:"appliedTo"`
	Ports     []struct {
		Protocol string          `json:"protocol"`
		Port     json.RawMessage `json:"port"`
		EndPort  int             `json:"endPort"`
	} `json:"ports"`
	Protocols   json.RawMessage `json:"protocols"`
	ToServices  json.RawMessage `json:"toServices"`
	L7Protocols json.RawMessage `json:"l7Protocols"`
}

type antreaRule struct {
	name, action string
	peers        []antreaPeerJSON
	appliedTo    []antreaPeerJSON // 규칙마다 정한 대상. 없으면 정책의 것
	ports        []portSpec
	otherProto   bool // ICMP 같은 프로토콜만 정했다
	unsure       bool // 해석하지 않는 조건 (toServices)
	l7           bool
}

type antreaPolicy struct {
	ref             ResourceRef
	tier            string
	tierPrio        int
	priority        float64
	cluster         bool
	namespace       string
	appliedTo       []antreaPeerJSON
	ingress, egress []antreaRule
}

func rawSet(raw json.RawMessage) bool { return len(raw) > 0 && string(raw) != "null" }

func antreaPolicyOf(r store.ResourceRow, tierPrio map[string]int) (antreaPolicy, bool) {
	var d struct {
		Spec struct {
			Tier      string           `json:"tier"`
			Priority  float64          `json:"priority"`
			AppliedTo []antreaPeerJSON `json:"appliedTo"`
			Ingress   []antreaRuleJSON `json:"ingress"`
			Egress    []antreaRuleJSON `json:"egress"`
		} `json:"spec"`
	}
	if r.Truncated || json.Unmarshal(r.StatusJSON, &d) != nil {
		return antreaPolicy{}, false
	}
	s := d.Spec
	tier := strings.ToLower(cmp.Or(s.Tier, antreaApplicationTier))
	prio, known := tierPrio[tier]
	if !known {
		return antreaPolicy{}, false // 모르는 계층: 순서를 알 수 없다
	}
	p := antreaPolicy{ref: refOf(r), tier: tier, tierPrio: prio, priority: s.Priority, cluster: r.Namespace == "", namespace: r.Namespace, appliedTo: s.AppliedTo}
	conv := func(list []antreaRuleJSON, ingress bool) []antreaRule {
		out := make([]antreaRule, 0, len(list))
		for i, j := range list {
			rule := antreaRule{name: cmp.Or(j.Name, strconv.Itoa(i+1)+"번째 규칙"), action: j.Action, peers: j.To, appliedTo: j.AppliedTo,
				otherProto: rawSet(j.Protocols), unsure: rawSet(j.ToServices), l7: rawSet(j.L7Protocols)}
			if ingress {
				rule.peers = j.From
			}
			for _, pt := range j.Ports {
				rule.ports = append(rule.ports, parsePort(pt.Port, pt.EndPort, pt.Protocol, "TCP"))
			}
			out = append(out, rule)
		}
		return out
	}
	p.ingress, p.egress = conv(s.Ingress, true), conv(s.Egress, false)
	return p, true
}

// antreaTierPrios 는 계층 이름과 priority 다. 모은 Tier 가 있으면 그것을, 없으면 Antrea 가 만드는 기본 계층을 쓴다.
func antreaTierPrios(tiers []store.ResourceRow) map[string]int {
	out := maps.Clone(antreaBuiltinTiers)
	for _, r := range tiers {
		var d struct {
			Spec struct {
				Priority int `json:"priority"`
			} `json:"spec"`
		}
		if json.Unmarshal(r.StatusJSON, &d) == nil {
			out[strings.ToLower(r.Name)] = d.Spec.Priority
		}
	}
	return out
}

// sortAntrea 는 계산 순서다: 계층 priority, 정책 priority, 같은 자리면 클러스터 정책이 네임스페이스 정책보다 먼저, 그다음 이름.
func sortAntrea(list []antreaPolicy) {
	slices.SortStableFunc(list, func(a, b antreaPolicy) int {
		clusterFirst := func(x antreaPolicy) int {
			if x.cluster {
				return 0
			}
			return 1
		}
		return cmp.Or(cmp.Compare(a.tierPrio, b.tierPrio), cmp.Compare(a.priority, b.priority), cmp.Compare(clusterFirst(a), clusterFirst(b)), cmp.Compare(a.ref.Name, b.ref.Name))
	})
}

// antreaSelect 는 대상·상대 한 칸이 Pod x 에 맞는지다. self 는 정책이 적용되는 Pod 로, namespaces.match: Self 의 기준이다.
func (m *reachModel) antreaSelect(pol antreaPolicy, e antreaPeerJSON, x reachPeer, self *reachPod) match {
	switch {
	case e.IPBlock != nil:
		if x.pod != nil {
			if !x.pod.ip.IsValid() {
				return matchMaybe
			}
			return e.IPBlock.contains(x.pod.ip)
		}
		if x.ip.IsValid() {
			return e.IPBlock.contains(x.ip)
		}
		return nameInCIDR(*e.IPBlock)
	case e.FQDN != "":
		switch {
		case x.pod != nil:
			return matchNo
		case x.name != "":
			return yesNo(fqdnRule{MatchPattern: e.FQDN}.matches(x.name))
		}
		return matchMaybe // 주소가 그 이름의 것인지 모른다
	case e.Group != "", rawSet(e.ServiceAccount), rawSet(e.Service):
		if x.pod == nil && (e.Group == "" || x.ip.IsValid() || x.name != "") {
			return matchNo
		}
		return matchMaybe
	case rawSet(e.NodeSelector):
		if x.pod == nil || x.pod.host {
			return matchMaybe
		}
		return matchNo
	}
	if x.pod == nil || x.pod.host {
		return matchNo
	}
	out := matchYes
	ns := x.pod.row.Namespace
	switch {
	case e.Namespaces != nil && e.Namespaces.Match == "Self":
		if self == nil || ns != self.row.Namespace {
			return matchNo
		}
	case e.Namespaces != nil:
		out = matchMaybe // SameLabels 등
	case e.NamespaceSelector != nil:
		out = selectorMatch(*e.NamespaceSelector, func(k string) (string, bool, bool) { return m.nsLabel(ns, k) })
	case !pol.cluster && ns != pol.namespace:
		return matchNo // 네임스페이스 정책에서 podSelector 만 적으면 같은 네임스페이스
	}
	if e.PodSelector != nil {
		out = both(out, selectorMatch(*e.PodSelector, x.pod.facts.label))
	}
	return out
}

func (m *reachModel) antreaApplied(pol antreaPolicy, list []antreaPeerJSON, p *reachPod) match {
	if !pol.cluster && p.row.Namespace != pol.namespace {
		return matchNo
	}
	if len(list) == 0 && !pol.cluster {
		return matchYes // 네임스페이스 정책: 비어 있으면 그 네임스페이스의 Pod 모두
	}
	out := matchNo
	for _, e := range list {
		out = better(out, m.antreaSelect(pol, e, reachPeer{pod: p}, nil))
	}
	return out
}

// antreaLayer 는 정책 목록을 차례로 본다. pass 면 Pass 규칙을 만나 남은 Antrea 정책을 건너뛴다. decided 면 res 가 결과다.
func (m *reachModel) antreaLayer(list []antreaPolicy, acc *partial, p *reachPod, ingress bool, peer reachPeer, port *portSpec, dst *reachPod) (res sideResult, decided, pass bool) {
	for _, pol := range list {
		rules := pol.egress
		if ingress {
			rules = pol.ingress
		}
		for i, r := range rules {
			applied := pol.appliedTo
			if len(r.appliedTo) > 0 {
				applied = r.appliedTo
			}
			pick := m.antreaApplied(pol, applied, p)
			if pick == matchNo {
				continue
			}
			hit := matchYes
			if len(r.peers) > 0 {
				hit = matchNo
				for _, e := range r.peers {
					hit = better(hit, m.antreaSelect(pol, e, peer, p))
				}
			}
			if hit = both(hit, pick); hit == matchNo {
				continue
			}
			if r.unsure {
				hit = both(hit, matchMaybe)
			}
			full := len(r.ports) == 0 && !r.otherProto
			var some []portSpec
			switch {
			case r.otherProto && port != nil:
				continue // ICMP 같은 것만 정한 규칙은 TCP·UDP 포트와 상관없다
			case r.otherProto:
				continue
			case !full && port != nil:
				covered := matchNo
				for _, spec := range r.ports {
					if s, ok := spec.resolve(dst); ok {
						covered = better(covered, s.covers(*port))
					}
				}
				if hit = both(hit, covered); hit == matchNo {
					continue
				}
				full = true
			case !full:
				for _, spec := range r.ports {
					if s, ok := spec.resolve(dst); ok {
						some = append(some, s)
					}
				}
				if len(some) == 0 {
					continue
				}
			}
			step := sideResult{tier: tierAntrea, rule: fmt.Sprintf("%s 계층 %s", pol.tier, ruleLabel(r.name, i)), policies: []ResourceRef{pol.ref}}
			if r.l7 {
				step.l7 = []string{"l7"}
			}
			switch {
			case r.action == "Pass" && full && hit == matchYes:
				acc.refs = addRef(acc.refs, pol.ref)
				return sideResult{}, false, true
			case r.action == "Pass":
				continue
			case hit != matchYes:
				step.verdict, step.reason = reachUnknown, "unclear"
				return step, true, false
			case !full && r.action == "Allow":
				acc.ports, acc.refs = append(acc.ports, some...), addRef(acc.refs, pol.ref)
			case !full:
				acc.except, acc.refs = append(acc.except, some...), addRef(acc.refs, pol.ref)
			case r.action == "Allow":
				step.verdict, step.reason = reachAllow, "allowed"
				return step, true, false
			default: // Drop, Reject
				step.verdict, step.reason = reachDeny, "denied"
				return step, true, false
			}
		}
	}
	return sideResult{}, false, false
}

func ruleLabel(name string, i int) string {
	if strings.HasSuffix(name, "번째 규칙") {
		return name
	}
	return fmt.Sprintf("규칙 %s(%d번째)", name, i+1)
}

// antreaSide 는 Antrea 계층과 그 사이의 NetworkPolicy 로 한쪽을 판정한다.
func (m *reachModel) antreaSide(p *reachPod, ingress bool, peer reachPeer, port *portSpec, dst *reachPod, inner func() sideResult) sideResult {
	acc := partial{tier: tierAntrea}
	res, decided, _ := m.antreaLayer(m.antreaTop, &acc, p, ingress, peer, port, dst)
	if decided {
		if res.verdict == reachAllow {
			return acc.apply(res)
		}
		return res
	}
	res = inner()
	if res.reason == "no_policy" {
		if low, ok, _ := m.antreaLayer(m.antreaBase, &acc, p, ingress, peer, port, dst); ok {
			return acc.apply(low)
		}
	}
	return acc.apply(res)
}
