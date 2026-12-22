package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func rawRow(uid, kind, ns, name, js string) store.ResourceRow {
	r := row(uid, kind, ns, name, "")
	r.StatusJSON = json.RawMessage(js)
	return r
}

func secPod(uid, ns, labels, security string) store.ResourceRow {
	return rawRow(uid, "Pod", ns, uid, `{"meta":{"labels":`+labels+`},"status":{"phase":"Running"},"spec":{"security":`+security+`}}`)
}

const plain = `{"containers":[]}`

func coverage(t *testing.T, rows ...store.ResourceRow) map[string]string {
	t.Helper()
	out := map[string]string{}
	for _, p := range NewState(t0, rows).Security(nil).Pods {
		out[p.Pod.UID] = p.Ingress + "/" + p.Egress
	}
	return out
}

func TestSecurityCoverage(t *testing.T) {
	web := func(sec string) store.ResourceRow { return secPod("web", "demo", `{"app":"web"}`, sec) }
	np := func(spec string) store.ResourceRow {
		return rawRow("np", "NetworkPolicy", "demo", "np", `{"spec":`+spec+`}`)
	}
	cnp := func(rule string) store.ResourceRow {
		return rawRow("cnp", "CiliumNetworkPolicy", "demo", "cnp", `{"rules":[`+rule+`]}`)
	}
	ccnp := func(rule string) store.ResourceRow {
		return rawRow("ccnp", "CiliumClusterwideNetworkPolicy", "", "ccnp", `{"rules":[`+rule+`]}`)
	}
	truncated := np(`{}`)
	truncated.Truncated, truncated.StatusJSON = true, json.RawMessage(`{}`)
	elsewhere := rawRow("o", "NetworkPolicy", "other", "o", `{"spec":{"policyTypes":["Ingress","Egress"]}}`)

	for name, c := range map[string]struct {
		pod    store.ResourceRow
		policy store.ResourceRow
		want   string
	}{
		"빈 선택자는 네임스페이스의 모든 Pod":               {web(plain), np(`{"podSelector":{},"policyTypes":["Ingress"]}`), "covered/none"},
		"policyTypes 가 없으면 ingress":           {web(plain), np(`{"podSelector":{}}`), "covered/none"},
		"라벨이 다르면 걸리지 않는다":                     {web(plain), np(`{"podSelector":{"matchLabels":{"app":"db"}},"policyTypes":["Ingress","Egress"]}`), "none/none"},
		"NotIn 은 라벨이 없어도 맞는다":                 {web(plain), np(`{"podSelector":{"matchExpressions":[{"key":"tier","operator":"NotIn","values":["x"]}]},"policyTypes":["Egress"]}`), "none/covered"},
		"다른 네임스페이스의 정책":                       {web(plain), elsewhere, "none/none"},
		"hostNetwork 는 대상이 아니다":               {web(`{"hostNetwork":true,"containers":[]}`), np(`{"policyTypes":["Ingress"]}`), "exempt/exempt"},
		"잘린 정책이 있으면 모른다":                      {web(plain), truncated, "unknown/unknown"},
		"Cilium: 빈 규칙 하나도 기본 차단을 켠다":          {web(plain), cnp(`{"endpointSelector":{"matchLabels":{"k8s:app":"web"}},"ingress":[{}]}`), "covered/none"},
		"Cilium: 규칙이 없으면 켜지 않는다":              {web(plain), cnp(`{"endpointSelector":{}}`), "none/none"},
		"Cilium: deny 규칙도 켠다":                 {web(plain), cnp(`{"endpointSelector":{},"egressDeny":[{}]}`), "none/covered"},
		"Cilium: enableDefaultDeny":           {web(plain), cnp(`{"endpointSelector":{},"egress":[{}],"enableDefaultDeny":{"egress":false}}`), "none/none"},
		"Cilium: 노드 정책은 Pod 와 상관없다":           {web(plain), ccnp(`{"nodeSelector":{},"ingress":[{}]}`), "none/none"},
		"Cilium: 클러스터 정책의 네임스페이스 조건":          {web(plain), ccnp(`{"endpointSelector":{"matchExpressions":[{"key":"io.kubernetes.pod.namespace","operator":"In","values":["demo"]}]},"egress":[{}]}`), "none/covered"},
		"Cilium: 다른 네임스페이스 조건":                {web(plain), ccnp(`{"endpointSelector":{"matchLabels":{"k8s:io.kubernetes.pod.namespace":"x"}},"egress":[{}]}`), "none/none"},
		"Cilium: 모르는 라벨":                      {web(plain), ccnp(`{"endpointSelector":{"matchLabels":{"io.cilium.k8s.namespace.labels.team":"x"}},"egress":[{}]}`), "none/unknown"},
		"Cilium: 모르는 라벨이 있어도 다른 조건이 어긋나면 아니다": {web(plain), ccnp(`{"endpointSelector":{"matchLabels":{"io.cilium.k8s.namespace.labels.team":"x","app":"db"}},"egress":[{}]}`), "none/none"},
	} {
		if got := coverage(t, c.pod, c.policy)["web"]; got != c.want {
			t.Errorf("%s: %s, 기대 %s", name, got, c.want)
		}
	}
}

func TestSecurityUnknownWhenNotCollected(t *testing.T) {
	old := rawRow("old", "Pod", "demo", "old", `{"status":{"phase":"Running"},"spec":{"nodeName":"n"}}`)
	s := NewState(t0, []store.ResourceRow{old}).Security(nil)
	if s.Collected != (SecurityCollected{}) || s.Pods[0].Ingress != coverUnknown || s.Pods[0].Settings {
		t.Fatalf("수집 전에는 모른다고 해야 한다: %+v", s)
	}
	// 정책은 있지만 이 Pod 의 설정이 아직 없으면 hostNetwork 인지 모른다
	if got := coverage(t, old, rawRow("np", "NetworkPolicy", "demo", "np", `{"spec":{"policyTypes":["Ingress"]}}`))["old"]; got != "unknown/unknown" {
		t.Fatalf("%s", got)
	}
	// 라벨이 상한만큼 있으면 잘렸을 수 있다
	labels := map[string]string{}
	for i := range maxLabels {
		labels["k"+strings.Repeat("x", i)] = "v"
	}
	b, _ := json.Marshal(labels)
	if got := coverage(t, secPod("p", "demo", string(b), plain), rawRow("np", "NetworkPolicy", "demo", "np", `{"spec":{"podSelector":{"matchLabels":{"z":"1"}},"policyTypes":["Ingress"]}}`))["p"]; got != "unknown/none" {
		t.Fatalf("%s", got)
	}
}

func TestSecurityFindings(t *testing.T) {
	pod := secPod("p", "demo", `{}`, `{"hostPath":true,"containersOmitted":1,"containers":[
	 {"name":"good","noPrivilegeEscalation":true,"runAsNonRoot":true,"seccomp":"RuntimeDefault","capDrop":["ALL"],"capAdd":["NET_BIND_SERVICE"]},
	 {"name":"priv","privileged":true,"runAsUser":0,"runAsNonRoot":true,"seccomp":"Unconfined"},
	 {"name":"caps","noPrivilegeEscalation":true,"runAsUser":10,"seccomp":"RuntimeDefault","capAdd":["CAP_SYS_ADMIN","CHOWN"]}]}`)
	p := NewState(t0, []store.ResourceRow{pod}).Security(nil).Pods[0]
	var got []string
	for _, f := range p.Findings {
		got = append(got, f.Severity+":"+f.Code+":"+strings.Join(f.Containers, ","))
	}
	want := "high:hostPath: high:privileged:priv high:capabilities:caps high:seccompUnconfined:priv low:mayRunAsRoot:priv low:nonRootNotDeclared:caps low:capabilitiesAdded:caps low:capabilitiesNotDropped:caps"
	if strings.Join(got, " ") != want || !p.Partial {
		t.Fatalf("partial=%v\n%s\n%s", p.Partial, strings.Join(got, " "), want)
	}
}

func TestSecurityReportsAndIsolation(t *testing.T) {
	rows := append([]store.ResourceRow{}, sample().Rows...)
	before := len(NewState(t0, rows).List(Filter{}))
	rows = append(rows,
		rawRow("r1", "PolicyReport", "demo", "p1", `{"scope":{"kind":"Pod","name":"web-1-a","uid":"p1"},"resultsOmitted":2,"results":[{"policy":"digest","rule":"v","result":"fail"},{"policy":"other","result":"pass"}]}`),
		rawRow("r2", "PolicyReport", "other", "gone", `{"scope":{"kind":"Pod","name":"gone","uid":"gone"},"results":[{"policy":"digest","result":"error"}]}`),
		rawRow("v1", "ValidatingPolicy", "", "digest", `{"spec":{"validationActions":["Audit"],"resources":["pods"]}}`),
		rawRow("k1", "ClusterPolicy", "", "require-labels", `{"spec":{"validationActions":["Deny"],"resources":["Pod"]}}`),
		rawRow("k2", "Policy", "other", "team-only", `{"spec":{"validationActions":["Audit"],"resources":["Deployment"]}}`),
		rawRow("k3", "NamespacedValidatingPolicy", "demo", "demo-only", `{"spec":{"validationActions":["Deny"],"resources":["pods"]}}`),
		rawRow("np", "NetworkPolicy", "demo", "np", `{"meta":{"annotations":{"a":"b"}},"spec":{"podSelector":{},"policyTypes":["Ingress"]}}`),
	)
	st := NewState(t0, rows)
	if got := len(st.List(Filter{})); got != before {
		t.Fatalf("보안 종류가 목록에 섞였다: %d → %d", before, got)
	}
	demo := "demo"
	s := st.Security(&demo)
	if len(s.Violations) != 1 || !s.Violations[0].Exists || s.Violations[0].Owner.UID != "d1" || s.Violations[0].Resource.Namespace != "demo" || s.ResultsOmitted != 2 {
		t.Fatalf("위반: %+v", s.Violations)
	}
	if len(s.Results) != 2 || s.Results[0].Counts["fail"] != 1 || s.Admission[1].Actions[0] != "Audit" {
		t.Fatalf("결과: %+v %+v", s.Results, s.Admission)
	}
	names := func(list []AdmissionPolicy) (out []string) {
		for _, a := range list {
			out = append(out, a.Kind+"/"+a.Name)
		}
		return out
	}
	// 클러스터 정책은 늘, 네임스페이스 정책은 그 네임스페이스를 볼 때만
	if got := strings.Join(names(s.Admission), ","); got != "ClusterPolicy/require-labels,ValidatingPolicy/digest,NamespacedValidatingPolicy/demo-only" {
		t.Fatalf("어드미션 정책(demo): %s", got)
	}
	if got := len(st.Security(nil).Admission); got != 4 {
		t.Fatalf("어드미션 정책(전체): %d", got)
	}
	if d := string(s.Policies[0].Detail); strings.Contains(d, "annotations") || !strings.Contains(d, "podSelector") {
		t.Fatalf("정책 내용: %s", d)
	}
	if all := st.Security(nil); len(all.Violations) != 2 || all.Violations[1].Exists || all.Violations[1].Owner != nil {
		t.Fatalf("전체 위반: %+v", all.Violations)
	}
}

func TestSecurityStaticPodOwner(t *testing.T) {
	static := secPod("kube-apiserver-n1", "kube-system", `{}`, plain)
	static.OwnerRefs = []store.OwnerRef{{UID: "n1", Controller: true}}
	p := NewState(t0, []store.ResourceRow{row("n1", "Node", "", "n1", "healthy"), static}).Security(nil).Pods[0]
	if p.Owner != nil {
		t.Fatalf("Node 는 워크로드가 아니다: %+v", p.Owner)
	}
}

func TestSecurityEndpoint(t *testing.T) {
	_, h := newTestServer(&fakeReader{rows: sample().Rows})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/security?namespace=demo", nil))
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "null,") && strings.Contains(w.Body.String(), `"pods":null`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

// 예전 정책 종류만 볼 수 있는 사람도 보안 화면을 그대로 열고, 볼 수 없는 Kyverno ClusterPolicy 는 빠진다.
func TestSecurityGateKeepsOldViewers(t *testing.T) {
	rows := append(sample().Rows,
		rawRow("v1", "ValidatingPolicy", "", "digest", `{"spec":{"validationActions":["Audit"]}}`),
		rawRow("k1", "ClusterPolicy", "", "require-labels", `{"spec":{"validationActions":["Deny"]}}`))
	s, _ := newTestServer(&fakeReader{rows: rows})
	var grants []store.Grant
	for _, kind := range append([]string{"Pod"}, store.SecurityGateKinds...) {
		k := store.KindResources[kind]
		grants = append(grants, store.Grant{Group: k.Group, Resource: k.Name, Kind: kind, All: true})
	}
	sc, err := store.NewScope(grants)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, "/api/v1/security", nil).WithContext(store.WithScope(context.Background(), sc))
	res, err := s.security(r)
	if err != nil {
		t.Fatalf("예전 종류만 보는 사람이 막혔다: %v", err)
	}
	var names []string
	for _, a := range res.(Security).Admission {
		names = append(names, a.Kind+"/"+a.Name)
	}
	if strings.Join(names, ",") != "ValidatingPolicy/digest" {
		t.Fatalf("어드미션 정책: %v", names)
	}
}

// 노드 권한이 원래 필요한 구성 요소를 가린다: DaemonSet, CSI 드라이버, kube-system, 드라이버가 있는 곳의 오퍼레이터 Pod.
// 같은 오퍼레이터 Pod 라도 구성 요소가 없는 네임스페이스면 앱으로 본다. 네임스페이스의 기준 라벨도 함께 준다.
func TestSecurityComponentRoles(t *testing.T) {
	pod := func(uid, ns, name, ownerKind, ctr, image string) store.ResourceRow {
		r := rawRow(uid, "Pod", ns, name, `{"status":{"phase":"Running"},"spec":{"containers":[{"name":"`+ctr+`","image":"`+image+`"}],"security":{"hostPath":true,"containers":[{"name":"`+ctr+`","privileged":true}]}}}`)
		if ownerKind != "" {
			r.OwnerRefs = []store.OwnerRef{{Kind: ownerKind, Name: "o-" + uid, UID: "o-" + uid, Controller: true}}
		}
		return r
	}
	st := NewState(t0, []store.ResourceRow{
		pod("a", "longhorn-system", "longhorn-manager-x", "DaemonSet", "longhorn-manager", "longhornio/longhorn-manager:v1"),
		pod("b", "longhorn-system", "csi-attacher-x", "ReplicaSet", "csi-attacher", "registry.k8s.io/sig-storage/csi-attacher:v4"),
		pod("c", "longhorn-system", "instance-manager-x", "InstanceManager", "instance-manager", "longhornio/longhorn-instance-manager:v1"),
		pod("d", "kube-system", "etcd-n1", "", "etcd", "registry.k8s.io/etcd:3"),
		pod("e", "shop", "web-x", "ReplicaSet", "web", "web:1"),
		pod("f", "shop", "db-0", "Cluster", "postgres", "postgres:16"),
		rawRow("ns1", "Namespace", "", "longhorn-system", `{"meta":{"labels":{"pod-security.kubernetes.io/enforce":"privileged","pod-security.kubernetes.io/warn":"baseline"}}}`),
		rawRow("ns2", "Namespace", "", "shop", `{"meta":{"labels":{}}}`),
	})
	got := map[string]string{}
	for _, p := range st.Security(nil).Pods {
		got[p.Pod.UID] = p.Role
	}
	want := map[string]string{"a": "node", "b": "storage", "c": "component", "d": "system", "e": "", "f": ""}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s: %q, 기대 %q", k, got[k], v)
		}
	}
	ns := st.Security(nil).Namespaces
	if len(ns) != 2 || ns[0].Name != "longhorn-system" || ns[0].Enforce != "privileged" || ns[0].Warn != "baseline" || ns[1].Enforce != "" {
		t.Errorf("기준 라벨: %+v", ns)
	}
}
