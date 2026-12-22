package api

import (
	"slices"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func catalogState() *State {
	pod := func(uid, ns, labels, phase string) store.ResourceRow {
		return rawRow(uid, "Pod", ns, uid, `{"meta":{"labels":`+labels+`},"status":{"phase":"`+phase+`"},"spec":{"priorityClassName":"high"}}`)
	}
	return NewState(t0, []store.ResourceRow{
		pod("web", "shop", `{"app":"web"}`, "Running"), pod("done", "shop", `{"app":"web"}`, "Succeeded"),
		pod("db", "shop", `{"app":"db"}`, "Running"), pod("far", "other", `{"app":"web"}`, "Running"),
		rawRow("pdb", "PodDisruptionBudget", "shop", "web", `{"spec":{"minAvailable":"50%","selector":{"matchLabels":{"app":"web"}}},"status":{"currentHealthy":1,"desiredHealthy":1,"disruptionsAllowed":0}}`),
		rawRow("none", "PodDisruptionBudget", "shop", "none", `{"spec":{"maxUnavailable":1}}`),
		rawRow("all", "PodDisruptionBudget", "other", "all", `{"spec":{"selector":{}}}`),
		rawRow("pc", "PriorityClass", "", "high", `{"spec":{"value":1000,"globalDefault":true}}`),
		rawRow("sc", "StorageClass", "", "fast", `{"spec":{"provisioner":"p.io","reclaimPolicy":"Delete","default":true}}`),
		rawRow("pvc", "PersistentVolumeClaim", "shop", "data", `{"spec":{"storageClassName":"fast","volumeName":"pv"}}`),
		rawRow("pv", "PersistentVolume", "", "pv", `{"spec":{"storageClassName":"fast"}}`),
		rawRow("node", "Node", "", "n1", `{}`),
		rawRow("va", "VolumeAttachment", "", "csi-1", `{"spec":{"nodeName":"n1","persistentVolumeName":"pv"}}`),
		rawRow("ic", "IngressClass", "", "nginx", `{"spec":{"controller":"k8s.io/ingress-nginx"}}`),
		rawRow("svc", "Service", "shop", "web", `{}`),
		rawRow("ing", "Ingress", "shop", "web", `{"spec":{"ingressClassName":"nginx","defaultBackend":"web","rules":[{"host":"a.example"},{"host":"a.example"}]},"status":{"loadBalancer":{"ingress":[{"ip":"10.0.0.9"}]}}}`),
		rawRow("grpc", "GRPCRoute", "shop", "g", `{"spec":{"hostnames":["g.example"],"rules":[{"matches":[{"method":{"service":"s"}}],"backendRefs":[{"name":"web"}]}]}}`),
		rawRow("quota", "ResourceQuota", "shop", "q", `{"status":{"hard":{"requests.cpu":"2","requests.memory":"4Gi","services.nodeports":"0"},"used":{"requests.cpu":"500m","requests.memory":"3Gi","services.nodeports":"0"}}}`),
		rawRow("pg", "Cluster", "shop", "pg", `{"status":{"phase":"ok","instances":2,"readyInstances":1,"currentPrimary":"pg-1"}}`),
	})
}

func TestCatalogEdges(t *testing.T) {
	var got []string
	for _, e := range catalogState().Edges {
		if e.Type == "protects" || e.Type == "refers" || e.Type == "routes" {
			got = append(got, e.Type+" "+e.Source+">"+e.Target)
		}
	}
	want := []string{
		"protects pdb>web", "protects all>far",
		"refers web>pc", "refers done>pc", "refers db>pc", "refers far>pc",
		"refers pvc>sc", "refers pv>sc", "refers va>pv", "refers va>node", "refers ing>ic",
		"routes ing>svc", "routes grpc>svc",
	}
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("관계\n got %v\nwant %v", got, want)
	}
}

// 공용 설정은 네임스페이스 그래프에 딸려 오지 않고, 그 선도 그래프에 없다. 상세의 관련 리소스에는 있다.
func TestGraphLeavesOutConfigRefs(t *testing.T) {
	s := catalogState()
	shop := "shop"
	for _, n := range s.Graph(Filter{Namespace: &shop}).Nodes {
		if slices.Contains([]string{"StorageClass", "PriorityClass", "IngressClass"}, n.Kind) {
			t.Errorf("%s 가 딸려 왔다", n.Kind)
		}
	}
	for _, e := range s.Graph(Filter{}).Edges {
		if e.Type == "refers" {
			t.Errorf("그래프에 refers 가 있다: %+v", e)
		}
	}
	for _, n := range s.Graph(Filter{Namespace: &shop}).Nodes {
		switch {
		case n.Kind == "ResourceQuota" && (n.Quota == nil || *n.Quota != GraphQuota{Item: "requests.memory", Percent: 75}):
			t.Errorf("할당량: %+v", n.Quota)
		case n.Kind != "ResourceQuota" && n.Quota != nil:
			t.Errorf("%s 에 할당량: %+v", n.Kind, n.Quota)
		}
	}
	if got := s.RelatedOf("sc", 10); len(got) != 2 {
		t.Errorf("StorageClass 를 쓰는 것: %+v", got)
	}
}

func TestCatalogSummaries(t *testing.T) {
	s := catalogState()
	sum := func(uid string) *Summary { return s.summaries[s.byUID[uid]] }
	if p := sum("pdb"); *p.Ready != 1 || p.Extra["minAvailable"] != "50%" || p.Extra["allowed"] != "0" {
		t.Errorf("PDB: %+v", p)
	}
	if q := sum("quota"); q.Extra["tightest"] != "requests.memory" || q.Extra["percent"] != "75" {
		t.Errorf("ResourceQuota: %+v", q)
	}
	if c := sum("sc"); c.Type != "p.io" || c.Extra["default"] != "true" || c.Extra["reclaim"] != "Delete" {
		t.Errorf("StorageClass: %+v", c)
	}
	if i := sum("ing"); i.Type != "nginx" || i.IP != "10.0.0.9" || !slices.Equal(i.Hosts, []string{"a.example"}) {
		t.Errorf("Ingress: %+v", i)
	}
	if g := sum("grpc"); !slices.Equal(g.Hosts, []string{"g.example"}) {
		t.Errorf("GRPCRoute: %+v", g)
	}
	if c := sum("pg"); *c.Ready != 1 || *c.Desired != 2 || c.Extra["primary"] != "pg-1" {
		t.Errorf("Cluster: %+v", c)
	}
	if v := sum("va"); v.Node != "n1" || v.Volume != "pv" {
		t.Errorf("VolumeAttachment: %+v", v)
	}
}
