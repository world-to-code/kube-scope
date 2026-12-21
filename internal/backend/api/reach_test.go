package api

import (
	"fmt"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func reachPodRow(name, ns, labels, extra string) store.ResourceRow {
	return rawRow(name, "Pod", ns, name, `{"meta":{"labels":`+labels+`},"status":{"phase":"Running"`+extra+`},"spec":{"security":{"containers":[]},"containers":[{"name":"c","ports":[{"name":"http","containerPort":8080,"protocol":"TCP"}]}]}}`)
}

func reachRows(policies ...store.ResourceRow) []store.ResourceRow {
	return append([]store.ResourceRow{
		rawRow("ns-shop", "Namespace", "", "shop", `{"meta":{"labels":{"team":"store"}}}`),
		rawRow("ns-pay", "Namespace", "", "pay", `{"meta":{"labels":{"team":"money"}}}`),
		reachPodRow("web", "shop", `{"app":"web"}`, `,"podIP":"10.0.0.1"`),
		reachPodRow("api", "shop", `{"app":"api"}`, `,"podIP":"10.0.0.2"`),
		reachPodRow("db", "pay", `{"app":"db"}`, `,"podIP":"10.0.0.3"`),
		reachPodRow("dns", "kube-system", `{"k8s-app":"kube-dns"}`, `,"podIP":"10.0.0.53"`),
		rawRow("svc", "Service", "shop", "api", `{"spec":{"clusterIP":"10.96.0.9","selector":{"app":"api"},"ports":[{"port":80,"targetPort":"http","protocol":"TCP"}]}}`),
		rawRow("svc-empty", "Service", "shop", "empty", `{"spec":{"selector":{"app":"gone"},"ports":[{"port":80}]}}`),
	}, policies...)
}

func npol(ns, spec string) store.ResourceRow {
	return rawRow("np-"+ns+fmt.Sprint(len(spec)), "NetworkPolicy", ns, "np", `{"spec":`+spec+`}`)
}

func cpol(ns, rule string) store.ResourceRow {
	kind := "CiliumNetworkPolicy"
	if ns == "" {
		kind = "CiliumClusterwideNetworkPolicy"
	}
	return rawRow("cnp-"+ns+fmt.Sprint(len(rule)), kind, ns, "cnp", `{"rules":[`+rule+`]}`)
}

// 정책이 하나도 없으면 수집 전과 구분되지 않으므로, 아무 Pod 도 고르지 않는 정책을 하나 둔다.
var idle = npol("elsewhere", `{"podSelector":{},"policyTypes":["Ingress"]}`)

func TestReachPods(t *testing.T) {
	for name, c := range map[string]struct {
		from, to string
		policies []store.ResourceRow
		want     string
	}{
		"정책이 없으면 통한다":          {"web", "db", nil, "allow"},
		"받는 쪽이 막는다":            {"web", "api", []store.ResourceRow{npol("shop", `{"podSelector":{"matchLabels":{"app":"api"}},"policyTypes":["Ingress"]}`)}, "deny ingress"},
		"보내는 쪽이 막는다":           {"web", "db", []store.ResourceRow{npol("shop", `{"podSelector":{},"policyTypes":["Egress"]}`)}, "deny egress"},
		"라벨로 허용":               {"web", "api", []store.ResourceRow{npol("shop", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{"from":[{"podSelector":{"matchLabels":{"app":"web"}}}]}]}`)}, "allow"},
		"네임스페이스를 적지 않으면 같은 곳만": {"db", "api", []store.ResourceRow{npol("shop", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{"from":[{"podSelector":{}}]}]}`)}, "deny ingress"},
		"네임스페이스 라벨":            {"db", "api", []store.ResourceRow{npol("shop", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{"from":[{"namespaceSelector":{"matchLabels":{"team":"money"}}}]}]}`)}, "allow"},
		"네임스페이스와 Pod 라벨은 둘 다":  {"db", "api", []store.ResourceRow{npol("shop", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{"from":[{"namespaceSelector":{"matchLabels":{"kubernetes.io/metadata.name":"pay"}},"podSelector":{"matchLabels":{"app":"x"}}}]}]}`)}, "deny ingress"},
		"이름으로 적은 포트를 번호로":      {"web", "api", []store.ResourceRow{npol("shop", `{"podSelector":{"matchLabels":{"app":"api"}},"policyTypes":["Ingress"],"ingress":[{"ports":[{"port":"http"},{"port":9000,"endPort":9010}]}]}`)}, "limited 8080/TCP,9000-9010/TCP"},
		"두 쪽의 포트가 겹치지 않는다": {"web", "db", []store.ResourceRow{
			npol("shop", `{"podSelector":{},"policyTypes":["Egress"],"egress":[{"ports":[{"port":443}]}]}`),
			npol("pay", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{"ports":[{"port":5432}]}]}`)}, "deny both"},
		"두 쪽이 함께 허용한 포트": {"web", "db", []store.ResourceRow{
			npol("shop", `{"podSelector":{},"policyTypes":["Egress"],"egress":[{"ports":[{"port":5432},{"port":443}]}]}`),
			npol("pay", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{"ports":[{"port":5000,"endPort":6000}]}]}`)}, "limited 5432/TCP"},
		"다른 CNI 에서는 Pod 주소에 ipBlock 이 걸리는지 모른다": {"web", "api", []store.ResourceRow{npol("shop", `{"podSelector":{},"policyTypes":["Ingress"],"ingress":[{"from":[{"ipBlock":{"cidr":"10.0.0.0/8"}}]}]}`)}, "unknown"},
		"Cilium: 라벨만 적으면 같은 네임스페이스":             {"db", "api", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"ingress":[{"fromEndpoints":[{}]}]}`)}, "deny ingress"},
		"Cilium: 네임스페이스를 적은 라벨":                 {"db", "api", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"ingress":[{"fromEndpoints":[{"matchLabels":{"k8s:io.kubernetes.pod.namespace":"pay"}}]}]}`)}, "allow"},
		"Cilium: 네임스페이스의 라벨":                    {"db", "api", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"ingress":[{"fromEndpoints":[{"matchLabels":{"io.cilium.k8s.namespace.labels.team":"money"}}]}]}`)}, "allow"},
		"Cilium: cluster 는 Pod 모두":              {"web", "db", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"egress":[{"toEntities":["cluster"]}]}`)}, "allow"},
		"Cilium: world 는 Pod 가 아니다":             {"web", "db", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"egress":[{"toEntities":["world"]}]}`)}, "deny egress"},
		"Cilium: 차단이 허용보다 먼저":                   {"web", "db", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"egress":[{}],"egressDeny":[{"toEndpoints":[{"matchLabels":{"k8s:io.kubernetes.pod.namespace":"pay"}}]}]}`)}, "deny egress"},
		"Cilium: 포트만 차단":                        {"web", "db", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"egress":[{}],"egressDeny":[{"toPorts":[{"ports":[{"port":"22","protocol":"TCP"}]}]}]}`)}, "limited -22/TCP"},
		"Cilium: 빈 목록은 아무도 아니다":                 {"web", "db", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"egress":[{"toEndpoints":[]}]}`)}, "deny egress"},
		"Cilium: 해석하지 않는 조건":                    {"web", "db", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"egress":[{"other":["toGroups"]}]}`)}, "unknown"},
		"Cilium: ICMP 만 허용":                     {"web", "db", []store.ResourceRow{cpol("shop", `{"endpointSelector":{},"egress":[{"icmps":[{"fields":[]}]}]}`)}, "deny egress"},
	} {
		m := NewState(t0, append(reachRows(c.policies...), idle)).Reach(nil, c.from)
		got := "없음"
		for _, p := range m.Out {
			if p.Target.UID == c.to {
				got = p.Verdict
				if p.Blocked != "" {
					got += " " + p.Blocked
				}
				if len(p.Ports) > 0 {
					got += " " + strings.Join(p.Ports, ",")
				}
				if len(p.Except) > 0 {
					got += " -" + strings.Join(p.Except, ",")
				}
			}
		}
		if got != c.want {
			t.Errorf("%s: %s, 기대 %s", name, got, c.want)
		}
	}
}

func TestReachUnreadablePolicyIsUnknown(t *testing.T) {
	cut := npol("pay", `{}`)
	cut.Truncated = true
	m := NewState(t0, reachRows(cut)).Reach(nil, "web")
	for _, p := range m.Out {
		if want := map[bool]string{true: "unknown", false: "allow"}[p.Target.UID == "db"]; p.Verdict != want {
			t.Errorf("%s: %s, 기대 %s", p.Target.UID, p.Verdict, want)
		}
	}
	// 정책이 하나도 없으면 수집 전일 수 있다
	if m := NewState(t0, reachRows()).Reach(nil, "web"); m.Collected || m.Out[0].Verdict != "unknown" || m.OutsideOut.Verdict != "unknown" {
		t.Errorf("수집 전에는 모른다고 해야 한다: %+v", m)
	}
}

func TestReachCheck(t *testing.T) {
	dnsOnly := `{"toEndpoints":[{"matchLabels":{"k8s:io.kubernetes.pod.namespace":"kube-system","k8s-app":"kube-dns"}}],"toPorts":[{"ports":[{"port":"53","protocol":"ANY"}],"l7":["dns"]}]}`
	egress := func(rules string) store.ResourceRow {
		return cpol("shop", `{"endpointSelector":{"matchLabels":{"app":"web"}},"egress":[`+rules+`]}`)
	}
	k8s := npol("shop", `{"podSelector":{"matchLabels":{"app":"web"}},"policyTypes":["Egress"],"egress":[{"to":[{"ipBlock":{"cidr":"0.0.0.0/0","except":["10.0.0.0/8"]}}],"ports":[{"port":443}]}]}`)
	for name, c := range map[string]struct {
		host   string
		port   int
		proto  string
		policy store.ResourceRow
		want   string
	}{
		"Service 이름, 포트를 컨테이너 포트로":  {"api.shop", 80, "TCP", idle, "allow: dns=allow service=allow egress=allow ingress=allow"},
		"Service 의 전체 이름, 포트를 비움":   {"api.shop.svc.cluster.local", 0, "TCP", idle, "allow: dns=allow service=allow egress=allow ingress=allow"},
		"ClusterIP 는 DNS 를 거치지 않는다": {"10.96.0.9", 80, "TCP", idle, "allow: service=allow egress=allow ingress=allow"},
		"Service 가 열지 않은 포트":        {"api.shop", 81, "TCP", idle, "deny: dns=allow service=deny"},
		"받을 Pod 가 없는 Service":       {"empty", 80, "TCP", idle, "deny: dns=allow service=deny"},
		"DNS 가 막히면 이름으로는 못 간다":      {"api.shop", 80, "TCP", egress(`{"toEndpoints":[{"matchLabels":{"app":"api"}}]}`), "deny: dns=deny service=allow egress=allow ingress=allow"},
		"Pod 주소":            {"10.0.0.3", 5432, "TCP", idle, "allow: egress=allow ingress=allow"},
		"허용한 바깥 이름":         {"api.github.com", 443, "TCP", egress(dnsOnly + `,{"toFQDNs":[{"matchPattern":"*.github.com"}],"toPorts":[{"ports":[{"port":"443","protocol":"TCP"}]}]}`), "allow: dns=allow egress=allow"},
		"* 는 점을 넘지 않는다":     {"a.b.github.com", 443, "TCP", egress(dnsOnly + `,{"toFQDNs":[{"matchPattern":"*.github.com"}]}`), "deny: dns=allow egress=deny"},
		"허용한 이름의 다른 포트":     {"github.com", 80, "TCP", egress(dnsOnly + `,{"toFQDNs":[{"matchName":"github.com"}],"toPorts":[{"ports":[{"port":"443","protocol":"TCP"}]}]}`), "deny: dns=allow egress=deny"},
		"이름으로 허용한 주소인지 모른다": {"140.82.112.3", 443, "TCP", egress(`{"toFQDNs":[{"matchName":"github.com"}]}`), "unknown: egress=unknown"},
		"ipBlock 안":         {"8.8.8.8", 443, "TCP", k8s, "allow: egress=allow"},
		"ipBlock 이 뺀 주소":    {"10.9.9.9", 443, "TCP", k8s, "deny: egress=deny"},
		"프로토콜이 다르다":         {"8.8.8.8", 443, "UDP", k8s, "deny: egress=deny"},
	} {
		m := newReachModel(NewState(t0, append(reachRows(c.policy), idle)))
		groups := m.groups()
		r := m.check(m.find(groups, "web"), groups, c.host, c.port, c.proto)
		var steps []string
		for _, s := range r.Steps {
			steps = append(steps, s.Kind+"="+s.Verdict)
		}
		if got := r.Verdict + ": " + strings.Join(steps, " "); got != c.want {
			t.Errorf("%s: %s, 기대 %s", name, got, c.want)
		}
		if c.host == "api.shop" && c.port == 80 && r.TargetPort != "http/TCP" {
			t.Errorf("%s: 컨테이너 포트 %q", name, r.TargetPort)
		}
	}
}

// 한 워크로드의 Pod 하나만 다른 정책에 걸리면 워크로드 전체를 통한다거나 막혔다고 하지 않는다.
func TestReachMixedPods(t *testing.T) {
	rs := rawRow("rs", "ReplicaSet", "shop", "cart", `{}`)
	a, b := reachPodRow("cart-1", "shop", `{"app":"cart","pod-template-hash":"1"}`, ""), reachPodRow("cart-2", "shop", `{"app":"cart","jail":"yes"}`, "")
	for _, p := range []*store.ResourceRow{&a, &b} {
		p.OwnerRefs = []store.OwnerRef{{Kind: "ReplicaSet", UID: "rs", Controller: true}}
	}
	jail := cpol("shop", `{"endpointSelector":{"matchLabels":{"jail":"yes"}},"egressDeny":[{"toEntities":["all"]}]}`)
	s := NewState(t0, append(reachRows(jail), rs, a, b))
	m := s.Reach(nil, "rs")
	if m.Subject == nil || m.Subject.Pods != 2 || m.Out[0].Verdict != reachMixed {
		t.Fatalf("%+v", m)
	}
	if one := s.Reach(nil, "cart-2"); one.Out[0].Verdict != reachDeny || one.Subject.Pods != 1 {
		t.Fatalf("Pod 하나: %+v", one)
	}
}

func TestReachOutside(t *testing.T) {
	m := NewState(t0, reachRows(cpol("shop", `{"endpointSelector":{},"egress":[{"toFQDNs":[{"matchName":"github.com"}],"toPorts":[{"ports":[{"port":"443","protocol":"TCP"}]}]},{"toCIDRSet":[{"cidr":"1.0.0.0/8","except":["1.1.0.0/16"]}]}]}`))).Reach(nil, "web")
	if o := m.OutsideOut; o.Verdict != reachLimited || len(o.Items) != 2 || o.Items[0].Address != "1.0.0.0/8 − 1.1.0.0/16" && o.Items[0].Address != "github.com" {
		t.Errorf("%+v", o)
	}
	if m.OutsideIn.Verdict != reachAllow {
		t.Errorf("%+v", m.OutsideIn)
	}
}

func TestReachEndpoints(t *testing.T) {
	s, h := newTestServer(&fakeReader{})
	for path, want := range map[string]int{
		"/api/v1/security/reach":                                 200,
		"/api/v1/security/reach/check?from=x&to=y":               404,
		"/api/v1/security/reach/check?from=x&to=":                400,
		"/api/v1/security/reach/check?from=x&to=y&port=0":        400,
		"/api/v1/security/reach/check?from=x&to=y&protocol=icmp": 400,
		"/api/v1/security/reach/check?from=x&to=a/b":             400,
	} {
		if code := get(t, h, path, nil); code != want {
			t.Errorf("%s: %d, 기대 %d", path, code, want)
		}
	}
	s.Authz = &fixedScope{}
	if code := get(t, h, "/api/v1/security/reach", nil); code != 503 {
		t.Errorf("권한을 모르는데 %d", code)
	}
}
