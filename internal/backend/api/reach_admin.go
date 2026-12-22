package api

import (
	"cmp"
	"encoding/json"
	"slices"
	"strconv"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 관리자 정책 (policy.networking.k8s.io/v1alpha1). 클러스터 관리자가 NetworkPolicy 앞뒤에 두는 층이다.
//
//	AdminNetworkPolicy (priority 가 작은 것부터) → NetworkPolicy·Cilium 정책 → BaselineAdminNetworkPolicy → 허용
//
// AdminNetworkPolicy 에서 맞는 규칙의 Allow·Deny 가 곧 결과이고, Pass 면 NetworkPolicy 로 넘긴다.
// BaselineAdminNetworkPolicy 는 NetworkPolicy 가 고르지 않은 Pod 에만 쓰인다.

const (
	tierAdmin    = "admin"    // AdminNetworkPolicy
	tierBaseline = "baseline" // BaselineAdminNetworkPolicy
)

type adminPods struct {
	NamespaceSelector labelSelector `json:"namespaceSelector"`
	PodSelector       labelSelector `json:"podSelector"`
}

// adminPeer 는 대상과 상대 한 칸이다. 넷 가운데 하나만 있다.
type adminPeer struct {
	Namespaces *labelSelector `json:"namespaces"`
	Pods       *adminPods     `json:"pods"`
	Nodes      *labelSelector `json:"nodes"`    // egress 만
	Networks   []string       `json:"networks"` // egress 만
}

type adminPortJSON struct {
	PortNumber *struct {
		Protocol string `json:"protocol"`
		Port     int    `json:"port"`
	} `json:"portNumber"`
	NamedPort *string `json:"namedPort"`
	PortRange *struct {
		Protocol string `json:"protocol"`
		Start    int    `json:"start"`
		End      int    `json:"end"`
	} `json:"portRange"`
}

type adminRuleJSON struct {
	Name   string          `json:"name"`
	Action string          `json:"action"`
	From   []adminPeer     `json:"from"`
	To     []adminPeer     `json:"to"`
	Ports  []adminPortJSON `json:"ports"`
}

type adminRule struct {
	name, action string
	peers        []adminPeer
	ports        []portSpec // 비어 있으면 모든 포트
}

type adminPolicy struct {
	ref             ResourceRef
	tier            string
	priority        int
	subject         adminPeer
	ingress, egress []adminRule
}

func adminPolicyOf(r store.ResourceRow) (adminPolicy, bool) {
	var d struct {
		Spec struct {
			Priority int             `json:"priority"`
			Subject  adminPeer       `json:"subject"`
			Ingress  []adminRuleJSON `json:"ingress"`
			Egress   []adminRuleJSON `json:"egress"`
		} `json:"spec"`
	}
	if r.Truncated || json.Unmarshal(r.StatusJSON, &d) != nil || (d.Spec.Subject.Namespaces == nil && d.Spec.Subject.Pods == nil) {
		return adminPolicy{}, false
	}
	p := adminPolicy{ref: refOf(r), tier: tierAdmin, priority: d.Spec.Priority, subject: d.Spec.Subject}
	if r.Kind == "BaselineAdminNetworkPolicy" {
		p.tier = tierBaseline
	}
	conv := func(list []adminRuleJSON, ingress bool) []adminRule {
		out := make([]adminRule, 0, len(list))
		for i, x := range list {
			rule := adminRule{name: cmp.Or(x.Name, strconv.Itoa(i+1)+"번째 규칙"), action: x.Action, peers: x.To}
			if ingress {
				rule.peers = x.From
			}
			for _, pt := range x.Ports {
				switch {
				case pt.PortNumber != nil:
					rule.ports = append(rule.ports, portSpec{proto: cmp.Or(pt.PortNumber.Protocol, "TCP"), lo: pt.PortNumber.Port, hi: pt.PortNumber.Port})
				case pt.PortRange != nil:
					rule.ports = append(rule.ports, portSpec{proto: cmp.Or(pt.PortRange.Protocol, "TCP"), lo: pt.PortRange.Start, hi: max(pt.PortRange.Start, pt.PortRange.End)})
				case pt.NamedPort != nil:
					rule.ports = append(rule.ports, portSpec{name: *pt.NamedPort})
				}
			}
			out = append(out, rule)
		}
		return out
	}
	p.ingress, p.egress = conv(d.Spec.Ingress, true), conv(d.Spec.Egress, false)
	return p, true
}

// sortAdmin 은 계산 순서다: priority 가 작은 것부터, 같으면 이름 순 (같은 priority 의 순서는 정해져 있지 않아 이름으로 고정한다).
func sortAdmin(list []adminPolicy) {
	slices.SortStableFunc(list, func(a, b adminPolicy) int {
		return cmp.Or(cmp.Compare(a.priority, b.priority), cmp.Compare(a.ref.Name, b.ref.Name))
	})
}

// adminPick 은 Pod p 가 관리자 정책의 대상인지다.
func (m *reachModel) adminPick(sel adminPeer, p *reachPod) match {
	nsOf := func(ns string) func(string) (string, bool, bool) {
		return func(k string) (string, bool, bool) { return m.nsLabel(ns, k) }
	}
	switch {
	case sel.Namespaces != nil:
		return selectorMatch(*sel.Namespaces, nsOf(p.row.Namespace))
	case sel.Pods != nil:
		return both(selectorMatch(sel.Pods.NamespaceSelector, nsOf(p.row.Namespace)), selectorMatch(sel.Pods.PodSelector, p.facts.label))
	}
	return matchNo
}

// adminPeerMatch 는 상대가 규칙의 칸 하나에 맞는지다.
func (m *reachModel) adminPeerMatch(x adminPeer, peer reachPeer) match {
	switch {
	case x.Namespaces != nil, x.Pods != nil:
		if peer.pod == nil || peer.pod.host {
			return matchNo
		}
		return m.adminPick(x, peer.pod)
	case x.Nodes != nil:
		// 노드의 라벨과 주소는 계산에 쓰지 않는다. 노드에서 도는 Pod 나 밖의 주소면 맞을 수도 있다.
		if peer.pod == nil || peer.pod.host {
			return matchMaybe
		}
		return matchNo
	case len(x.Networks) > 0:
		out := matchNo
		for _, n := range x.Networks {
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
	return matchNo
}

// adminSide 는 한 층(관리자 또는 기준선)의 판정이다. decided 가 false 면 이 층은 정하지 않았다 (맞는 규칙이 없거나 Pass).
// 포트를 정하지 않은 물음에서 포트가 정해진 규칙은 결과를 정하지 않고 그 포트만 ports(Allow)·except(Deny)에 남긴다.
type adminResult struct {
	decided bool
	res     sideResult
	ports   []portSpec
	except  []portSpec
	refs    []ResourceRef
}

func (m *reachModel) adminSide(list []adminPolicy, p *reachPod, ingress bool, peer reachPeer, port *portSpec, dst *reachPod) adminResult {
	var out adminResult
	for _, pol := range list {
		picked := m.adminPick(pol.subject, p)
		if picked == matchNo {
			continue
		}
		rules := pol.egress
		if ingress {
			rules = pol.ingress
		}
		for _, r := range rules {
			hit := matchNo
			for _, x := range r.peers {
				hit = better(hit, m.adminPeerMatch(x, peer))
			}
			if hit = both(hit, picked); hit == matchNo {
				continue
			}
			full := len(r.ports) == 0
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
					} else {
						some = append(some, s)
					}
				}
				if port != nil {
					if hit = both(hit, covered); hit == matchNo {
						continue
					}
					full = true
				} else if len(some) == 0 {
					continue
				}
			}
			step := sideResult{tier: pol.tier, rule: r.name, policies: []ResourceRef{pol.ref}}
			switch {
			case r.action == "Pass" && full && hit == matchYes:
				// 이 정책의 남은 규칙과 같은 층의 뒤 정책을 건너뛰고 NetworkPolicy 로 넘긴다
				out.refs = addRef(out.refs, pol.ref)
				return out
			case r.action == "Pass":
				continue
			case hit != matchYes:
				// 맞을지 모르는 규칙이 결과를 정할 수 있다
				step.verdict, step.reason = reachUnknown, "unclear"
				out.decided, out.res = true, step
				return out
			case !full && r.action == "Allow":
				out.ports = append(out.ports, some...)
				out.refs = addRef(out.refs, pol.ref)
			case !full:
				out.except = append(out.except, some...)
				out.refs = addRef(out.refs, pol.ref)
			case r.action == "Allow":
				step.verdict, step.reason = reachAllow, "allowed"
				out.decided, out.res = true, step
				return out
			default: // Deny
				step.verdict, step.reason = reachDeny, "denied"
				out.decided, out.res = true, step
				return out
			}
		}
	}
	return out
}

// withAdmin 은 NetworkPolicy 층의 결과 앞뒤에 관리자 층을 얹는다.
func (m *reachModel) withAdmin(p *reachPod, ingress bool, peer reachPeer, port *portSpec, dst *reachPod, inner func() sideResult) sideResult {
	if len(m.admin)+len(m.baseline) == 0 {
		return inner()
	}
	top := m.adminSide(m.admin, p, ingress, peer, port, dst)
	if top.decided {
		return top.res
	}
	res := inner()
	if res.reason == "no_policy" {
		if low := m.adminSide(m.baseline, p, ingress, peer, port, dst); low.decided {
			res = low.res
		} else if len(low.ports)+len(low.except) > 0 {
			top.ports, top.except = append(top.ports, low.ports...), append(top.except, low.except...)
			top.refs = append(top.refs, low.refs...)
		}
	}
	// 포트를 정한 관리자 규칙: Allow 한 포트는 아래 층이 막아도 열리고, Deny 한 포트는 아래 층이 열어도 막힌다.
	if len(top.ports) > 0 && res.verdict == reachDeny {
		return sideResult{verdict: reachLimited, reason: "allowed", tier: tierAdmin, policies: top.refs, ports: top.ports}
	}
	if len(top.except) > 0 && (res.verdict == reachAllow || res.verdict == reachLimited) {
		res.verdict, res.except = reachLimited, append(res.except, top.except...)
		for _, r := range top.refs {
			res.policies = addRef(res.policies, r)
		}
	}
	if len(top.ports) > 0 && res.verdict == reachLimited && len(res.ports) > 0 {
		res.ports = append(res.ports, top.ports...)
	}
	return res
}
