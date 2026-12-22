package api

import (
	"slices"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/lens"
)

func TestLensEdgesAndColumns(t *testing.T) {
	st := NewState(t0, []store.ResourceRow{
		rawRow("svc", "Service", "shop", "reviews", `{"meta":{"labels":{"app":"reviews"}},"spec":{}}`),
		rawRow("svc2", "Service", "shop", "other", `{"meta":{"labels":{"app":"other"}},"spec":{}}`),
		rawRow("dep", "Deployment", "shop", "worker", `{}`),
		rawRow("p1", "Pod", "shop", "reviews-1", `{"meta":{"labels":{"app":"reviews"}},"status":{"phase":"Running"}}`),
		rawRow("p2", "Pod", "shop", "done-1", `{"meta":{"labels":{"app":"reviews"}},"status":{"phase":"Succeeded"}}`),
		rawRow("p3", "Pod", "pay", "pay-1", `{"meta":{"labels":{"app":"pay"}},"status":{"phase":"Running"}}`),
		rawRow("gw", "Gateway.networking.istio.io", "istio-system", "public", `{"lens":{"fields":{}}}`),
		rawRow("vs", "VirtualService", "shop", "reviews", `{"lens":{"fields":{"spec.hosts[]":["reviews"],"spec.http[].route[].weight":[90,10]},
			"refs":[{"type":"routes","kind":"Service","namespace":"shop","name":"reviews"},{"type":"routes","kind":"Service","namespace":"shop","name":"reviews"},
			{"type":"routes","kind":"Service","namespace":"shop","name":"missing"},{"type":"routes","kind":"Gateway.networking.istio.io","namespace":"istio-system","name":"public","in":true}]}}`),
		rawRow("ap", "AuthorizationPolicy.security.istio.io", "shop", "deny-all", `{"lens":{"refs":[{"type":"protects","kind":"Pod","namespace":"shop","all":true}]}}`),
		rawRow("sm", "ServiceMonitor", "shop", "reviews", `{"lens":{"refs":[{"type":"selects","kind":"Service","namespace":"shop","selector":{"app":"reviews"}}]}}`),
		rawRow("so", "ScaledObject", "shop", "worker", `{"lens":{"refs":[{"type":"scales","kind":"Deployment","namespace":"shop","name":"worker"}]}}`),
	})
	want := []Edge{
		{Source: "vs", Target: "svc", Type: "routes"},
		{Source: "gw", Target: "vs", Type: "routes"},
		{Source: "ap", Target: "p1", Type: "protects"},
		{Source: "sm", Target: "svc", Type: "selects"},
		{Source: "so", Target: "dep", Type: "scales"},
	}
	var got []Edge
	for _, e := range st.Edges {
		if slices.Contains([]string{"vs", "gw", "ap", "sm", "so"}, e.Source) {
			got = append(got, e)
		}
	}
	if len(got) != len(want) {
		t.Fatalf("선 %d개 %+v", len(got), got)
	}
	for _, e := range want {
		if !slices.Contains(got, e) {
			t.Errorf("없는 선 %+v", e)
		}
	}
	s := st.summaries[st.byUID["vs"]]
	if s == nil || s.Extra["spec.hosts[]"] != "reviews" || s.Extra["spec.http[].route[].weight"] != "90, 10" {
		t.Errorf("목록 칸 %+v", s)
	}
}

// 렌즈의 저장 이름은 기본 종류와 겹치지 않는다 (겹치면 as 로 그룹을 붙인다).
func TestLensKindsDoNotCollide(t *testing.T) {
	seen := map[string]int{}
	for _, k := range Kinds {
		seen[k]++
	}
	for k, n := range seen {
		if n > 1 {
			t.Errorf("%s 가 %d번", k, n)
		}
	}
	for _, l := range lens.All() {
		if l.As == "" && slices.Contains(Kinds[:len(Kinds)-len(lens.All())], l.Kind) {
			t.Errorf("%s 가 기본 종류와 겹친다", l.Key())
		}
	}
}
