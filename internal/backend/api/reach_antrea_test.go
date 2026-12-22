package api

import (
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func acnp(name, spec string) store.ResourceRow {
	return rawRow("acnp-"+name, "ClusterNetworkPolicy.crd.antrea.io", "", name, `{"spec":{`+spec+`}}`)
}

func annp(ns, name, spec string) store.ResourceRow {
	return rawRow("annp-"+ns+"-"+name, "NetworkPolicy.crd.antrea.io", ns, name, `{"spec":{`+spec+`}}`)
}

// Antrea 문서의 예제처럼: 계층 priority, 정책 priority, 규칙 순서, Pass 는 NetworkPolicy 로, Baseline 은 NetworkPolicy 뒤, 계층 끝의 차단은 없다.
func TestReachAntrea(t *testing.T) {
	toDB := `"appliedTo":[{"podSelector":{"matchLabels":{"app":"db"}}}]`
	fromWeb := `"from":[{"podSelector":{"matchLabels":{"app":"web"}},"namespaceSelector":{"matchLabels":{"team":"store"}}}]`
	npDeny := npol("pay", `{"podSelector":{},"policyTypes":["Ingress"]}`)
	for name, c := range map[string]struct {
		policies []store.ResourceRow
		want     string
	}{
		"Drop": {[]store.ResourceRow{acnp("drop-web", `"priority":5,`+toDB+`,"ingress":[{"name":"no-web","action":"Drop",`+fromWeb+`}]`)}, "deny antrea application 계층 규칙 no-web(1번째)"},
		"앞 계층이 이긴다": {[]store.ResourceRow{
			acnp("allow", `"tier":"application","priority":1,`+toDB+`,"ingress":[{"action":"Allow"}]`),
			acnp("sec-drop", `"tier":"securityops","priority":99,`+toDB+`,"ingress":[{"action":"Reject",`+fromWeb+`}]`)}, "deny antrea securityops 계층 1번째 규칙"},
		"같은 계층에서는 priority 가 작은 것이 먼저": {[]store.ResourceRow{
			acnp("b-allow", `"priority":1,`+toDB+`,"ingress":[{"action":"Allow"}]`),
			acnp("a-drop", `"priority":2,`+toDB+`,"ingress":[{"action":"Drop"}]`)}, "allow antrea application 계층 1번째 규칙"},
		"Allow 는 NetworkPolicy 가 막아도 통한다": {[]store.ResourceRow{acnp("allow", `"priority":1,`+toDB+`,"ingress":[{"action":"Allow",`+fromWeb+`}]`), npDeny}, "allow antrea application 계층 1번째 규칙"},
		"Pass 는 NetworkPolicy 로":          {[]store.ResourceRow{acnp("pass", `"priority":1,`+toDB+`,"ingress":[{"action":"Pass"}]`), acnp("drop", `"priority":2,`+toDB+`,"ingress":[{"action":"Drop"}]`)}, "allow"},
		"맞는 규칙이 없으면 막지 않는다":                 {[]store.ResourceRow{acnp("other", `"priority":1,`+toDB+`,"ingress":[{"action":"Allow","from":[{"podSelector":{"matchLabels":{"app":"nope"}}}]}]`)}, "allow"},
		"Baseline 은 NetworkPolicy 가 고르지 않을 때만": {[]store.ResourceRow{acnp("base", `"tier":"baseline","priority":1,`+toDB+`,"ingress":[{"action":"Drop"}]`)}, "deny antrea baseline 계층 1번째 규칙"},
		"NetworkPolicy 가 고르면 Baseline 은 보지 않는다": {[]store.ResourceRow{acnp("base", `"tier":"baseline","priority":1,`+toDB+`,"ingress":[{"action":"Drop"}]`),
			npol("pay", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{}]}`)}, "allow"},
		"네임스페이스 정책의 podSelector 는 같은 네임스페이스": {[]store.ResourceRow{annp("pay", "same-ns", `"priority":1,`+toDB+`,"ingress":[{"action":"Drop","from":[{"podSelector":{}}]}]`)}, "allow"},
		"namespaces match Self":           {[]store.ResourceRow{acnp("self", `"priority":1,"appliedTo":[{"namespaceSelector":{}}],"ingress":[{"action":"Drop","from":[{"namespaces":{"match":"Self"}}]}]`)}, "allow"},
		"포트를 정한 Drop":                     {[]store.ResourceRow{acnp("ssh", `"priority":1,`+toDB+`,"ingress":[{"action":"Drop","ports":[{"protocol":"TCP","port":22}]}]`)}, "limited -22/TCP"},
		"ipBlock":                         {[]store.ResourceRow{acnp("ip", `"priority":1,`+toDB+`,"ingress":[{"action":"Drop","from":[{"ipBlock":{"cidr":"10.0.0.0/30"}}]}]`)}, "deny antrea application 계층 1번째 규칙"},
		"그룹은 모른다":                         {[]store.ResourceRow{acnp("group", `"priority":1,`+toDB+`,"ingress":[{"action":"Drop","from":[{"group":"web-group"}]}]`)}, "unknown antrea application 계층 1번째 규칙"},
		"모르는 계층의 정책은 읽지 못한 것":              {[]store.ResourceRow{acnp("mystery", `"tier":"custom","priority":1,`+toDB+`,"ingress":[{"action":"Drop"}]`)}, "unknown"},
	} {
		m := newReachModel(NewState(t0, append(reachRows(c.policies...), idle)))
		r := m.between(podOf(m, "web"), podOf(m, "db"), nil)
		got := r.verdict
		if r.in.tier != "" {
			got += " " + r.in.tier + " " + r.in.rule
		}
		if len(r.except) > 0 {
			got += " -" + strings.Join(portStrings(r.except), ",")
		}
		if got = strings.TrimSpace(got); got != c.want {
			t.Errorf("%s: %s, 기대 %s", name, got, c.want)
		}
	}
}

// 모은 Tier 의 priority 를 쓴다.
func TestReachAntreaCustomTier(t *testing.T) {
	custom := rawRow("t", "Tier.crd.antrea.io", "", "custom", `{"spec":{"priority":10}}`)
	allow := acnp("allow", `"tier":"emergency","priority":1,"appliedTo":[{"podSelector":{"matchLabels":{"app":"db"}}}],"ingress":[{"action":"Allow"}]`)
	drop := acnp("drop", `"tier":"custom","priority":1,"appliedTo":[{"podSelector":{"matchLabels":{"app":"db"}}}],"ingress":[{"action":"Drop"}]`)
	m := newReachModel(NewState(t0, append(reachRows(custom, allow, drop), idle)))
	if r := m.between(podOf(m, "web"), podOf(m, "db"), nil); r.verdict != reachDeny || r.in.policies[0].Name != "drop" {
		t.Fatalf("%+v", r.in)
	}
}
