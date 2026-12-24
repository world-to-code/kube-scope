package api

import (
	"encoding/json"
	"slices"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func platformState() *State {
	return NewState(t0, []store.ResourceRow{
		rawRow("gw", "Gateway", "ingress", "public", `{"spec":{"gatewayClassName":"cilium"},"status":{"addresses":[{"type":"IPAddress","value":"10.0.0.1"}],"listeners":[{"attachedRoutes":1},{"attachedRoutes":2}]}}`),
		rawRow("rt", "HTTPRoute", "shop", "web", `{"spec":{"hostnames":["shop.example"],"parentRefs":[{"group":"gateway.networking.k8s.io","kind":"Gateway","namespace":"ingress","name":"public"},{"group":"","kind":"Service","name":"web"}],
			"rules":[{"backendRefs":[{"group":"","kind":"Service","name":"web"}]},{"backendRefs":[{"name":"web"},{"group":"other.io","kind":"Bucket","name":"web"},{"name":"gone"}]}]}}`),
		rawRow("ing", "Ingress", "shop", "web", `{"spec":{"rules":[{"http":{"paths":[{"backend":{"service":{"name":"web","port":80}}}]}}]}}`),
		rawRow("svc", "Service", "shop", "web", `{"spec":{"type":"ClusterIP"}}`),
		rawRow("svc2", "Service", "other", "web", `{}`),
		rawRow("dep", "Deployment", "shop", "web", `{"spec":{"replicas":2}}`),
		rawRow("hpa", "HorizontalPodAutoscaler", "shop", "web", `{"spec":{"minReplicas":1,"maxReplicas":5,"scaleTargetRef":{"apiVersion":"apps/v1","kind":"Deployment","name":"web"}},"status":{"currentReplicas":2,"desiredReplicas":3}}`),
		rawRow("hpa2", "HorizontalPodAutoscaler", "shop", "crd", `{"spec":{"scaleTargetRef":{"apiVersion":"example.io/v1","kind":"Deployment","name":"web"}}}`),
		rawRow("sa", "ServiceAccount", "shop", "runner", `{}`),
		rawRow("pod", "Pod", "shop", "web-1", `{"spec":{"serviceAccountName":"runner"}}`),
		rawRow("ns", "Namespace", "", "shop", `{"status":{"phase":"Active"}}`),
		rawRow("node", "Node", "", "n1", `{"spec":{"unschedulable":true},"status":{"addresses":{"InternalIP":"10.0.0.2"},"allocatable":{"cpu":"8"}}}`),
	})
}

func TestPlatformEdges(t *testing.T) {
	want := []Edge{
		{Source: "gw", Target: "rt", Type: "routes"}, {Source: "rt", Target: "svc", Type: "routes"}, {Source: "ing", Target: "svc", Type: "routes"},
		{Source: "hpa", Target: "dep", Type: "scales"}, {Source: "pod", Target: "sa", Type: "uses"},
	}
	got := platformState().Edges
	if len(got) != len(want) {
		t.Fatalf("관계 %d개, want %d: %+v", len(got), len(want), got)
	}
	for _, e := range want {
		if !slices.Contains(got, e) {
			t.Errorf("%+v 가 없다: %+v", e, got)
		}
	}
}

// Gateway 의 네임스페이스만 골라도 HTTPRoute 가, 앱 네임스페이스만 골라도 Gateway 가 보인다. 그 너머로는 번지지 않는다.
func TestGraphFollowsRoutesAcrossNamespaces(t *testing.T) {
	s := platformState()
	uids := func(f Filter) []string {
		var out []string
		for _, n := range s.Graph(f).Nodes {
			out = append(out, n.UID)
		}
		slices.Sort(out)
		return out
	}
	ingress, shop := "ingress", "shop"
	if got := uids(Filter{Namespace: &ingress}); !slices.Equal(got, []string{"gw", "rt"}) {
		t.Errorf("ingress: %v", got)
	}
	if got := uids(Filter{Namespace: &shop}); !slices.Contains(got, "gw") || slices.Contains(got, "svc2") {
		t.Errorf("shop: %v", got)
	}
	if got := uids(Filter{Namespace: &ingress, Statuses: map[string]bool{"error": true}}); len(got) != 0 {
		t.Errorf("문제만 볼 때는 더하지 않는다: %v", got)
	}
}

func TestPlatformSummaries(t *testing.T) {
	s := platformState()
	sum := func(uid string) *Summary { return s.summaries[s.byUID[uid]] }
	if h := sum("hpa"); *h.Min != 1 || *h.Max != 5 || *h.Ready != 2 || *h.Desired != 3 || h.Target != "Deployment/web" {
		t.Errorf("HPA: %+v", h)
	}
	if g := sum("gw"); g.Type != "cilium" || g.IP != "10.0.0.1" || *g.Routes != 3 {
		t.Errorf("Gateway: %+v", g)
	}
	if r := sum("rt"); !slices.Equal(r.Hosts, []string{"shop.example"}) || !slices.Equal(r.Gateways, []string{"ingress/public"}) ||
		!slices.Equal(r.Backends, []string{"web", "web 33%", "gone 33%"}) {
		t.Errorf("HTTPRoute: %+v", r)
	}
	if sum("ns").Phase != "Active" || sum("node").CPU != "8" || !sum("node").Unschedulable {
		t.Errorf("Namespace %+v, Node %+v", sum("ns"), sum("node"))
	}
}

func TestRouteBackends(t *testing.T) {
	var d httpRouteDetail
	raw := `{"spec":{"rules":[{"backendRefs":[{"name":"web","port":80,"weight":90},{"name":"web-canary","port":80,"weight":10}]},{"backendRefs":[{"name":"api","namespace":"other","port":8080}]}]}}`
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		t.Fatal(err)
	}
	if got := routeBackends(d, "shop"); !slices.Equal(got, []string{"web:80 90%", "web-canary:80 10%", "other/api:8080"}) {
		t.Errorf("가는 곳: %v", got)
	}
}
