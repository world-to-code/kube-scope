package api

import (
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func meshPod(name, ns, labels, ip, mode, sa string) store.ResourceRow {
	r := reachPodRow(name, ns, labels, `,"podIP":"`+ip+`"`)
	extra := `"serviceAccountName":"` + sa + `",`
	if mode != "" {
		extra += `"mesh":"` + mode + `",`
	}
	r.StatusJSON = []byte(strings.Replace(string(r.StatusJSON), `"spec":{`, `"spec":{`+extra, 1))
	return r
}

func authz(ns, name, spec string) store.ResourceRow {
	return rawRow("ap-"+ns+"-"+name, meshAuthzKind, ns, name, `{"lens":{"fields":{}},"spec":{`+spec+`}}`)
}

func peerAuth(ns, name, spec string) store.ResourceRow {
	return rawRow("pa-"+ns+"-"+name, meshPeerKind, ns, name, `{"lens":{"fields":{}},"spec":{`+spec+`}}`)
}

// Istio 문서의 예제처럼: STRICT 는 메시 밖의 평문을 막고, DENY 가 ALLOW 보다 먼저, ALLOW 가 있으면 맞아야 통한다.
func TestReachMesh(t *testing.T) {
	web := meshPod("mweb", "shop", `{"app":"web"}`, "10.0.1.1", "sidecar", "web")
	plain := meshPod("plain", "shop", `{"app":"plain"}`, "10.0.1.2", "", "default")
	db := meshPod("mdb", "pay", `{"app":"db"}`, "10.0.1.3", "sidecar", "db")
	outsider := meshPod("odb", "pay", `{"app":"odb"}`, "10.0.1.4", "", "db")
	toDB := `"selector":{"matchLabels":{"app":"db"}}`
	for name, c := range map[string]struct {
		from, to string
		policies []store.ResourceRow
		want     string
	}{
		"정책이 없으면 통한다":              {"mweb", "mdb", nil, "allow"},
		"STRICT 는 메시 밖의 평문을 막는다":    {"plain", "mdb", []store.ResourceRow{peerAuth("istio-system", "default", `"mtls":{"mode":"STRICT"}`)}, "deny istio PeerAuthentication STRICT: 메시 밖의 평문"},
		"STRICT 라도 메시 안끼리는 통한다":     {"mweb", "mdb", []store.ResourceRow{peerAuth("istio-system", "default", `"mtls":{"mode":"STRICT"}`)}, "allow"},
		"워크로드 설정이 네임스페이스보다 앞선다":     {"plain", "mdb", []store.ResourceRow{peerAuth("pay", "ns", `"mtls":{"mode":"STRICT"}`), peerAuth("pay", "db", toDB + `,"mtls":{"mode":"PERMISSIVE"}`)}, "allow"},
		"받는 쪽이 메시 밖이면 보지 않는다":      {"plain", "odb", []store.ResourceRow{peerAuth("istio-system", "default", `"mtls":{"mode":"STRICT"}`)}, "allow"},
		"DENY 네임스페이스":              {"mweb", "mdb", []store.ResourceRow{authz("pay", "deny-shop", toDB + `,"action":"DENY","rules":[{"from":[{"source":{"namespaces":["shop"]}}]}]`)}, "deny istio DENY 1번째 규칙"},
		"ALLOW 에 맞으면 통한다":          {"mweb", "mdb", []store.ResourceRow{authz("pay", "allow-web", toDB + `,"rules":[{"from":[{"source":{"principals":["cluster.local/ns/shop/sa/web"]}}]}]`)}, "allow"},
		"ALLOW 가 있는데 맞지 않으면 막힌다":    {"mweb", "mdb", []store.ResourceRow{authz("pay", "allow-other", toDB + `,"rules":[{"from":[{"source":{"principals":["cluster.local/ns/shop/sa/other"]}}]}]`)}, "deny istio ALLOW 정책에 맞는 규칙 없음"},
		"메시 밖에서는 네임스페이스를 모른다":      {"plain", "mdb", []store.ResourceRow{authz("pay", "allow-shop", toDB + `,"rules":[{"from":[{"source":{"namespaces":["shop"]}}]}]`)}, "deny istio ALLOW 정책에 맞는 규칙 없음"},
		"빈 ALLOW 규칙은 모두 허용":         {"plain", "mdb", []store.ResourceRow{authz("pay", "allow-all", toDB + `,"rules":[{}]`)}, "allow"},
		"규칙 없는 ALLOW 는 모두 막는다":      {"mweb", "mdb", []store.ResourceRow{authz("pay", "allow-nothing", toDB)}, "deny istio ALLOW 정책에 맞는 규칙 없음"},
		"경로를 정한 DENY 는 일부 요청만":      {"mweb", "mdb", []store.ResourceRow{authz("pay", "deny-admin", toDB + `,"action":"DENY","rules":[{"to":[{"operation":{"paths":["/admin"]}}]}]`)}, "allow l7"},
		"when 조건은 모른다":             {"mweb", "mdb", []store.ResourceRow{authz("pay", "deny-when", toDB + `,"action":"DENY","rules":[{"when":[{"key":"request.headers[x]","values":["a"]}]}]`)}, "unknown istio DENY 1번째 규칙"},
		"CUSTOM 은 외부 인가라 모른다":       {"mweb", "mdb", []store.ResourceRow{authz("pay", "ext", toDB + `,"action":"CUSTOM","provider":{"name":"opa"},"rules":[{}]`)}, "unknown istio CUSTOM 1번째 규칙 (외부 인가)"},
		"루트 네임스페이스 정책은 메시 전체":      {"mweb", "mdb", []store.ResourceRow{authz("istio-system", "deny-all", `"action":"DENY","rules":[{"from":[{"source":{"notNamespaces":["pay"]}}]}]`)}, "deny istio DENY 1번째 규칙"},
		"웨이포인트 정책은 사이드카와 상관없다":     {"mweb", "mdb", []store.ResourceRow{authz("pay", "wp", `"targetRefs":[{"kind":"Gateway","name":"waypoint"}],"action":"DENY","rules":[{}]`)}, "allow"},
		"ipBlocks":                 {"plain", "mdb", []store.ResourceRow{authz("pay", "ip", toDB + `,"action":"DENY","rules":[{"from":[{"source":{"ipBlocks":["10.0.1.0/30"]}}]}]`)}, "deny istio DENY 1번째 규칙"},
		"NetworkPolicy 가 막으면 그대로": {"mweb", "mdb", []store.ResourceRow{npol("pay", `{"podSelector":{},"policyTypes":["Ingress"]}`), authz("pay", "allow-all", toDB+`,"rules":[{}]`)}, "deny"},
	} {
		rows := append(reachRows(web, plain, db, outsider), c.policies...)
		m := newReachModel(NewState(t0, append(rows, idle)))
		r := m.between(podOf(m, c.from), podOf(m, c.to), nil)
		got := r.verdict
		if r.in.tier != "" {
			got += " " + r.in.tier + " " + r.in.rule
		}
		if len(r.in.l7) > 0 && r.verdict != reachDeny {
			got += " l7"
		}
		if got != c.want {
			t.Errorf("%s: %s, 기대 %s", name, got, c.want)
		}
	}
}

// 포트를 정한 ALLOW 는 그 포트로 물을 때만 맞는다.
func TestReachMeshPort(t *testing.T) {
	web := meshPod("mweb", "shop", `{"app":"web"}`, "10.0.1.1", "sidecar", "web")
	db := meshPod("mdb", "pay", `{"app":"db"}`, "10.0.1.3", "sidecar", "db")
	pol := authz("pay", "pg", `"selector":{"matchLabels":{"app":"db"}},"rules":[{"to":[{"operation":{"ports":["5432"]}}]}]`)
	m := newReachModel(NewState(t0, append(reachRows(web, db, pol), idle)))
	for port, want := range map[int]string{5432: reachAllow, 22: reachDeny} {
		p := portSpec{proto: "TCP", lo: port, hi: port}
		if r := m.between(podOf(m, "mweb"), podOf(m, "mdb"), &p); r.verdict != want {
			t.Errorf("%d: %s", port, r.verdict)
		}
	}
	if r := m.between(podOf(m, "mweb"), podOf(m, "mdb"), nil); r.verdict != reachUnknown {
		t.Errorf("포트를 정하지 않으면 모른다: %s", r.verdict)
	}
}
