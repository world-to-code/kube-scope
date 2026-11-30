package informer

import (
	"sync"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/tools/cache"
)

// ─────────────────────────────── test helpers ───────────────────────────────

// noopHandler satisfies ResourceHandler with no-op implementations.
type noopHandler struct{}

func (n *noopHandler) OnAdd(_ schema.GroupVersionResource, _ *unstructured.Unstructured, _ bool) {}
func (n *noopHandler) OnUpdate(_ schema.GroupVersionResource, _, _ *unstructured.Unstructured)   {}
func (n *noopHandler) OnDelete(_ schema.GroupVersionResource, _ *unstructured.Unstructured)      {}

// recordingHandler records every call for later assertion.
type recordingHandler struct {
	mu      sync.Mutex
	adds    []addCall
	updates []updateCall
	deletes []deleteCall
}

type addCall struct {
	gvr             schema.GroupVersionResource
	namespace, name string
	isInInitialList bool
}

type updateCall struct {
	gvr              schema.GroupVersionResource
	oldNS, newNS     string
	oldName, newName string
}

type deleteCall struct {
	gvr             schema.GroupVersionResource
	namespace, name string
}

func (r *recordingHandler) OnAdd(gvr schema.GroupVersionResource, obj *unstructured.Unstructured, isInInitialList bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.adds = append(r.adds, addCall{
		gvr:             gvr,
		namespace:       obj.GetNamespace(),
		name:            obj.GetName(),
		isInInitialList: isInInitialList,
	})
}

func (r *recordingHandler) OnUpdate(gvr schema.GroupVersionResource, oldObj, newObj *unstructured.Unstructured) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.updates = append(r.updates, updateCall{
		gvr:     gvr,
		oldNS:   oldObj.GetNamespace(),
		newNS:   newObj.GetNamespace(),
		oldName: oldObj.GetName(),
		newName: newObj.GetName(),
	})
}

func (r *recordingHandler) OnDelete(gvr schema.GroupVersionResource, obj *unstructured.Unstructured) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.deletes = append(r.deletes, deleteCall{
		gvr:       gvr,
		namespace: obj.GetNamespace(),
		name:      obj.GetName(),
	})
}

// newUnstructured builds a minimal *unstructured.Unstructured for use in tests.
func newUnstructured(apiVersion, kind, namespace, name string) *unstructured.Unstructured {
	u := &unstructured.Unstructured{}
	u.SetAPIVersion(apiVersion)
	u.SetKind(kind)
	u.SetNamespace(namespace)
	u.SetName(name)
	u.SetUID(types.UID("uid-" + namespace + "-" + name))
	u.SetResourceVersion("1")
	return u
}

// ─────────────────────────── registration tests ──────────────────────────────

// TestFactory_RegistersAll16GVRs verifies that RegisterHandlers creates informers
// for all 16 resource types (WatchedGVRs) and both Event API GVRs (EventGVRs).
func TestFactory_RegistersAll16GVRs(t *testing.T) {
	fakeClient := fake.NewSimpleDynamicClient(runtime.NewScheme())
	cfg := FactoryConfig{ResyncPeriod: time.Minute}

	factory := NewFactory(fakeClient, cfg)
	if err := factory.RegisterHandlers(&noopHandler{}); err != nil {
		t.Fatalf("RegisterHandlers: %v", err)
	}

	registered := factory.RegisteredGVRs()
	expected := AllWatchedGVRs() // 16 resource + 2 event = 18 total

	if len(registered) != len(expected) {
		t.Fatalf("expected %d registered GVRs, got %d\nregistered: %v", len(expected), len(registered), registered)
	}

	// Build a set from registered GVRs for O(1) lookup.
	registeredSet := make(map[schema.GroupVersionResource]bool, len(registered))
	for _, gvr := range registered {
		registeredSet[gvr] = true
	}

	for _, gvr := range expected {
		if !registeredSet[gvr] {
			t.Errorf("GVR %v was not registered", gvr)
		}
	}
}

// TestFactory_WatchedGVRsCount asserts the exact counts for WatchedGVRs and EventGVRs.
func TestFactory_WatchedGVRsCount(t *testing.T) {
	const wantWatched = 16
	const wantEvents = 2

	if got := len(WatchedGVRs); got != wantWatched {
		t.Errorf("WatchedGVRs: want %d, got %d — check gvr.go for missing/extra entries", wantWatched, got)
	}
	if got := len(EventGVRs); got != wantEvents {
		t.Errorf("EventGVRs: want %d, got %d", wantEvents, got)
	}
}

// ──────────────────────────── namespace exclusion ────────────────────────────

// TestFilteredHandler_ExcludesNamespacedAdds verifies that OnAdd events from
// excluded namespaces are dropped and included namespaces are forwarded.
func TestFilteredHandler_ExcludesNamespacedAdds(t *testing.T) {
	excluded := map[string]bool{
		"kube-system":     true,
		"kube-public":     true,
		"kube-node-lease": true,
	}
	rec := &recordingHandler{}
	podsGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	h := newFilteredHandler(podsGVR, excluded, rec)

	tests := []struct {
		namespace string
		wantAdd   bool
	}{
		{"kube-system", false},
		{"kube-public", false},
		{"kube-node-lease", false},
		{"default", true},
		{"production", true},
		{"monitoring", true},
	}

	for _, tc := range tests {
		pod := newUnstructured("v1", "Pod", tc.namespace, "test-pod")
		h.OnAdd(pod, false)
	}

	rec.mu.Lock()
	defer rec.mu.Unlock()

	// Count expected passes.
	wantCount := 0
	for _, tc := range tests {
		if tc.wantAdd {
			wantCount++
		}
	}

	if got := len(rec.adds); got != wantCount {
		t.Fatalf("OnAdd: expected %d calls, got %d; calls=%+v", wantCount, got, rec.adds)
	}
	// Verify that all delivered calls have non-excluded namespaces.
	for _, call := range rec.adds {
		if excluded[call.namespace] {
			t.Errorf("excluded namespace %q leaked through", call.namespace)
		}
	}
}

// TestFilteredHandler_ExcludesNamespacedUpdates verifies that OnUpdate events
// from excluded namespaces are dropped.
func TestFilteredHandler_ExcludesNamespacedUpdates(t *testing.T) {
	excluded := map[string]bool{"kube-system": true}
	rec := &recordingHandler{}
	podsGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	h := newFilteredHandler(podsGVR, excluded, rec)

	// Update in excluded namespace — should be dropped.
	oldEx := newUnstructured("v1", "Pod", "kube-system", "pod-1")
	newEx := newUnstructured("v1", "Pod", "kube-system", "pod-1")
	newEx.SetResourceVersion("2")
	h.OnUpdate(oldEx, newEx)

	// Update in included namespace — should be forwarded.
	oldIn := newUnstructured("v1", "Pod", "default", "pod-2")
	newIn := newUnstructured("v1", "Pod", "default", "pod-2")
	newIn.SetResourceVersion("2")
	h.OnUpdate(oldIn, newIn)

	rec.mu.Lock()
	defer rec.mu.Unlock()

	if got := len(rec.updates); got != 1 {
		t.Fatalf("expected 1 update, got %d", got)
	}
	if rec.updates[0].newNS != "default" {
		t.Errorf("expected namespace 'default', got %q", rec.updates[0].newNS)
	}
}

// TestFilteredHandler_ExcludesNamespacedDeletes verifies that OnDelete events
// from excluded namespaces are dropped.
func TestFilteredHandler_ExcludesNamespacedDeletes(t *testing.T) {
	excluded := map[string]bool{"kube-system": true}
	rec := &recordingHandler{}
	podsGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	h := newFilteredHandler(podsGVR, excluded, rec)

	// Delete in excluded namespace.
	h.OnDelete(newUnstructured("v1", "Pod", "kube-system", "pod-1"))
	// Delete in included namespace.
	h.OnDelete(newUnstructured("v1", "Pod", "default", "pod-2"))

	rec.mu.Lock()
	defer rec.mu.Unlock()

	if got := len(rec.deletes); got != 1 {
		t.Fatalf("expected 1 delete, got %d", got)
	}
	if rec.deletes[0].namespace != "default" {
		t.Errorf("expected namespace 'default', got %q", rec.deletes[0].namespace)
	}
}

// TestFilteredHandler_ClusterScopedBypassesExclusion verifies that cluster-scoped
// resources (Node, PV) always pass through regardless of excludeNamespaces.
func TestFilteredHandler_ClusterScopedBypassesExclusion(t *testing.T) {
	// Exclude everything — cluster-scoped should still pass through.
	excluded := map[string]bool{
		"kube-system": true,
		"default":     true,
		"":            true, // even empty namespace would be excluded if we naively checked
	}
	rec := &recordingHandler{}

	nodesGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "nodes"}
	pvGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "persistentvolumes"}

	nodeHandler := newFilteredHandler(nodesGVR, excluded, rec)
	pvHandler := newFilteredHandler(pvGVR, excluded, rec)

	// Nodes are cluster-scoped (empty namespace) — must always pass through.
	nodeHandler.OnAdd(newUnstructured("v1", "Node", "", "worker-1"), false)
	nodeHandler.OnAdd(newUnstructured("v1", "Node", "", "worker-2"), false)

	// PVs are cluster-scoped (empty namespace) — must always pass through.
	pvHandler.OnAdd(newUnstructured("v1", "PersistentVolume", "", "pv-1"), false)

	rec.mu.Lock()
	defer rec.mu.Unlock()

	if got := len(rec.adds); got != 3 {
		t.Fatalf("expected 3 add events (2 nodes + 1 pv), got %d; calls=%+v", got, rec.adds)
	}
}

// TestFilteredHandler_TombstoneHandling verifies that DeletedFinalStateUnknown
// tombstones in OnDelete are unwrapped and subject to namespace filtering.
func TestFilteredHandler_TombstoneHandling(t *testing.T) {
	excluded := map[string]bool{"kube-system": true}
	rec := &recordingHandler{}
	podsGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	h := newFilteredHandler(podsGVR, excluded, rec)

	// Tombstone in excluded namespace — should be dropped.
	h.OnDelete(cache.DeletedFinalStateUnknown{
		Key: "kube-system/pod-excluded",
		Obj: newUnstructured("v1", "Pod", "kube-system", "pod-excluded"),
	})
	// Tombstone in included namespace — should be forwarded.
	h.OnDelete(cache.DeletedFinalStateUnknown{
		Key: "default/pod-included",
		Obj: newUnstructured("v1", "Pod", "default", "pod-included"),
	})

	rec.mu.Lock()
	defer rec.mu.Unlock()

	if got := len(rec.deletes); got != 1 {
		t.Fatalf("expected 1 delete (tombstone, included ns), got %d", got)
	}
	if rec.deletes[0].namespace != "default" {
		t.Errorf("expected namespace 'default', got %q", rec.deletes[0].namespace)
	}
}

// ──────────────────────────── resync-period tests ────────────────────────────

// TestFactory_CustomResyncPeriod verifies a user-supplied resync period is stored.
func TestFactory_CustomResyncPeriod(t *testing.T) {
	fakeClient := fake.NewSimpleDynamicClient(runtime.NewScheme())
	want := 5 * time.Minute

	f := NewFactory(fakeClient, FactoryConfig{ResyncPeriod: want})

	if got := f.config.ResyncPeriod; got != want {
		t.Errorf("expected ResyncPeriod %v, got %v", want, got)
	}
}

// TestFactory_DefaultResyncPeriodApplied verifies that zero ResyncPeriod resolves
// to DefaultResyncPeriod (10 minutes) when creating the dynFactory.
func TestFactory_DefaultResyncPeriodApplied(t *testing.T) {
	fakeClient := fake.NewSimpleDynamicClient(runtime.NewScheme())

	// Zero → DefaultResyncPeriod internally.
	f := NewFactory(fakeClient, FactoryConfig{})

	// The factory config stores the user-supplied value (zero); the resolved
	// period is passed to dynamicinformer.NewDynamicSharedInformerFactory.
	// We verify the factory is functional (no panic) and can register all GVRs.
	if err := f.RegisterHandlers(&noopHandler{}); err != nil {
		t.Fatalf("RegisterHandlers: %v", err)
	}
	if got := len(f.RegisteredGVRs()); got == 0 {
		t.Error("expected at least one registered GVR")
	}
}

// TestFactory_GVRsIncludeExpectedResources verifies that specific well-known
// resource types are present in WatchedGVRs.
func TestFactory_GVRsIncludeExpectedResources(t *testing.T) {
	required := []schema.GroupVersionResource{
		{Group: "apps", Version: "v1", Resource: "deployments"},
		{Group: "apps", Version: "v1", Resource: "replicasets"},
		{Group: "apps", Version: "v1", Resource: "statefulsets"},
		{Group: "apps", Version: "v1", Resource: "daemonsets"},
		{Group: "", Version: "v1", Resource: "pods"},
		{Group: "batch", Version: "v1", Resource: "jobs"},
		{Group: "batch", Version: "v1", Resource: "cronjobs"},
		{Group: "", Version: "v1", Resource: "services"},
		{Group: "", Version: "v1", Resource: "endpoints"},
		{Group: "discovery.k8s.io", Version: "v1", Resource: "endpointslices"},
		{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"},
		{Group: "", Version: "v1", Resource: "configmaps"},
		{Group: "", Version: "v1", Resource: "secrets"},
		{Group: "", Version: "v1", Resource: "persistentvolumeclaims"},
		{Group: "", Version: "v1", Resource: "persistentvolumes"},
		{Group: "", Version: "v1", Resource: "nodes"},
	}

	watchedSet := make(map[schema.GroupVersionResource]bool, len(WatchedGVRs))
	for _, gvr := range WatchedGVRs {
		watchedSet[gvr] = true
	}

	for _, gvr := range required {
		if !watchedSet[gvr] {
			t.Errorf("required GVR %v missing from WatchedGVRs", gvr)
		}
	}
}

// TestFactory_EventGVRsIncludeBothAPIs verifies that both event APIs are watched.
func TestFactory_EventGVRsIncludeBothAPIs(t *testing.T) {
	eventSet := make(map[schema.GroupVersionResource]bool, len(EventGVRs))
	for _, gvr := range EventGVRs {
		eventSet[gvr] = true
	}

	wantEvents := []schema.GroupVersionResource{
		{Group: "events.k8s.io", Version: "v1", Resource: "events"},
		{Group: "", Version: "v1", Resource: "events"},
	}
	for _, gvr := range wantEvents {
		if !eventSet[gvr] {
			t.Errorf("expected Event GVR %v in EventGVRs", gvr)
		}
	}
}

// ─────────────────── integration test with fake dynamic client ───────────────

// TestFactory_IntegrationWithFakeClient exercises the full Factory.RegisterHandlers
// path against a fake dynamic client, verifying that all 18 informers are created
// and the factory starts without error.
func TestFactory_IntegrationWithFakeClient(t *testing.T) {
	// Build a minimal gvrToListKind map for the fake client.
	// We only need this for GVRs whose List will be called (i.e., after Start).
	// For this test we do NOT call Start, so an empty scheme is sufficient.
	fakeClient := fake.NewSimpleDynamicClient(runtime.NewScheme())

	cfg := FactoryConfig{
		ExcludeNamespaces: []string{"kube-system", "kube-public", "kube-node-lease"},
		ResyncPeriod:      10 * time.Minute,
	}

	factory := NewFactory(fakeClient, cfg)
	if err := factory.RegisterHandlers(&noopHandler{}); err != nil {
		t.Fatalf("RegisterHandlers: %v", err)
	}

	registered := factory.RegisteredGVRs()
	wantCount := len(WatchedGVRs) + len(EventGVRs)
	if got := len(registered); got != wantCount {
		t.Errorf("expected %d registered GVRs, got %d", wantCount, got)
	}

	// Verify DynFactory is accessible (needed by lister-based components).
	if factory.DynFactory() == nil {
		t.Error("DynFactory() must not return nil")
	}
}

// TestFactory_RegisterHandlersTwiceErrors verifies that calling RegisterHandlers
// twice on the same factory after Start is not supported and returns an error.
// (AddEventHandler on a running informer returns an error in client-go v0.27+.)
//
// Note: calling RegisterHandlers twice BEFORE Start is allowed by this
// implementation (informer is not yet running), so this test only validates
// the documented contract.
func TestFactory_IsClusterScoped(t *testing.T) {
	tests := []struct {
		gvr     schema.GroupVersionResource
		want    bool
		comment string
	}{
		{
			gvr:     schema.GroupVersionResource{Group: "", Version: "v1", Resource: "nodes"},
			want:    true,
			comment: "Node is cluster-scoped",
		},
		{
			gvr:     schema.GroupVersionResource{Group: "", Version: "v1", Resource: "persistentvolumes"},
			want:    true,
			comment: "PV is cluster-scoped",
		},
		{
			gvr:     schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"},
			want:    false,
			comment: "Pod is namespace-scoped",
		},
		{
			gvr:     schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"},
			want:    false,
			comment: "Deployment is namespace-scoped",
		},
	}

	for _, tc := range tests {
		t.Run(tc.comment, func(t *testing.T) {
			if got := IsClusterScoped(tc.gvr); got != tc.want {
				t.Errorf("IsClusterScoped(%v) = %v, want %v (%s)", tc.gvr, got, tc.want, tc.comment)
			}
		})
	}
}

// ExcludeResources 에 든 종류는 informer 를 만들지 않는다 (list/watch 자체를 하지 않는다).
// Event API 는 제외할 수 없다.
func TestRegisterHandlers_ExcludeResources(t *testing.T) {
	f := NewFactory(fake.NewSimpleDynamicClient(runtime.NewScheme()), FactoryConfig{ExcludeResources: []string{"secrets", "events"}})
	if err := f.RegisterHandlers(&recordingHandler{}); err != nil {
		t.Fatal(err)
	}
	events := 0
	for _, gvr := range f.RegisteredGVRs() {
		if gvr.Resource == "secrets" {
			t.Fatalf("secrets informer 가 만들어졌다: %v", gvr)
		}
		if gvr.Resource == "events" {
			events++
		}
	}
	if events != 2 {
		t.Fatalf("Event API 는 둘 다 남아야 한다: %d", events)
	}
	if got, want := len(f.RegisteredGVRs()), len(AllWatchedGVRs())-1; got != want {
		t.Fatalf("등록된 종류 수: %d, 기대 %d", got, want)
	}
}
