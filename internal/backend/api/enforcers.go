package api

import (
	"encoding/json"
	"slices"
	"strings"
)

// 네트워크 정책을 실제로 지키는 것. 같은 정책이라도 지키는 것이 없으면 모두 통하고,
// 지키는 것이 모르는 정책(예: Calico 만 있는 클러스터의 CiliumNetworkPolicy)은 적용되지 않는다.
// 모은 Pod 의 컨테이너 이름과 이미지, 노드의 kubelet 판으로 찾는다. 컨테이너 인자와 env 는 읽지 않는다.

// ReachEnforcement 는 통신 확인 맨 위에 적는 한 줄이다.
type ReachEnforcement struct {
	// found: 지키는 것을 찾았다. none: 돌고 있는 Pod 를 봤지만 찾지 못했다. unknown: 판단할 Pod 가 없다.
	State     string          `json:"state"`
	Enforcers []ReachEnforcer `json:"enforcers"`
	// 망만 맡고 정책은 지키지 않는 CNI (Flannel 등). 지키는 것이 없을 때 이유로 보인다.
	NetworkOnly []string `json:"networkOnly"`
	Looked      []string `json:"looked"` // 찾아본 것
}

type ReachEnforcer struct {
	Name   string       `json:"name"`
	Knows  []string     `json:"knows"`  // 지키는 정책 종류
	Source *ResourceRef `json:"source"` // 찾은 근거 (DaemonSet, 없으면 Pod 나 Node)
	Note   string       `json:"note,omitempty"`
}

type enforcerRule struct {
	name       string
	containers []string // 컨테이너 이름
	images     []string // 이미지 저장소의 끝 (태그와 레지스트리를 뗀 뒤)
	knows      []string
	note       string
}

var (
	knowsNP     = []string{"NetworkPolicy"}
	knowsCilium = []string{"NetworkPolicy", "CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy"}

	enforcerRules = []enforcerRule{
		{name: "Cilium", containers: []string{"cilium-agent"}, images: []string{"cilium/cilium"}, knows: knowsCilium},
		{name: "Calico", containers: []string{"calico-node"}, images: []string{"calico/node"}, knows: []string{"NetworkPolicy", "Calico 정책", "AdminNetworkPolicy", "BaselineAdminNetworkPolicy"},
			note: "AdminNetworkPolicy 는 Calico 3.30 부터 지킵니다."},
		{name: "Antrea", containers: []string{"antrea-agent"}, images: []string{"antrea/antrea-agent-ubuntu", "antrea/antrea-agent", "antrea/antrea-ubuntu"}, knows: []string{"NetworkPolicy", "Antrea 정책", "AdminNetworkPolicy", "BaselineAdminNetworkPolicy"},
			note: "AdminNetworkPolicy 는 Antrea 1.13 부터, 기능 게이트 AdminNetworkPolicy 를 켜야 지킵니다."},
		{name: "kube-router", images: []string{"cloudnativelabs/kube-router"}, knows: knowsNP, note: "방화벽 기능(--run-firewall, 기본 켬)을 끄면 지키지 않습니다. 인자는 읽지 않습니다."},
		{name: "AWS VPC CNI 정책 에이전트", containers: []string{"aws-network-policy-agent"}, knows: knowsNP, note: "aws-node 의 enable-network-policy 를 켜야 지킵니다. 설정 값은 읽지 않습니다."},
		{name: "Azure NPM", containers: []string{"azure-npm"}, knows: knowsNP},
		{name: "Weave Net", containers: []string{"weave-npc"}, knows: knowsNP},
		{name: "kindnet", images: []string{"kindest/kindnetd"}, knows: knowsNP, note: "예전 판의 kindnetd 는 정책을 지키지 않습니다. 이미지 판을 확인하세요."},
	}
	networkOnly = []enforcerRule{
		{name: "Flannel", containers: []string{"kube-flannel"}, images: []string{"flannel/flannel", "flannelcni-flannel", "coreos/flannel"}},
	}
)

// repo 는 이미지에서 태그·다이제스트를 뗀 저장소 경로다.
func repo(image string) string {
	image, _, _ = strings.Cut(image, "@")
	if i := strings.LastIndexByte(image, ':'); i > strings.LastIndexByte(image, '/') {
		image = image[:i]
	}
	return image
}

func (r enforcerRule) hit(name, image string) bool {
	if slices.Contains(r.containers, name) {
		return true
	}
	rp := repo(image)
	for _, s := range r.images {
		if rp == s || strings.HasSuffix(rp, "/"+s) {
			return true
		}
	}
	return false
}

func enforcement(s *State) ReachEnforcement {
	out := ReachEnforcement{Enforcers: []ReachEnforcer{}, NetworkOnly: []string{}}
	for _, r := range enforcerRules {
		out.Looked = append(out.Looked, r.name)
	}
	out.Looked = append(out.Looked, "k3s 내장 정책 컨트롤러")
	seen := map[string]bool{}
	running := 0
	add := func(e ReachEnforcer) {
		if !seen[e.Name] {
			seen[e.Name] = true
			out.Enforcers = append(out.Enforcers, e)
		}
	}
	for _, r := range s.Rows {
		switch r.Kind {
		case "Pod":
			var p struct {
				Status struct {
					Phase string `json:"phase"`
				} `json:"status"`
				Spec struct {
					Containers []struct {
						Name  string `json:"name"`
						Image string `json:"image"`
					} `json:"containers"`
				} `json:"spec"`
			}
			if r.Truncated || json.Unmarshal(r.StatusJSON, &p) != nil || p.Status.Phase == "Succeeded" || p.Status.Phase == "Failed" {
				continue
			}
			running++
			src := refOf(r)
			if o, ok := s.owner[r.UID]; ok {
				if d, ok := s.Get(o); ok && d.Kind == "DaemonSet" {
					src = refOf(d)
				}
			}
			for _, c := range p.Spec.Containers {
				for _, rule := range enforcerRules {
					if rule.hit(c.Name, c.Image) {
						ref := src
						add(ReachEnforcer{Name: rule.name, Knows: rule.knows, Source: &ref, Note: rule.note})
						break
					}
				}
				for _, rule := range networkOnly {
					if rule.hit(c.Name, c.Image) && !slices.Contains(out.NetworkOnly, rule.name) {
						out.NetworkOnly = append(out.NetworkOnly, rule.name)
					}
				}
			}
		case "Node":
			var n struct {
				Status struct {
					NodeInfo struct {
						KubeletVersion string `json:"kubeletVersion"`
					} `json:"nodeInfo"`
				} `json:"status"`
			}
			if json.Unmarshal(r.StatusJSON, &n) == nil && strings.Contains(n.Status.NodeInfo.KubeletVersion, "+k3s") {
				ref := refOf(r)
				add(ReachEnforcer{Name: "k3s 내장 정책 컨트롤러", Knows: knowsNP, Source: &ref,
					Note: "k3s 는 kube-router 의 정책 컨트롤러를 바이너리 안에 둡니다. --disable-network-policy 로 띄웠으면 지키지 않습니다."})
			}
		}
	}
	switch {
	case len(out.Enforcers) > 0:
		out.State = "found"
	case running == 0:
		out.State = "unknown"
	default:
		out.State = "none"
	}
	return out
}

// knows 는 정책 종류 kind 를 계산에 넣을지다. 지키는 것을 찾았으면 그 가운데 하나라도 아는 종류만, 못 찾았으면 모두 넣는다
// (그때 결과는 "정책상" 의 계산이다).
func (e ReachEnforcement) knows(kind string) bool {
	if e.State != "found" {
		return true
	}
	return slices.ContainsFunc(e.Enforcers, func(x ReachEnforcer) bool { return slices.Contains(x.Knows, kind) })
}
