package api

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func infoRow(kind, ns, name, js string) store.ResourceRow {
	r := row(kind+"/"+ns+"/"+name, kind, ns, name, "healthy")
	r.StatusJSON = json.RawMessage(js)
	return r
}

func TestSplitImage(t *testing.T) {
	for image, want := range map[string][2]string{
		"quay.io/cilium/cilium:v1.19.4@sha256:ab": {"quay.io/cilium/cilium", "v1.19.4"},
		"localhost:5000/etcd":                     {"localhost:5000/etcd", ""},
		"localhost:5000/etcd:3.6":                 {"localhost:5000/etcd", "3.6"},
		"etcd@sha256:ab":                          {"etcd", ""},
		"":                                        {"", ""},
	} {
		if repo, tag := splitImage(image); repo != want[0] || tag != want[1] {
			t.Errorf("%s: %q %q", image, repo, tag)
		}
	}
}

func TestClusterInfo(t *testing.T) {
	work := func(chart, instance, app, created string) string {
		return `{"createdAt":"` + created + `","meta":{"labels":{"helm.sh/chart":"` + chart + `","app.kubernetes.io/instance":"` + instance + `","app.kubernetes.io/version":"9.9"},"annotations":{"argocd.argoproj.io/tracking-id":"` + app + `:apps/Deployment:x/y"}}}`
	}
	app := func(chart, version string) string {
		return `{"spec":{"source":{"chart":"` + chart + `","targetRevision":"` + version + `"},"destinationNamespace":"monitoring"},"status":{"sync":"Synced","health":"Healthy","operation":{"finishedAt":"2026-06-08T05:53:10Z"}}}`
	}
	info := NewState(t0, []store.ResourceRow{
		infoRow("Node", "", "b", `{"status":{"nodeInfo":{"kubeletVersion":"v1.35.2","containerRuntimeVersion":"containerd://2.2.4"}}}`),
		infoRow("Node", "", "a", `{"status":{"nodeInfo":{"kubeletVersion":"v1.35.5"}}}`),
		infoRow("Pod", "kube-system", "c1", `{"spec":{"containers":[{"image":"quay.io/cilium/cilium:v1.19.4@sha256:ab"},{"image":"quay.io/cilium/cilium:v1.19.4"}]},"status":{"phase":"Running"}}`),
		infoRow("Pod", "kube-system", "c2", `{"spec":{"containers":[{"image":"quay.io/cilium/cilium:v1.19.3"}]},"status":{"phase":"Running"}}`),
		infoRow("Pod", "kube-system", "c3", `{"spec":{"containers":[{"image":"quay.io/cilium/cilium:v1.0.0"}]},"status":{"phase":"Succeeded"}}`),
		infoRow("Pod", "x", "notetcd", `{"spec":{"containers":[{"image":"example.com/my-etcd:1"}]},"status":{"phase":"Running"}}`),
		infoRow("Deployment", "monitoring", "d1", work("kube-state-metrics-7.4.0", "kps", "kps", "2026-06-02T00:00:00Z")),
		infoRow("Deployment", "monitoring", "d2", work("kube-state-metrics-7.4.0", "kps", "kps", "2026-06-01T00:00:00Z")),
		infoRow("StatefulSet", "monitoring", "loki", work("loki-7.0.0", "loki", "loki", "2026-06-01T00:00:00Z")),
		infoRow("Deployment", "cicd", "argocd", work("argo-cd-v9.5.16", "argocd", "", "2026-06-01T00:00:00Z")),
		infoRow("Deployment", "x", "bad", work("nochart", "x", "", "2026-06-01T00:00:00Z")),
		infoRow("Application", "cicd", "kps", app("kube-prometheus-stack", "86.0.1")),
		infoRow("Application", "cicd", "loki", app("loki", "7.0.0")),
		infoRow("Application", "cicd", "git-only", `{"spec":{"source":{"path":"x"}}}`),
		infoRow("Application", "team-a", "same", app("redis", "1.0.0")),
		infoRow("Application", "team-b", "same", app("redis", "2.0.0")),
		infoRow("Deployment", "x", "broken", `{"meta":`),
	}).ClusterInfo(true)

	if len(info.Nodes) != 2 || info.Nodes[0].Node.Name != "a" || info.Nodes[1].Runtime != "containerd://2.2.4" {
		t.Errorf("노드: %+v", info.Nodes)
	}
	if len(info.Components) != 1 || info.Components[0].Pods != 2 || strings.Join(info.Components[0].Versions, ",") != "v1.19.3,v1.19.4" {
		t.Errorf("구성 요소: %+v", info.Components)
	}
	var got []string
	for _, c := range info.Charts {
		s := c.Chart + "@" + c.Version
		if c.App != nil {
			s += "<" + c.App.Name + ":" + c.App.Chart + "@" + c.App.Version
		}
		got = append(got, s)
	}
	want := "argo-cd@v9.5.16 kube-prometheus-stack@<kps:kube-prometheus-stack@86.0.1 kube-state-metrics@7.4.0<kps:kube-prometheus-stack@86.0.1 loki@7.0.0<loki:loki@7.0.0"
	if strings.Join(got, " ") != want {
		t.Errorf("차트: %s", strings.Join(got, " "))
	}
	var ids []string
	for _, in := range info.Installs {
		s := in.ID + "="
		for _, w := range in.Workloads {
			s += w.Name + ","
		}
		if in.App != nil {
			s += in.App.Health
		}
		ids = append(ids, s)
	}
	if got, want := strings.Join(ids, " "), "argo:git-only= argo:kps=d1,d2,Healthy argo:loki=loki,Healthy helm:cicd/argocd=argocd, helm:x/x=bad,"; got != want {
		t.Errorf("설치: %s\n기대: %s", got, want)
	}
	if info.Charts[0].Install != "helm:cicd/argocd" || info.Charts[1].Install != "argo:kps" || info.Charts[2].Install != "argo:kps" {
		t.Errorf("차트를 설치한 것: %+v", info.Charts)
	}
	if c := info.Charts[2]; c.Workloads != 2 || c.Oldest == nil || c.Oldest.Day() != 1 || c.AppVersion != "9.9" {
		t.Errorf("합친 차트: %+v", c)
	}
}

// 볼 수 없는 종류는 나오지 않고, 아무것도 없어도 목록은 비어 있을 뿐이다.
func TestClusterInfoEndpoint(t *testing.T) {
	s, h := newTestServer(&fakeReader{})
	var out map[string]any
	if code := get(t, h, "/api/v1/cluster/info", &out); code != 200 {
		t.Fatalf("응답 %d", code)
	}
	for _, k := range []string{"nodes", "components", "charts", "installs"} {
		if v, ok := out[k].([]any); !ok || len(v) != 0 {
			t.Errorf("%s: %v", k, out[k])
		}
	}
	s.Authz = &fixedScope{}
	if code := get(t, h, "/api/v1/cluster/info", nil); code != 503 {
		t.Errorf("권한을 모르는데 %d", code)
	}
}

func TestClusterInfoReserved(t *testing.T) {
	pod := func(node, cpu, mem, phase string) string {
		return `{"spec":{"nodeName":"` + node + `","scheduling":{"requests":{"cpu":"` + cpu + `","memory":"` + mem + `"}}},"status":{"phase":"` + phase + `"}}`
	}
	rows := []store.ResourceRow{
		infoRow("Node", "", "n1", `{"status":{"allocatable":{"cpu":"4","memory":"8Gi","pods":"110"}}}`),
		infoRow("Node", "", "n2", `{"status":{}}`),
		infoRow("Pod", "a", "p1", pod("n1", "500m", "1Gi", "Running")),
		infoRow("Pod", "a", "p2", pod("n1", "1500m", "3Gi", "Running")),
		infoRow("Pod", "a", "done", pod("n1", "4", "8Gi", "Succeeded")),
	}
	info := NewState(t0, rows).ClusterInfo(true)
	r := info.Nodes[0].Reserved
	if r == nil || r.CPU != 2 || r.CPUMax != 4 || r.Memory != 4<<30 || r.MemoryMax != 8<<30 || r.Pods != 2 || r.PodsMax != 110 || r.Partial {
		t.Errorf("n1 예약: %+v", r)
	}
	if info.Nodes[1].Reserved != nil {
		t.Errorf("할당 가능량을 모르면 없다: %+v", info.Nodes[1].Reserved)
	}
	if r := NewState(t0, rows).ClusterInfo(false).Nodes[0].Reserved; r == nil || !r.Partial {
		t.Errorf("모든 Pod 를 못 보면 일부: %+v", r)
	}
}
