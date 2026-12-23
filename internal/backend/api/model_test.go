package api

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

var t0 = time.Date(2026, 11, 30, 10, 0, 0, 0, time.UTC)

func row(uid, kind, ns, name, status string, owners ...string) store.ResourceRow {
	r := store.ResourceRow{UID: uid, Kind: kind, Namespace: ns, Name: name, Status: status, ObservedAt: t0, FirstSeenAt: t0}
	for i, o := range owners {
		r.OwnerRefs = append(r.OwnerRefs, store.OwnerRef{UID: o, Controller: i == 0})
	}
	return r
}

func withJSON(r store.ResourceRow, v any) store.ResourceRow {
	r.StatusJSON, _ = json.Marshal(v)
	return r
}

// demo: Deployment → ReplicaSet → Pod 2개(하나는 오류), Service → EndpointSlice → 두 Pod, PVC → PV, Pod → Node
func sample() *State {
	nodeName := func(n string) any { return map[string]any{"spec": map[string]any{"nodeName": n}} }
	return NewState(t0, []store.ResourceRow{
		row("d1", "Deployment", "demo", "web", "degraded"),
		row("rs1", "ReplicaSet", "demo", "web-1", "healthy", "d1"),
		withJSON(row("p1", "Pod", "demo", "web-1-a", "healthy", "rs1"), nodeName("n1")),
		withJSON(row("p2", "Pod", "demo", "web-1-b", "error", "rs1"), nodeName("n2")),
		row("rs0", "ReplicaSet", "demo", "web-0", "healthy", "d1"),
		row("s1", "Service", "demo", "web", ""),
		withJSON(row("es1", "EndpointSlice", "demo", "web-x", "", "s1"), map[string]any{"targets": []string{"p1", "p2", "gone"}}),
		withJSON(row("es2", "EndpointSlice", "demo", "web-y", "", "s1"), map[string]any{"targets": []string{"p1"}}),
		withJSON(row("c1", "PersistentVolumeClaim", "demo", "data", "healthy"), map[string]any{"spec": map[string]any{"volumeName": "pv-1"}}),
		row("pv1", "PersistentVolume", "", "pv-1", "healthy"),
		row("n1", "Node", "", "n1", "healthy"),
		row("n2", "Node", "", "n2", "healthy"),
		row("x1", "Pod", "other", "x", "pending", "missing-owner"),
	})
}

func edgeSet(es []Edge) map[string]bool {
	m := map[string]bool{}
	for _, e := range es {
		m[e.Source+" "+e.Type+" "+e.Target] = true
	}
	return m
}

func TestEdges(t *testing.T) {
	got := edgeSet(sample().Edges)
	for _, want := range []string{"d1 owns rs1", "rs1 owns p1", "rs1 owns p2", "s1 owns es1", "p1 runsOn n1", "p2 runsOn n2",
		"c1 binds pv1", "s1 selects p1", "s1 selects p2"} {
		if !got[want] {
			t.Errorf("관계가 없다: %s", want)
		}
	}
	if len(got) != 11 { // 위 9개 + d1 owns rs0 + s1 owns es2. 없는 Pod(gone)와 없는 소유자는 관계를 만들지 않고, s1→p1 은 한 번만
		t.Errorf("관계 수 %d: %v", len(got), got)
	}
}

// uses: 같은 네임스페이스에 있는 것만 잇는다.
func TestUsesEdges(t *testing.T) {
	pod := withJSON(row("p", "Pod", "a", "p", "healthy"), map[string]any{"spec": map[string]any{"uses": map[string]any{
		"persistentVolumeClaims": []string{"data"}, "configMaps": []string{"conf", "missing"}}}})
	got := edgeSet(NewState(t0, []store.ResourceRow{pod,
		row("pvc", "PersistentVolumeClaim", "a", "data", "healthy"),
		row("cm", "ConfigMap", "a", "conf", ""),
		row("cm-b", "ConfigMap", "b", "conf", ""),
		row("pvc-conf", "PersistentVolumeClaim", "a", "conf", ""),
	}).Edges)
	if len(got) != 2 || !got["p uses pvc"] || !got["p uses cm"] {
		t.Fatalf("관계: %v", got)
	}
}

func TestOwnersAndChildren(t *testing.T) {
	s := sample()
	owners := s.Owners("p2")
	if len(owners) != 2 || owners[0].UID != "rs1" || owners[1].UID != "d1" {
		t.Fatalf("소유 사슬: %+v", owners)
	}
	p, _ := s.Get("p2")
	if r := s.Resource(p); r.Owner == nil || r.Owner.UID != "rs1" {
		t.Fatalf("직속 소유자: %+v", r.Owner)
	}
	x, _ := s.Get("x1")
	if r := s.Resource(x); r.Owner != nil {
		t.Fatal("수집되지 않은 소유자는 null 이어야 한다")
	}
	ch := s.Children("rs1", 10)
	if len(ch) != 2 || ch[0].UID != "p2" {
		t.Fatalf("자식은 나쁜 것부터: %+v", ch)
	}
	rel := s.RelatedOf("p1", 10)
	if fmt.Sprint(len(rel)) != "2" { // runsOn n1 (out), selects from s1 (in)
		t.Fatalf("관계: %+v", rel)
	}
}

func TestNamespaces(t *testing.T) {
	ns := sample().Namespaces(map[string]int{"demo": 4})
	if ns[0].Namespace != "demo" || ns[0].Worst != StatusError || ns[0].Warnings != 4 || ns[0].Total != 9 {
		t.Fatalf("demo: %+v", ns[0])
	}
	if ns[0].ByStatus[StatusUnknown] != 3 || ns[0].ByStatus[StatusTerminating] != 0 {
		t.Fatalf("상태별 수는 키가 모두 있어야 하고 빈 상태는 unknown 이다: %+v", ns[0].ByStatus)
	}
	if ns[1].Namespace != "other" || ns[1].Worst != StatusPending {
		t.Fatalf("나쁜 순 정렬: %+v", ns[1])
	}
	if last := ns[len(ns)-1]; last.Namespace != "" || last.Worst != StatusHealthy {
		t.Fatalf("클러스터 범위: %+v", last)
	}
}

func TestListFilterAndOrder(t *testing.T) {
	s := sample()
	demo := "demo"
	got := s.List(Filter{Namespace: &demo, Kinds: map[string]bool{"Pod": true}})
	if len(got) != 2 || got[0].Name != "web-1-b" {
		t.Fatalf("%+v", got)
	}
	if got := s.List(Filter{Query: "WEB-1"}); len(got) != 3 {
		t.Fatalf("이름 검색은 대소문자를 가리지 않는다: %d", len(got))
	}
	if got := s.List(Filter{Statuses: map[string]bool{StatusUnknown: true}}); len(got) != 3 {
		t.Fatalf("unknown: %d", len(got))
	}
}

func nodeSet(g Graph) map[string]bool {
	m := map[string]bool{}
	for _, n := range g.Nodes {
		m[n.UID] = true
	}
	return m
}

func TestGraphNamespacePullsClusterScoped(t *testing.T) {
	demo := "demo"
	g := sample().Graph(Filter{Namespace: &demo})
	n := nodeSet(g)
	for _, uid := range []string{"d1", "p1", "n1", "n2", "pv1"} {
		if !n[uid] {
			t.Errorf("노드가 없다: %s", uid)
		}
	}
	if n["x1"] {
		t.Error("다른 네임스페이스의 리소스가 들어왔다")
	}
	for _, e := range g.Edges {
		if !n[e.Source] || !n[e.Target] {
			t.Errorf("끝이 없는 관계: %+v", e)
		}
	}
}

func TestGraphStatusKeepsAncestors(t *testing.T) {
	demo := "demo"
	g := sample().Graph(Filter{Namespace: &demo, Statuses: map[string]bool{StatusError: true, StatusPending: true}})
	n := nodeSet(g)
	if !n["p2"] || !n["rs1"] || !n["d1"] || !n["n2"] {
		t.Fatalf("오류 Pod 와 그 조상, 그 Pod 의 노드가 있어야 한다: %v", n)
	}
	if n["p1"] || n["rs0"] || n["s1"] {
		t.Fatalf("정상인 것이 들어왔다: %v", n)
	}
}

func TestGraphTruncates(t *testing.T) {
	rows := make([]store.ResourceRow, MaxGraphNodes+5)
	for i := range rows {
		rows[i] = row(fmt.Sprintf("u%d", i), "ConfigMap", "ns", fmt.Sprintf("c%05d", i), "")
	}
	g := NewState(t0, rows).Graph(Filter{})
	if !g.Truncated || len(g.Nodes) != MaxGraphNodes {
		t.Fatalf("truncated=%v nodes=%d", g.Truncated, len(g.Nodes))
	}
}

func TestSummary(t *testing.T) {
	pod := withJSON(row("p", "Pod", "demo", "p", "degraded"), map[string]any{
		"createdAt": "2026-11-30T01:02:03Z",
		"spec":      map[string]any{"nodeName": "n1", "containers": []map[string]any{{"name": "a", "image": "img:1"}, {"name": "b", "image": "img:2"}}},
		"status": map[string]any{"podIP": "10.0.0.1", "phase": "Running", "containerStatuses": []map[string]any{
			{"ready": true, "restartCount": 3}, {"ready": false, "restartCount": 2}}},
	})
	dep := withJSON(row("d", "Deployment", "demo", "d", "healthy"), map[string]any{
		"spec":   map[string]any{"replicas": 3, "template": map[string]any{"containers": []any{map[string]any{"name": "web", "image": "shop/web:a3f9"}}}},
		"status": map[string]any{"readyReplicas": 2, "updatedReplicas": 3}})
	// 거느린 ReplicaSet 둘: 늦게 만든 것이 마지막 배포
	rsOld := withJSON(row("rs1", "ReplicaSet", "demo", "d-1", "healthy", "d"), map[string]any{"createdAt": "2026-11-20T00:00:00Z"})
	rsNew := withJSON(row("rs2", "ReplicaSet", "demo", "d-2", "healthy", "d"), map[string]any{"createdAt": "2026-11-29T09:30:00Z"})
	pv := withJSON(row("v", "PersistentVolume", "", "v", "degraded"), map[string]any{
		"spec": map[string]any{"storageClassName": "fast", "claimRef": map[string]any{"namespace": "db", "name": "data"}}, "status": map[string]any{"phase": "Released"}})
	bad := row("x", "Pod", "demo", "x", "healthy")
	bad.StatusJSON = []byte(`{"spec":{"nodeNa`)
	st := NewState(t0, []store.ResourceRow{pod, dep, rsNew, rsOld, pv, bad, row("c", "ConfigMap", "demo", "c", "")})
	get := func(uid string) *Summary { r, _ := st.Get(uid); return st.Resource(r).Summary }

	p := get("p")
	if *p.Ready != 1 || *p.Desired != 2 || *p.Restarts != 5 || p.Node != "n1" || p.IP != "10.0.0.1" || len(p.Images) != 2 || p.CreatedAt.Hour() != 1 {
		t.Fatalf("Pod: %+v", p)
	}
	if d := get("d"); *d.Ready != 2 || *d.Desired != 3 || *d.UpToDate != 3 || *d.Available != 0 ||
		len(d.Images) != 1 || d.Images[0] != "shop/web:a3f9" || d.RolledAt == nil || !d.RolledAt.Equal(time.Date(2026, 11, 29, 9, 30, 0, 0, time.UTC)) {
		t.Fatalf("Deployment: %+v", d)
	}
	if v := get("v"); v.Claim != "db/data" || v.Phase != "Released" || v.StorageClass != "fast" {
		t.Fatalf("PV: %+v", v)
	}
	if get("x") != nil || get("c") != nil {
		t.Fatal("읽을 수 없거나 없는 JSON 은 요약이 없다")
	}
	b, _ := json.Marshal(get("d"))
	if string(b) != `{"ready":2,"desired":3,"upToDate":3,"available":0,"rolledAt":"2026-11-29T09:30:00Z","images":["shop/web:a3f9"]}` {
		t.Fatalf("해당하지 않는 필드는 빠진다: %s", b)
	}
}

// 끝난 Job 의 Pod 는 정상이지만 '완료'라는 이유가 붙는다. 실패한 Pod 나 이유가 이미 있는 것은 그대로다.
func TestCompletedPod(t *testing.T) {
	pod := func(uid, status, phase string) store.ResourceRow {
		return withJSON(row(uid, "Pod", "demo", uid, status), map[string]any{"status": map[string]any{"phase": phase}})
	}
	st := NewState(t0, []store.ResourceRow{pod("done", "healthy", "Succeeded"), pod("run", "healthy", "Running"), pod("fail", "error", "Failed")})
	for uid, want := range map[string]string{"done": ReasonCompleted, "run": "", "fail": ""} {
		r, _ := st.Get(uid)
		if got := st.Resource(r).Reason; got != want {
			t.Errorf("%s: %q", uid, got)
		}
	}
}

func TestServiceEndpointsAndPorts(t *testing.T) {
	svc := withJSON(row("s", "Service", "demo", "web", "healthy"), map[string]any{"spec": map[string]any{
		"type": "NodePort", "selector": map[string]any{"app": "web"},
		"ports": []map[string]any{{"port": 80, "targetPort": 8080, "protocol": "TCP", "nodePort": 30080}, {"port": 53, "targetPort": "dns", "protocol": "UDP"}}}})
	a := withJSON(row("e1", "EndpointSlice", "demo", "web-a", "healthy", "s"), map[string]any{"readyEndpointCount": 2, "notReadyEndpointCount": 1})
	b := withJSON(row("e2", "EndpointSlice", "demo", "web-b", "healthy", "s"), map[string]any{"readyEndpointCount": 0, "notReadyEndpointCount": 0})
	none := withJSON(row("n", "Service", "demo", "ext", "healthy"), map[string]any{"spec": map[string]any{"type": "ClusterIP"}})
	hpa := withJSON(row("h", "HorizontalPodAutoscaler", "demo", "web", "healthy"), map[string]any{"spec": map[string]any{
		"minReplicas": 1, "maxReplicas": 5, "metrics": []map[string]any{{"type": "Resource", "name": "cpu", "target": map[string]any{"averageUtilization": 70}}}}})
	st := NewState(t0, []store.ResourceRow{svc, a, b, none, hpa})
	get := func(uid string) *Summary { r, _ := st.Get(uid); return st.Resource(r).Summary }
	s := get("s")
	if *s.Ready != 2 || *s.Desired != 3 || !slices.Equal(s.Ports, []string{"80:30080→8080", "53→dns/UDP"}) {
		t.Fatalf("Service: ready=%v desired=%v ports=%v", *s.Ready, *s.Desired, s.Ports)
	}
	if n := get("n"); n.Ready != nil || n.Desired != nil {
		t.Fatalf("선택자 없는 Service 는 엔드포인트를 세지 않는다: %+v", n)
	}
	if h := get("h"); h.Metric != "cpu 70%" {
		t.Fatalf("HPA 목표: %q", h.Metric)
	}
}
