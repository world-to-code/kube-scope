package informer

import (
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/tools/cache"
)

// ResourceHandler is the downstream consumer of informer events after
// namespace-exclusion filtering has been applied.
//
// Implementations must be safe for concurrent use (multiple informer goroutines
// may call these methods simultaneously).
type ResourceHandler interface {
	// OnAdd is called when a resource is added or observed for the first time.
	// isInInitialList is true when the call originates from the initial List
	// (i.e. it is part of the startup snapshot).
	OnAdd(gvr schema.GroupVersionResource, obj *unstructured.Unstructured, isInInitialList bool)

	// OnUpdate is called when a resource's state changes.
	// Both oldObj and newObj are non-nil.
	OnUpdate(gvr schema.GroupVersionResource, oldObj, newObj *unstructured.Unstructured)

	// OnDelete is called when a resource is deleted.
	OnDelete(gvr schema.GroupVersionResource, obj *unstructured.Unstructured)
}

// filteredHandler wraps a ResourceHandler with namespace-exclusion logic and
// implements cache.ResourceEventHandler so it can be passed to
// SharedIndexInformer.AddEventHandler.
//
// Cluster-scoped resources (Node, PV) always bypass namespace filtering.
type filteredHandler struct {
	gvr             schema.GroupVersionResource
	excludedNS      map[string]bool
	upstream        ResourceHandler
	isClusterScoped bool
}

// newFilteredHandler returns a cache.ResourceEventHandler that drops events
// from namespaces in excludedNS before forwarding to upstream.
func newFilteredHandler(
	gvr schema.GroupVersionResource,
	excludedNS map[string]bool,
	upstream ResourceHandler,
) cache.ResourceEventHandler {
	return &filteredHandler{
		gvr:             gvr,
		excludedNS:      excludedNS,
		upstream:        upstream,
		isClusterScoped: IsClusterScoped(gvr),
	}
}

// shouldExclude reports whether the event for obj should be suppressed because
// its namespace is in the exclusion list.  Cluster-scoped resources are never
// excluded.
func (h *filteredHandler) shouldExclude(obj interface{}) bool {
	if h.isClusterScoped {
		return false
	}
	u := toUnstructured(obj)
	if u == nil {
		return false
	}
	return h.excludedNS[u.GetNamespace()]
}

// OnAdd implements cache.ResourceEventHandler.
func (h *filteredHandler) OnAdd(obj interface{}, isInInitialList bool) {
	if h.shouldExclude(obj) {
		return
	}
	u := toUnstructured(obj)
	if u == nil {
		return
	}
	h.upstream.OnAdd(h.gvr, u, isInInitialList)
}

// OnUpdate implements cache.ResourceEventHandler.
func (h *filteredHandler) OnUpdate(oldObj, newObj interface{}) {
	// Filter is applied to the new object; if the new object's namespace is
	// excluded we suppress the event entirely.
	if h.shouldExclude(newObj) {
		return
	}
	oldU := toUnstructured(oldObj)
	newU := toUnstructured(newObj)
	if oldU == nil || newU == nil {
		return
	}
	h.upstream.OnUpdate(h.gvr, oldU, newU)
}

// OnDelete implements cache.ResourceEventHandler.
func (h *filteredHandler) OnDelete(obj interface{}) {
	if h.shouldExclude(obj) {
		return
	}
	u := toUnstructured(obj)
	if u == nil {
		return
	}
	h.upstream.OnDelete(h.gvr, u)
}

// toUnstructured extracts an *unstructured.Unstructured from obj.
// It handles both direct *unstructured.Unstructured values and the
// cache.DeletedFinalStateUnknown tombstone wrapper that the informer
// may pass to OnDelete when the object was not observed before deletion.
func toUnstructured(obj interface{}) *unstructured.Unstructured {
	switch v := obj.(type) {
	case *unstructured.Unstructured:
		return v
	case cache.DeletedFinalStateUnknown:
		if u, ok := v.Obj.(*unstructured.Unstructured); ok {
			return u
		}
	}
	return nil
}
