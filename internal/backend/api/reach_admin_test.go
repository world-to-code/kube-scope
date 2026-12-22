package api

import (
	"fmt"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func anp(name string, priority int, spec string) store.ResourceRow {
	return rawRow("anp-"+name, "AdminNetworkPolicy", "", name, fmt.Sprintf(`{"spec":{"priority":%d,%s}}`, priority, spec))
}

func banp(spec string) store.ResourceRow {
	return rawRow("banp", "BaselineAdminNetworkPolicy", "", "default", `{"spec":{`+spec+`}}`)
}

// network-policy-api 의 예제처럼: 관리자 층의 Allow·Deny 가 NetworkPolicy 보다 먼저, Pass 는 NetworkPolicy 로,
// 기준선은 NetworkPolicy 가 고르지 않은 Pod 에만.
func TestReachAdminTiers(t *testing.T) {
	toPay := `"subject":{"namespaces":{"matchLabels":{"kubernetes.io/metadata.name":"pay"}}}`
	fromShop := `"from":[{"namespaces":{"matchLabels":{"team":"store"}}}]`
	denyShop := anp("deny-shop", 10, toPay+`,"ingress":[{"name":"no-shop","action":"Deny",`+fromShop+`}]`)
	allowShop := anp("allow-shop", 20, toPay+`,"ingress":[{"name":"shop","action":"Allow",`+fromShop+`}]`)
	passShop := anp("pass-shop", 5, toPay+`,"ingress":[{"name":"to-np","action":"Pass",`+fromShop+`}]`)
	npDeny := npol("pay", `{"podSelector":{},"policyTypes":["Ingress"]}`)
	for name, c := range map[string]struct {
		policies []store.ResourceRow
		want     string // 판정 [층 규칙]
	}{
		"관리자 Deny 는 NetworkPolicy 보다 먼저":     {[]store.ResourceRow{denyShop}, "deny admin no-shop"},
		"priority 가 작은 것이 이긴다":             {[]store.ResourceRow{denyShop, allowShop}, "deny admin no-shop"},
		"관리자 Allow 는 NetworkPolicy 가 막아도 통한다": {[]store.ResourceRow{allowShop, npDeny}, "allow admin shop"},
		"Pass 는 뒤 관리자 정책을 건너뛴다":            {[]store.ResourceRow{passShop, denyShop, npDeny}, "deny"},
		"Pass 뒤 NetworkPolicy 가 없으면 통한다":     {[]store.ResourceRow{passShop, denyShop}, "allow"},
		"기준선 Deny":                         {[]store.ResourceRow{banp(toPay + `,"ingress":[{"name":"base","action":"Deny",` + fromShop + `}]`)}, "deny baseline base"},
		"NetworkPolicy 가 고르면 기준선은 보지 않는다": {[]store.ResourceRow{banp(toPay + `,"ingress":[{"name":"base","action":"Deny",` + fromShop + `}]`),
			npol("pay", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{}]}`)}, "allow"},
		"대상이 아니면 보지 않는다": {[]store.ResourceRow{anp("other", 1, `"subject":{"pods":{"namespaceSelector":{},"podSelector":{"matchLabels":{"app":"nope"}}}},"ingress":[{"action":"Deny","from":[{"namespaces":{}}]}]`)}, "allow"},
		"포트를 정한 Deny 는 그 포트만": {[]store.ResourceRow{anp("ssh", 1, toPay+`,"ingress":[{"action":"Deny",`+fromShop+`,"ports":[{"portNumber":{"protocol":"TCP","port":22}}]}]`)}, "limited -22/TCP"},
		"포트를 정한 Allow 는 막힌 아래 층을 그 포트만 연다": {[]store.ResourceRow{anp("pg", 1, toPay+`,"ingress":[{"action":"Allow",`+fromShop+`,"ports":[{"portRange":{"protocol":"TCP","start":5432,"end":5433}}]}]`), npDeny},
			"limited 5432-5433/TCP admin"},
		"보내는 쪽의 networks": {[]store.ResourceRow{anp("egress", 1, `"subject":{"namespaces":{"matchLabels":{"team":"store"}}},"egress":[{"name":"no-pod-net","action":"Deny","to":[{"networks":["10.0.0.0/24"]}]}]`)}, "deny admin no-pod-net"},
	} {
		m := newReachModel(NewState(t0, append(reachRows(c.policies...), idle)))
		web, db := podOf(m, "web"), podOf(m, "db")
		r := m.between(web, db, nil)
		side := r.in
		if r.out.verdict != reachAllow {
			side = r.out
		}
		got := r.verdict
		if side.tier != "" {
			got += " " + side.tier
		}
		if side.rule != "" {
			got += " " + side.rule
		}
		if len(r.except) > 0 {
			got += " -" + strings.Join(portStrings(r.except), ",")
		}
		if len(r.ports) > 0 {
			got = r.verdict + " " + strings.Join(portStrings(r.ports), ",") + " " + side.tier
		}
		if got = strings.TrimSpace(got); got != c.want {
			t.Errorf("%s: %s, 기대 %s", name, got, c.want)
		}
	}
}

func podOf(m *reachModel, uid string) *reachPod {
	for _, p := range m.pods {
		if p.row.UID == uid {
			return p
		}
	}
	return nil
}

// 지키는 것이 AdminNetworkPolicy 를 모르면 (Cilium) 계산에서 빼고 따로 알린다.
func TestReachAdminUnenforced(t *testing.T) {
	cilium := rawRow("cilium", "Pod", "kube-system", "cilium-abc", `{"status":{"phase":"Running"},"spec":{"containers":[{"name":"cilium-agent","image":"quay.io/cilium/cilium:v1.16.0"}]}}`)
	deny := anp("deny-all", 1, `"subject":{"namespaces":{}},"ingress":[{"action":"Deny","from":[{"namespaces":{}}]}]`)
	m := NewState(t0, append(reachRows(deny, cilium), idle)).Reach(nil, "web")
	if len(m.Unenforced) != 1 || m.Unenforced[0].Name != "deny-all" {
		t.Fatalf("뺀 정책: %+v", m.Unenforced)
	}
	for _, p := range m.Out {
		if p.Target.UID == "db" && p.Verdict != reachAllow {
			t.Fatalf("Cilium 은 AdminNetworkPolicy 를 지키지 않는다: %+v", p)
		}
	}
}

// 결과를 정한 층과 규칙은 판정 단계에 실린다.
func TestReachAdminStep(t *testing.T) {
	deny := anp("deny-pay", 1, `"subject":{"namespaces":{"matchLabels":{"team":"money"}}},"ingress":[{"name":"no-web","action":"Deny","from":[{"pods":{"namespaceSelector":{},"podSelector":{"matchLabels":{"app":"web"}}}}]}]`)
	m := newReachModel(NewState(t0, append(reachRows(deny), idle)))
	groups := m.groups()
	r := m.check(m.find(groups, "web"), groups, "10.0.0.3", 5432, "TCP")
	var in *ReachStep
	for i := range r.Steps {
		if r.Steps[i].Kind == "ingress" {
			in = &r.Steps[i]
		}
	}
	if r.Verdict != reachDeny || in == nil || in.Tier != tierAdmin || in.Rule != "no-web" || len(in.Policies) != 1 || in.Policies[0].Name != "deny-pay" {
		t.Fatalf("%s %+v", r.Verdict, in)
	}
}

// Multus 로 붙은 보조 네트워크는 계산 밖이라 워크로드에 따로 적는다.
func TestReachSecondaryNetworks(t *testing.T) {
	pod := reachPodRow("nfv", "shop", `{"app":"nfv"}`, `,"podIP":"10.0.0.9"`)
	pod.StatusJSON = []byte(strings.Replace(string(pod.StatusJSON), `"spec":{`, `"spec":{"networks":[{"name":"shop/macvlan","interface":"net1"}],`, 1))
	m := NewState(t0, append(reachRows(pod), idle)).Reach(nil, "nfv")
	if m.Subject == nil || len(m.Subject.Networks) != 1 || m.Subject.Networks[0] != "shop/macvlan (net1)" {
		t.Fatalf("%+v", m.Subject)
	}
}
