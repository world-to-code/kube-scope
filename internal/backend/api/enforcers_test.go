package api

import (
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestEnforcement(t *testing.T) {
	pod := func(uid, name, ctr, image string) store.ResourceRow {
		return rawRow(uid, "Pod", "kube-system", name, `{"status":{"phase":"Running"},"spec":{"containers":[{"name":"`+ctr+`","image":"`+image+`"}]}}`)
	}
	cases := map[string]struct {
		rows  []store.ResourceRow
		state string
		names []string
		net   []string
	}{
		"Calico 이미지":            {[]store.ResourceRow{pod("p", "calico-node-x", "node", "docker.io/calico/node:v3.28.0")}, "found", []string{"Calico"}, nil},
		"Cilium 다이제스트":          {[]store.ResourceRow{pod("p", "c", "agent", "quay.io/cilium/cilium:v1.16.1@sha256:abc")}, "found", []string{"Cilium"}, nil},
		"이름을 바꾼 Antrea 컨테이너":    {[]store.ResourceRow{pod("p", "x", "antrea-agent", "registry.local/net/agent:1")}, "found", []string{"Antrea"}, nil},
		"Flannel 만":             {[]store.ResourceRow{pod("p", "kube-flannel-ds-x", "kube-flannel", "ghcr.io/flannel-io/flannel:v0.25.1")}, "none", nil, []string{"Flannel"}},
		"Canal":                 {[]store.ResourceRow{pod("p", "canal-x", "calico-node", "calico/node:v3"), pod("q", "canal-y", "kube-flannel", "flannel/flannel:v0.24")}, "found", []string{"Calico"}, []string{"Flannel"}},
		"aws-node 에 정책 에이전트 없음": {[]store.ResourceRow{pod("p", "aws-node-x", "aws-node", "602401143452.dkr.ecr.us-west-2.amazonaws.com/amazon-k8s-cni:v1.18")}, "none", nil, nil},
		"k3s 노드":                {[]store.ResourceRow{pod("p", "coredns", "coredns", "rancher/mirrored-coredns-coredns:1.11"), rawRow("n", "Node", "", "w1", `{"status":{"nodeInfo":{"kubeletVersion":"v1.30.4+k3s1"}}}`)}, "found", []string{"k3s 내장 정책 컨트롤러"}, nil},
		"Pod 가 없다":              {nil, "unknown", nil, nil},
	}
	for name, c := range cases {
		got := enforcement(NewState(t0, c.rows))
		var names []string
		for _, e := range got.Enforcers {
			names = append(names, e.Name)
		}
		if got.State != c.state || len(names) != len(c.names) || (len(names) > 0 && names[0] != c.names[0]) || len(got.NetworkOnly) != len(c.net) {
			t.Errorf("%s: %s %v %v", name, got.State, names, got.NetworkOnly)
		}
	}
}

func TestEnforcerSourceIsDaemonSet(t *testing.T) {
	st := NewState(t0, []store.ResourceRow{
		rawRow("ds", "DaemonSet", "kube-system", "cilium", `{}`),
		func() store.ResourceRow {
			r := rawRow("p", "Pod", "kube-system", "cilium-x", `{"status":{"phase":"Running"},"spec":{"containers":[{"name":"cilium-agent","image":"quay.io/cilium/cilium:v1.16"}]}}`)
			r.OwnerRefs = []store.OwnerRef{{UID: "ds", Controller: true}}
			return r
		}(),
	})
	got := enforcement(st)
	if len(got.Enforcers) != 1 || got.Enforcers[0].Source == nil || got.Enforcers[0].Source.Kind != "DaemonSet" {
		t.Errorf("%+v", got.Enforcers)
	}
}
