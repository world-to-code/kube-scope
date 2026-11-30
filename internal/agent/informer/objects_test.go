package informer

import (
	"slices"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic/fake"
)

// 재연결 스냅샷과 살아 있는 목록은 이벤트 핸들러를 거치지 않으므로, 제외한 네임스페이스를 여기서도 빼야 한다.
func TestCacheReadsHonorExcludedNamespaces(t *testing.T) {
	kinds := map[schema.GroupVersionResource]string{}
	for _, gvr := range AllWatchedGVRs() {
		kinds[gvr] = KindOf(gvr) + "List"
		if gvr.Resource == "events" {
			kinds[gvr] = "EventList"
		}
	}
	kept := newUnstructured("v1", "ConfigMap", "demo", "kept")
	hidden := newUnstructured("v1", "ConfigMap", "kube-public", "hidden")
	node := newUnstructured("v1", "Node", "", "node")
	kept.SetUID(types.UID("kept"))
	hidden.SetUID(types.UID("hidden"))
	node.SetUID(types.UID("node"))

	f := NewFactory(fake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), kinds, kept, hidden, node),
		FactoryConfig{ResyncPeriod: time.Minute, ExcludeNamespaces: []string{"kube-public", ""}})
	if err := f.RegisterHandlers(&noopHandler{}); err != nil {
		t.Fatal(err)
	}
	stop := make(chan struct{})
	defer close(stop)
	f.Start(stop)
	f.WaitForCacheSync(stop)

	objs, err := f.Objects(schema.GroupVersionResource{Version: "v1", Resource: "configmaps"})
	if err != nil || len(objs) != 1 || objs[0].GetName() != "kept" {
		t.Errorf("Objects: %d개 %v", len(objs), err)
	}
	covered, uids := f.LiveUIDs()
	slices.Sort(uids)
	if !slices.Equal(uids, []string{"kept", "node"}) {
		t.Errorf("LiveUIDs: %v", uids)
	}
	if !slices.Contains(covered, "ConfigMap") {
		t.Errorf("ConfigMap 이 목록에서 빠지면 남은 기록을 정리하지 못한다: %v", covered)
	}
}
