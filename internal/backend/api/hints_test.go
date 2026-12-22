package api

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func factsRow(uid, kind, ns, name, raw string) store.ResourceRow {
	r := row(uid, kind, ns, name, "healthy")
	r.StatusJSON = json.RawMessage(raw)
	return r
}

func TestManifestHints(t *testing.T) {
	f := &fakeReader{rows: []store.ResourceRow{
		factsRow("n1", "Node", "", "n1", `{"meta":{"labels":{"disk":"ssd","zone":"a"}},"spec":{"taints":[{"key":"gpu","value":"yes","effect":"NoSchedule"}]}}`),
		factsRow("n2", "Node", "", "n2", `{"meta":{"labels":{"disk":"hdd","zone":"a"}},"spec":{"taints":[{"key":"gpu","value":"yes","effect":"NoSchedule"}]}}`),
		factsRow("n3", "Node", "", "n3", `{"meta":{"labels":{"zone":"b"}}}`),
		factsRow("p1", "Pod", "demo", "web-1", `{"meta":{"labels":{"app":"web","tier":"front"}},"spec":{"containers":[{"image":"ghcr.io/me/web:1.2"},{"image":"busybox:1.36"}]}}`),
		factsRow("p2", "Pod", "demo", "web-2", `{"meta":{"labels":{"app":"web"}},"spec":{"containers":[{"image":"ghcr.io/me/web:1.3"}]}}`),
		factsRow("p3", "Pod", "other", "db-0", `{"meta":{"labels":{"app":"db"}},"spec":{"containers":[{"image":"postgres:17"}]}}`),
		factsRow("s1", "Namespace", "", "demo", `{"meta":{"labels":{"kubernetes.io/metadata.name":"demo","team":"shop"}}}`),
		factsRow("s2", "Namespace", "", "other", `{"meta":{"labels":{"kubernetes.io/metadata.name":"other"}}}`),
		factsRow("d1", "Deployment", "demo", "web", `{"meta":{"labels":{"ignored":"yes"}}}`),
	}}
	_, h := newTestServer(f)
	var got manifestHints
	if code := get(t, h, "/api/v1/manifest-hints?namespace=demo", &got); code != http.StatusOK {
		t.Fatalf("%d", code)
	}
	// 키는 많이 쓰인 순, 값도 많이 쓰인 순
	if !slices.Equal(got.NodeLabels["zone"], []string{"a", "b"}) || len(got.NodeLabels["disk"]) != 2 {
		t.Errorf("노드 라벨 %v", got.NodeLabels)
	}
	if len(got.Taints) != 1 || got.Taints[0] != (taintHint{"gpu", "yes", "NoSchedule"}) {
		t.Errorf("taint %v", got.Taints)
	}
	// 그 네임스페이스의 Pod 라벨만. Deployment 의 라벨은 넣지 않는다
	if !slices.Equal(got.PodLabels["app"], []string{"web"}) || got.PodLabels["tier"] == nil || got.PodLabels["ignored"] != nil {
		t.Errorf("Pod 라벨 %v", got.PodLabels)
	}
	if !slices.Equal(got.Images, []string{"busybox:1.36", "ghcr.io/me/web:1.2", "ghcr.io/me/web:1.3", "postgres:17"}) {
		t.Errorf("이미지 %v", got.Images)
	}
	if len(got.NamespaceLabels["kubernetes.io/metadata.name"]) != 2 || !slices.Equal(got.NamespaceLabels["team"], []string{"shop"}) {
		t.Errorf("네임스페이스 라벨 %v", got.NamespaceLabels)
	}
	// 여러 네임스페이스와 모든 네임스페이스 (namespaceSelector 가 고른 곳)
	for _, q := range []string{"demo,other", "*"} {
		var many manifestHints
		get(t, h, "/api/v1/manifest-hints?namespace="+q, &many)
		if !slices.Equal(many.PodLabels["app"], []string{"web", "db"}) {
			t.Errorf("%s: Pod 라벨 %v", q, many.PodLabels)
		}
	}
	// 네임스페이스가 없으면 Pod 라벨은 비운다
	var all manifestHints
	get(t, h, "/api/v1/manifest-hints", &all)
	if len(all.PodLabels) != 0 || len(all.NodeLabels) != 2 {
		t.Errorf("네임스페이스 없이 %v", all)
	}
}
