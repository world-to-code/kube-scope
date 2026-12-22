package api

import (
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestRequestPaths(t *testing.T) {
	st := NewState(t0, []store.ResourceRow{
		rawRow("svc", "Service", "shop", "catalog", `{"spec":{"selector":{"app":"catalog"}}}`),
		rawRow("p1", "Pod", "shop", "catalog-v1-a", `{"meta":{"labels":{"app":"catalog","version":"v1"}},"status":{"phase":"Running"}}`),
		rawRow("p2", "Pod", "shop", "catalog-v1-b", `{"meta":{"labels":{"app":"catalog","version":"v1"}},"status":{"phase":"Running"}}`),
		rawRow("p3", "Pod", "shop", "catalog-v2-a", `{"meta":{"labels":{"app":"catalog","version":"v2"}},"status":{"phase":"Running"}}`),
		rawRow("p4", "Pod", "shop", "catalog-old", `{"meta":{"labels":{"app":"catalog","version":"v1"}},"status":{"phase":"Succeeded"}}`),
		rawRow("gw", "Gateway.networking.istio.io", "shop", "shop-gateway", `{"lens":{"fields":{}}}`),
		rawRow("vs", "VirtualService", "shop", "catalog", `{"lens":{"fields":{
			"spec.hosts[]":["catalog","shop.example.com"],"spec.http[].match[].uri":[{"prefix":"/catalog"}],
			"spec.http[].route[].destination.host":"catalog","spec.http[].route[].destination.subset":["v1","v2"],"spec.http[].route[].weight":[50],
			"spec.http[].route[]{destination.host,destination.subset,weight}":[{"destination.host":"catalog","destination.subset":"v1","weight":"50"},
				{"destination.host":"catalog.shop.svc.cluster.local","destination.subset":"v2","weight":"50"},{"destination.host":"other","weight":"0"}],"spec.http[].timeout":["3s"],"spec.http[].retries.attempts":[2]},
			"refs":[{"type":"routes","kind":"Service","namespace":"shop","name":"catalog"},
			{"type":"routes","kind":"Gateway.networking.istio.io","namespace":"shop","name":"shop-gateway","in":true}]}}`),
		rawRow("dr", "DestinationRule", "shop", "catalog", `{"lens":{"fields":{
			"spec.subsets[].name":["v1","v2"],"spec.subsets[].labels":[{"version":"v1"},{"version":"v2"}],
			"spec.trafficPolicy.tls.mode":"ISTIO_MUTUAL","spec.trafficPolicy.outlierDetection.consecutive5xxErrors":5},
			"refs":[{"type":"refers","kind":"Service","namespace":"shop","name":"catalog"}]}}`),
		rawRow("sm", "ServiceMonitor", "shop", "shop-apps", `{"lens":{"refs":[{"type":"selects","kind":"Service","namespace":"shop","name":"catalog"}]}}`),
		rawRow("ing", "Ingress", "shop", "catalog-direct", `{"spec":{"rules":[{"host":"catalog.example.com","http":{"paths":[{"backend":{"service":{"name":"catalog"}}}]}}]}}`),
	})
	svc, _ := st.Get("svc")
	got := requestPaths(st, svc)

	if got.Pods != 3 {
		t.Errorf("돌고 있는 Pod %d", got.Pods)
	}
	if len(got.Watchers) != 1 || got.Watchers[0].Name != "shop-apps" {
		t.Errorf("지표 %+v", got.Watchers)
	}
	if len(got.Rules) != 1 || got.Rules[0].TLS != "ISTIO_MUTUAL" || got.Rules[0].Outlier == "" || len(got.Rules[0].Subsets) != 2 ||
		got.Rules[0].Subsets[0].Pods != 2 || got.Rules[0].Subsets[1].Pods != 1 {
		t.Errorf("대상 규칙 %+v", got.Rules)
	}
	if len(got.Entries) != 2 {
		t.Fatalf("경로 %d개 %+v", len(got.Entries), got.Entries)
	}
	vs := got.Entries[0]
	if vs.Route.Name != "catalog" {
		vs = got.Entries[1]
	}
	if len(vs.Via) != 1 || vs.Via[0].Name != "shop-gateway" || vs.Timeout != "3s" || vs.Retries != "2번" || len(vs.Match) != 1 || vs.Match[0] != "prefix /catalog" {
		t.Errorf("VirtualService 경로 %+v", vs)
	}
	if len(vs.Splits) != 2 || vs.Splits[0].Subset != "v1" || *vs.Splits[0].Weight != 50 || *vs.Splits[0].Pods != 2 || *vs.Splits[1].Weight != 50 || *vs.Splits[1].Pods != 1 {
		t.Errorf("나눔 %+v", vs.Splits)
	}
	for _, e := range got.Entries {
		if e.Route.Kind == "Ingress" && (len(e.Splits) != 1 || e.Splits[0].Pods == nil || *e.Splits[0].Pods != 3) {
			t.Errorf("Ingress 는 나눔 없이 Pod 전부 %+v", e.Splits)
		}
	}
}

// 예전 에이전트처럼 목적지 줄이 없으면, 합쳐진 배열은 개수가 맞을 때만 짝짓는다.
func TestSplitsWithoutRows(t *testing.T) {
	svc := rawRow("svc", "Service", "shop", "catalog", `{}`)
	one := func(map[string]string) int { return 1 }
	got := splitsOf(map[string]any{"spec.http[].route[].destination.host": "catalog", "spec.http[].route[].destination.subset": []any{"v1", "v2"}, "spec.http[].route[].weight": []any{50.0}}, svc, nil, one)
	if len(got) != 2 || got[0].Weight != nil || got[1].Subset != "v2" {
		t.Errorf("가중치가 합쳐졌으면 비워 둔다 %+v", got)
	}
	if got := splitsOf(map[string]any{"spec.http[].route[].destination.host": []any{"catalog", "other"}}, svc, nil, one); got != nil {
		t.Errorf("호스트가 여럿이면 짝짓지 않는다 %+v", got)
	}
}
