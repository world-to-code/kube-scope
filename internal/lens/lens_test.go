package lens

import (
	"encoding/json"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
)

func obj(t *testing.T, s string) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(s), &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func get(t *testing.T, group, resource string) Lens {
	t.Helper()
	l, ok := For(group, resource)
	if !ok {
		t.Fatalf("%s.%s 렌즈가 없다", resource, group)
	}
	return l
}

// 웹이 같은 표를 읽는다.
func TestWebCopyIsSame(t *testing.T) {
	web, err := os.ReadFile("../../web/src/lib/lenses.json")
	if err != nil {
		t.Fatal(err)
	}
	if string(web) != string(raw) {
		t.Fatal("web/src/lib/lenses.json 이 internal/lens/lenses.json 과 다르다 (cp 로 맞춘다)")
	}
}

func TestValuesPath(t *testing.T) {
	o := obj(t, `{"metadata":{"labels":{"strimzi.io/cluster":"main"}},"spec":{"http":[{"route":[{"destination":{"host":"a"}},{"destination":{"host":"b"}}]},{"route":[{"destination":{"host":"a"}}]}]}}`)
	if got := Values(o, "spec.http[].route[].destination.host"); len(got) != 3 {
		t.Errorf("목록 %v", got)
	}
	if got := Values(o, `metadata.labels["strimzi.io/cluster"]`); len(got) != 1 || got[0] != "main" {
		t.Errorf("점이 든 키 %v", got)
	}
}

func TestVirtualService(t *testing.T) {
	l := get(t, "networking.istio.io", "virtualservices")
	o := obj(t, `{"metadata":{"namespace":"shop","name":"reviews"},"spec":{"hosts":["reviews"],"gateways":["istio-system/public","mesh"],
	"http":[{"route":[{"destination":{"host":"reviews","subset":"v1"},"weight":90},{"destination":{"host":"reviews-v2.shop.svc.cluster.local"},"weight":10}]},
	{"route":[{"destination":{"host":"api.example.com"}}]}]}}`)
	got := l.Targets(o)
	want := []Target{
		{Type: "routes", Kind: "Service", Namespace: "shop", Name: "reviews"},
		{Type: "routes", Kind: "Service", Namespace: "shop", Name: "reviews-v2"},
		{Type: "routes", Kind: "Gateway.networking.istio.io", Namespace: "istio-system", Name: "public", In: true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("refs\n got %+v\nwant %+v", got, want)
	}
	f := l.Extract(o)["lens"].(map[string]any)["fields"].(map[string]any)
	if !reflect.DeepEqual(f["spec.http[].route[].weight"], []any{float64(90), float64(10)}) || !reflect.DeepEqual(f["spec.hosts[]"], []any{"reviews"}) {
		t.Errorf("fields %v", f)
	}
	if s, _ := l.Health(o); s != "healthy" {
		t.Errorf("상태 규칙 없는 종류는 정상 %s", s)
	}
}

func TestSelectorAndFallback(t *testing.T) {
	ap := get(t, "security.istio.io", "authorizationpolicies")
	if got := ap.Targets(obj(t, `{"metadata":{"namespace":"shop"},"spec":{"action":"DENY"}}`)); len(got) != 1 || !got[0].All || got[0].Kind != "Pod" {
		t.Errorf("셀렉터가 없으면 네임스페이스 전체 %+v", got)
	}
	srv := get(t, "policy.linkerd.io", "servers")
	if got := srv.Targets(obj(t, `{"metadata":{"namespace":"shop"},"spec":{}}`)); len(got) != 0 {
		t.Errorf("empty 가 아니면 셀렉터 없이 고르지 않는다 %+v", got)
	}
	es := get(t, "external-secrets.io", "externalsecrets")
	got := es.Targets(obj(t, `{"metadata":{"namespace":"shop","name":"db"},"spec":{"secretStoreRef":{"kind":"ClusterSecretStore","name":"vault"}}}`))
	if len(got) != 2 || got[0].Name != "db" || got[0].Kind != "Secret" || got[1].Kind != "ClusterSecretStore" {
		t.Errorf("target.name 이 없으면 자기 이름, 저장소 종류는 kindPath %+v", got)
	}
	nc := get(t, "karpenter.sh", "nodeclaims")
	if got := nc.Targets(obj(t, `{"metadata":{"name":"c1","labels":{"karpenter.sh/nodepool":"general"}},"status":{"nodeName":"n1"}}`)); len(got) != 2 || got[0].Namespace != "" || !got[1].In {
		t.Errorf("클러스터 범위 %+v", got)
	}
}

func TestHealth(t *testing.T) {
	ks := get(t, "kustomize.toolkit.fluxcd.io", "kustomizations")
	cases := map[string][2]string{
		`{"status":{"conditions":[{"type":"Ready","status":"True"}]}}`:                                {"healthy", ""},
		`{"status":{"conditions":[{"type":"Ready","status":"False","reason":"BuildFailed"}]}}`:        {"error", "BuildFailed"},
		`{"status":{"conditions":[{"type":"Ready","status":"False","reason":"DependencyNotReady"}]}}`: {"pending", "DependencyNotReady"},
		`{"status":{"conditions":[{"type":"Ready","status":"False","reason":"Suspended"}]}}`:          {"degraded", "Suspended"},
		`{"status":{"conditions":[{"type":"Ready","status":"Unknown","reason":"Progressing"}]}}`:      {"pending", "Progressing"},
		`{"status":{}}`: {"pending", "NoStatus"},
	}
	for in, want := range cases {
		if s, r := ks.Health(obj(t, in)); s != want[0] || r != want[1] {
			t.Errorf("%s → %s %s, want %v", in, s, r, want)
		}
	}
	ro := get(t, "argoproj.io", "rollouts")
	if s, r := ro.Health(obj(t, `{"status":{"phase":"Degraded"}}`)); s != "error" || r != "Degraded" {
		t.Errorf("phase %s %s", s, r)
	}
	if s, _ := ro.Health(obj(t, `{"status":{"phase":"Weird"}}`)); s != "unknown" {
		t.Errorf("모르는 phase %s", s)
	}
}

func TestHost(t *testing.T) {
	for h, want := range map[string][3]string{
		"web": {"web", "shop", "y"}, "web.pay": {"web", "pay", "y"}, "web.pay.svc.cluster.local": {"web", "pay", "y"},
		"api.example.com": {"", "", ""}, "*.shop.svc.cluster.local": {"", "", ""},
	} {
		n, ns, ok := host(h, "shop")
		if n != want[0] || ns != want[1] || ok != (want[2] == "y") {
			t.Errorf("%s → %s %s %v", h, n, ns, ok)
		}
	}
}

func TestValidate(t *testing.T) {
	bad := []Lens{{Group: "a", Versions: []string{"v1"}, Resource: "xs", Kind: "X", Label: "x", Role: "route"}, {Group: "b", Versions: []string{"v1"}, Resource: "xs", Kind: "X", Label: "x", Role: "route"}}
	if validate(bad) == nil {
		t.Error("같은 저장 이름을 막아야 한다")
	}
	if validate([]Lens{{Group: "a", Versions: []string{"v1"}, Resource: "xs", Kind: "X", Label: "x", Role: "nope"}}) == nil {
		t.Error("모르는 역할")
	}
	if validate([]Lens{{Group: "a", Versions: []string{"v1"}, Resource: "xs", Kind: "X", Label: "x", Role: "route", Keep: []string{"a"}, Columns: []Column{{Key: "b"}}}}) == nil {
		t.Error("keep 에 없는 칸")
	}
}

// 에이전트의 읽기 권한에 렌즈마다 규칙이 있다.
func TestAgentRBACCoversLenses(t *testing.T) {
	b, err := os.ReadFile("../../deploy/kubescope-agent/rbac.yaml")
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	for _, l := range All() {
		found := false
		for _, part := range strings.Split(s, "  - apiGroups: ["+l.Group+"]\n    resources: [")[1:] {
			if res := part[:strings.Index(part, "]")]; slices.Contains(strings.Split(res, ", "), l.Resource) {
				found = true
			}
		}
		if !found {
			t.Errorf("%s: 읽기 규칙이 없다", l.Key())
		}
	}
}

func TestRowsKeepEachItem(t *testing.T) {
	obj := map[string]any{"spec": map[string]any{"http": []any{map[string]any{"route": []any{
		map[string]any{"destination": map[string]any{"host": "a", "subset": "v1"}, "weight": 50.0},
		map[string]any{"destination": map[string]any{"host": "a", "subset": "v2"}, "weight": 50.0},
	}}}}}
	l := Lens{Keep: []string{"spec.http[].route[]{destination.host,destination.subset,weight}"}}
	f := l.Extract(obj)["lens"].(map[string]any)["fields"].(map[string]any)
	rows, _ := f["spec.http[].route[]{destination.host,destination.subset,weight}"].([]any)
	if len(rows) != 2 || rows[1].(map[string]any)["destination.subset"] != "v2" || rows[1].(map[string]any)["weight"] != "50" {
		t.Errorf("줄 %+v", rows)
	}
}
