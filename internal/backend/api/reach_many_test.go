package api

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func postTest(t *testing.T, f *fakeReader, body map[string]any) (int, ReachTest, string) {
	t.Helper()
	_, h := newTestServer(f)
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/security/reach/test", strings.NewReader(string(raw))))
	var out ReachTest
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out, w.Body.String()
}

func TestReachMatrix(t *testing.T) {
	// api 는 같은 네임스페이스에서만 받고, 나머지는 열려 있다
	rows := reachRows(npol("shop", `{"podSelector":{"matchLabels":{"app":"api"}},"policyTypes":["Ingress"],"ingress":[{"from":[{"podSelector":{}}]}]}`))
	m := NewState(t0, rows).ReachMatrix(nil)
	if strings.Join(m.Namespaces, " ") != "kube-system pay shop" || len(m.Rows) != 3 {
		t.Fatalf("%+v", m)
	}
	pay, shop := m.Rows[1], m.Rows[2]
	if want := (ReachCell{Pairs: 2, Open: 1}); pay.Out[2] != want || shop.In[1] != want {
		t.Errorf("pay → shop: %+v, 거꾸로 센 것 %+v", pay.Out[2], shop.In[1])
	}
	if want := (ReachCell{Pairs: 2, Open: 2}); shop.Out[2] != want || shop.Workloads != 2 {
		t.Errorf("shop 안: %+v", shop)
	}
	if shop.OutsideIn.Verdict != reachMixed || shop.OutsideOut.Verdict != reachAllow {
		t.Errorf("밖: %+v %+v", shop.OutsideIn, shop.OutsideOut)
	}

	ns := "shop"
	m = NewState(t0, rows).ReachMatrix(&ns)
	if len(m.Rows) != 2 || m.Rows[0].Target.Name != "api" || m.Rows[0].In[1] != (ReachCell{Pairs: 1}) || m.Rows[1].In[1] != (ReachCell{Pairs: 1, Open: 1}) {
		t.Errorf("%+v", m.Rows)
	}
}

func TestReachNamespaceSubject(t *testing.T) {
	rows := reachRows(npol("shop", `{"podSelector":{"matchLabels":{"app":"api"}},"policyTypes":["Egress"]}`))
	m := NewState(t0, rows).Reach(nil, "ns:shop")
	if m.Subject == nil || m.Subject.Pods != 2 || m.Subject.Target.Kind != "Namespace" || m.OutsideOut.Verdict != reachMixed {
		t.Fatalf("%+v", m)
	}
	got := map[string]string{}
	for _, p := range m.Out {
		got[p.Target.Name] = p.Verdict
	}
	// 자기 자신은 빼므로 web 에게는 api 만, api 에게는 web 만 보낸다
	if fmt.Sprint(got) != "map[api:allow db:mixed dns:mixed web:deny]" {
		t.Errorf("%v", got)
	}
	if NewState(t0, rows).Reach(nil, "ns:none").Subject != nil {
		t.Error("없는 네임스페이스")
	}
}

const onlyGitHub = `
apiVersion: cilium.io/v2
kind: CiliumNetworkPolicy
metadata: {name: only, namespace: shop}
spec:
  endpointSelector: {}
  egress:
    - toEndpoints: [{matchLabels: {"k8s:io.kubernetes.pod.namespace": kube-system, "k8s:k8s-app": kube-dns}}]
      toPorts: [{ports: [{port: "53", protocol: ANY}], rules: {dns: [{matchPattern: "*"}]}}]
    - toFQDNs: [{matchName: github.com}]
      toPorts: [{ports: [{port: "443", protocol: TCP}]}]
    - toCIDR: [1.1.1.1/32]
`

func TestReachTestTargets(t *testing.T) {
	targets := []map[string]any{{"host": "github.com", "port": 443}, {"host": "example.com", "port": 443}, {"host": "1.1.1.1"}, {"host": "8.8.8.8", "port": 53, "protocol": "udp"}}
	code, out, raw := postTest(t, &fakeReader{rows: reachRows(idle)}, map[string]any{"from": []string{"ns:shop", "web"}, "targets": targets, "yaml": onlyGitHub})
	if code != 200 || len(out.Rows) != 2 || len(out.Targets) != 4 || out.Targets[0].Kind != "name" || out.Impact == nil || out.Impact.Workloads != 2 {
		t.Fatalf("%d %s", code, raw)
	}
	for _, row := range out.Rows {
		var before, after []string
		for i := range row.Before {
			before, after = append(before, row.Before[i].Verdict), append(after, row.After[i].Verdict)
		}
		if strings.Join(before, " ") != "allow allow allow allow" || strings.Join(after, " ") != "allow deny allow deny" {
			t.Errorf("%s: %v → %v", row.From.Name, before, after)
		}
		if s := row.After[1].Stop; s == nil || s.Kind != "egress" || s.Reason != "not_listed" || s.Policies[0].Name != "only" {
			t.Errorf("%+v", s)
		}
	}
	// 정책 없이 물으면 지금 판정만
	_, out, raw = postTest(t, &fakeReader{rows: reachRows(idle)}, map[string]any{"from": []string{"db", "ns:shop"}, "targets": []map[string]any{{"host": "ns:shop"}}})
	if len(out.Rows) != 3 || out.Rows[0].From.Name != "db" || out.Targets[0].Target.Kind != "Namespace" || out.Targets[0].Pods != 2 || out.Rows[0].After != nil || out.Impact != nil {
		t.Errorf("%s", raw)
	}
}

func TestReachTestRejects(t *testing.T) {
	ok := []map[string]any{{"host": "a.com"}}
	for name, c := range map[string]struct {
		body map[string]any
		code int
	}{
		"받는 곳 없음":  {map[string]any{}, 400},
		"너무 많음":    {map[string]any{"targets": make([]map[string]any, 11)}, 400},
		"이름이 아님":   {map[string]any{"targets": []map[string]any{{"host": "a b"}}}, 400},
		"포트":       {map[string]any{"targets": []map[string]any{{"host": "a.com", "port": 70000}}}, 400},
		"없는 보내는 곳": {map[string]any{"from": []string{"ns:none"}, "targets": ok}, 404},
		"보내는 곳 없음": {map[string]any{"targets": ok}, 400},
		"정책이 아님":   {map[string]any{"from": []string{"web"}, "targets": ok, "yaml": "kind: Pod"}, 400},
	} {
		if code, _, raw := postTest(t, &fakeReader{rows: reachRows(idle)}, c.body); code != c.code {
			t.Errorf("%s: %d %s", name, code, raw)
		}
	}
	s, h := newTestServer(&fakeReader{})
	s.Authz = &fixedScope{scope: scopeOf(t, "Pod")}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/security/reach/test", strings.NewReader(`{"targets":[{"host":"a.com"}]}`)))
	if code := get(t, h, "/api/v1/security/reach/matrix", nil); code != 403 || w.Code != 403 {
		t.Errorf("정책을 볼 수 없는데 %d %d", code, w.Code)
	}
}

// 큰 클러스터에서도 표를 바로 그릴 수 있어야 한다: 워크로드 200개, 정책 60개.
func TestReachMatrixSpeed(t *testing.T) {
	var rows []store.ResourceRow
	for i := range 200 {
		rows = append(rows, reachPodRow(fmt.Sprint("p", i), fmt.Sprint("n", i%20), fmt.Sprintf(`{"app":"a%d"}`, i), fmt.Sprintf(`,"podIP":"10.0.%d.%d"`, i/200, i%200)))
	}
	for i := range 60 {
		rows = append(rows, rawRow(fmt.Sprint("np", i), "NetworkPolicy", fmt.Sprint("n", i%20), fmt.Sprint("np", i), `{"spec":{"podSelector":{},"policyTypes":["Ingress","Egress"],"ingress":[{"from":[{"namespaceSelector":{}}],"ports":[{"port":80}]}],"egress":[{"to":[{"podSelector":{"matchLabels":{"app":"a1"}}}]}]}}`))
	}
	start := time.Now()
	NewState(t0, rows).ReachMatrix(nil)
	took := time.Since(start)
	t.Logf("%v", took)
	if took > 5*time.Second {
		t.Errorf("너무 느리다: %v", took)
	}
}
