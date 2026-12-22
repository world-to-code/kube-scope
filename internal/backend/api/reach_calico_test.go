package api

import (
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func cnp(ns, name, spec string) store.ResourceRow {
	return rawRow("calico-"+ns+"-"+name, "NetworkPolicy.crd.projectcalico.org", ns, name, `{"spec":{`+spec+`}}`)
}

func gnp(name, spec string) store.ResourceRow {
	return rawRow("gnp-"+name, "GlobalNetworkPolicy.crd.projectcalico.org", "", name, `{"spec":{`+spec+`}}`)
}

func tier(name, spec string) store.ResourceRow {
	return rawRow("tier-"+name, "Tier.crd.projectcalico.org", "", name, `{"spec":{`+spec+`}}`)
}

// Calico 문서의 예제처럼: 계층 순서, 정책 order, 첫 번째로 맞는 규칙, Pass, 계층 끝의 차단, default 계층의 NetworkPolicy.
func TestReachCalico(t *testing.T) {
	security := tier("security", `"order":100`)
	passTier := tier("platform", `"order":200,"defaultAction":"Pass"`)
	toDB := `"selector":"app == 'db'","types":["Ingress"]`
	fromWeb := `"source":{"namespaceSelector":"projectcalico.org/name == 'shop'","selector":"app == 'web'"}`
	for name, c := range map[string]struct {
		policies []store.ResourceRow
		want     string
	}{
		"Calico Deny": {[]store.ResourceRow{cnp("pay", "deny-web", toDB+`,"ingress":[{"action":"Deny",`+fromWeb+`}]`)}, "deny calico default 계층 1번째 규칙"},
		"앞 계층의 Deny 가 이긴다": {[]store.ResourceRow{security,
			gnp("security.block", `"tier":"security","order":10,`+toDB+`,"ingress":[{"action":"Deny",`+fromWeb+`}]`),
			cnp("pay", "allow-all", toDB+`,"ingress":[{"action":"Allow"}]`)}, "deny calico security 계층 1번째 규칙"},
		"Pass 는 다음 계층으로": {[]store.ResourceRow{security,
			gnp("security.pass", `"tier":"security",`+toDB+`,"ingress":[{"action":"Pass"}]`),
			cnp("pay", "allow-web", toDB+`,"ingress":[{"action":"Allow",`+fromWeb+`}]`)}, "allow calico default 계층 1번째 규칙"},
		"계층에서 고른 정책에 맞는 규칙이 없으면 막힌다": {[]store.ResourceRow{security,
			gnp("security.other", `"tier":"security",`+toDB+`,"ingress":[{"action":"Allow","source":{"selector":"app == 'nope'"}}]`)}, "deny calico security 계층"},
		"defaultAction Pass 면 다음 계층으로": {[]store.ResourceRow{passTier,
			gnp("platform.other", `"tier":"platform",`+toDB+`,"ingress":[{"action":"Allow","source":{"selector":"app == 'nope'"}}]`)}, "allow"},
		"같은 계층에서는 order 가 작은 것이 먼저": {[]store.ResourceRow{
			cnp("pay", "b-allow", `"order":5,`+toDB+`,"ingress":[{"action":"Allow"}]`),
			cnp("pay", "a-deny", `"order":50,`+toDB+`,"ingress":[{"action":"Deny"}]`)}, "allow calico default 계층 1번째 규칙"},
		"NetworkPolicy 는 order 1000 자리": {[]store.ResourceRow{
			cnp("pay", "late-deny", `"order":2000,`+toDB+`,"ingress":[{"action":"Deny"}]`),
			npol("pay", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{}]}`)}, "allow"},
		"NetworkPolicy 가 허용하지 않으면 뒤 Calico 정책을 본다": {[]store.ResourceRow{
			cnp("pay", "late-allow", `"order":2000,`+toDB+`,"ingress":[{"action":"Allow",`+fromWeb+`}]`),
			npol("pay", `{"podSelector":{},"policyTypes":["Ingress"]}`)}, "allow calico default 계층 1번째 규칙"},
		"Log 는 넘어간다": {[]store.ResourceRow{cnp("pay", "log", toDB+`,"ingress":[{"action":"Log"},{"action":"Deny"}]`)}, "deny calico default 계층 2번째 규칙"},
		"포트를 정한 Deny": {[]store.ResourceRow{cnp("pay", "ssh", toDB+`,"ingress":[{"action":"Deny","protocol":"TCP","destination":{"ports":[22]}},{"action":"Allow"}]`)}, "limited calico default 계층 2번째 규칙 -22/TCP"},
		"범위 포트 Allow": {[]store.ResourceRow{cnp("pay", "pg", toDB+`,"ingress":[{"action":"Allow","protocol":"TCP","destination":{"ports":["5432:5433"]}}]`)}, "limited 5432-5433/TCP"},
		"nets":        {[]store.ResourceRow{cnp("pay", "nets", toDB+`,"ingress":[{"action":"Deny","source":{"nets":["10.0.0.0/30"]}}]`)}, "deny calico default 계층 1번째 규칙"},
		"notNets":     {[]store.ResourceRow{cnp("pay", "notnets", toDB+`,"ingress":[{"action":"Deny","source":{"notNets":["10.0.0.0/30"]}}]`)}, "deny calico default 계층"},
		"서비스 계정은 모른다": {[]store.ResourceRow{cnp("pay", "sa", toDB+`,"ingress":[{"action":"Allow","source":{"serviceAccounts":{"names":["web"]}}}]`)}, "unknown calico default 계층 1번째 규칙"},
		"호스트 정책은 Pod 와 상관없다": {[]store.ResourceRow{gnp("host", `"preDNAT":true,`+toDB+`,"ingress":[{"action":"Deny"}]`)}, "allow"},
		"다른 네임스페이스 정책은 고르지 않는다": {[]store.ResourceRow{cnp("shop", "x", `"selector":"all()","types":["Ingress"],"ingress":[{"action":"Deny"}]`)}, "allow"},
	} {
		m := newReachModel(NewState(t0, append(reachRows(c.policies...), idle)))
		r := m.between(podOf(m, "web"), podOf(m, "db"), nil)
		side := r.in
		got := r.verdict
		if side.tier != "" {
			got += " " + side.tier + " " + side.rule
		}
		if len(r.ports) > 0 {
			got = r.verdict + " " + strings.Join(portStrings(r.ports), ",")
		}
		if len(r.except) > 0 {
			got += " -" + strings.Join(portStrings(r.except), ",")
		}
		if got = strings.TrimSpace(got); got != c.want {
			t.Errorf("%s: %s, 기대 %s", name, got, c.want)
		}
	}
}

// 정해진 포트로 물으면 프로토콜과 포트까지 맞춘다.
func TestReachCalicoPort(t *testing.T) {
	pol := cnp("pay", "pg", `"selector":"app == 'db'","ingress":[{"action":"Allow","protocol":"TCP","destination":{"ports":[5432]}}]`)
	m := newReachModel(NewState(t0, append(reachRows(pol), idle)))
	groups := m.groups()
	for port, want := range map[int]string{5432: reachAllow, 22: reachDeny} {
		if r := m.check(m.find(groups, "web"), groups, "10.0.0.3", port, "TCP"); r.Verdict != want {
			t.Errorf("%d: %s, 기대 %s", port, r.Verdict, want)
		}
	}
	if r := m.check(m.find(groups, "web"), groups, "10.0.0.3", 5432, "UDP"); r.Verdict != reachDeny {
		t.Errorf("UDP: %s", r.Verdict)
	}
}

// 지키는 것이 Cilium 이면 Calico 정책은 계산에서 빠진다.
func TestReachCalicoUnenforced(t *testing.T) {
	cilium := rawRow("cilium", "Pod", "kube-system", "cilium-abc", `{"status":{"phase":"Running"},"spec":{"containers":[{"name":"cilium-agent","image":"quay.io/cilium/cilium:v1.16.0"}]}}`)
	deny := cnp("pay", "deny", `"selector":"all()","ingress":[{"action":"Deny"}]`)
	m := NewState(t0, append(reachRows(deny, cilium), idle)).Reach(nil, "web")
	if len(m.Unenforced) != 1 {
		t.Fatalf("%+v", m.Unenforced)
	}
}
