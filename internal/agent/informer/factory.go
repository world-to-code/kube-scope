package informer

import (
	"fmt"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/dynamic/dynamicinformer"
)

// DefaultResyncPeriod is the default SharedInformer resync period (10 minutes).
// Diff-gating ensures that no-change resyncs produce zero observations, so this
// period has no meaningful egress cost.
const DefaultResyncPeriod = 10 * time.Minute

// FactoryConfig configures the informer Factory.
type FactoryConfig struct {
	// ExcludeNamespaces lists namespaces whose events should be suppressed.
	// Cluster-scoped resources (Node, PV) ignore this list.
	// Default (from AGENT.md): kube-system, kube-public, kube-node-lease.
	ExcludeNamespaces []string
	// ExcludeResources lists resource types (plural, e.g. "secrets") for which
	// no informer is created. Event APIs are never excluded.
	ExcludeResources []string

	// ExtraResources lists optional resource types to watch in addition to the
	// built-in ones, by OptionalGVRs key (e.g. "applications.argoproj.io").
	ExtraResources []string

	// ResyncPeriod is the SharedInformer resync period.
	// Zero → DefaultResyncPeriod (10 minutes).
	ResyncPeriod time.Duration
}

// Factory creates and manages cluster-wide SharedInformers for all 16 KubeScope
// resource types plus both Kubernetes Event API GVRs.
//
// Namespace exclusion is enforced at the event-handler level: events from
// excluded namespaces are silently dropped before reaching the ResourceHandler.
// Cluster-scoped resources (Node, PV) bypass exclusion and are always forwarded.
type Factory struct {
	dynFactory     dynamicinformer.DynamicSharedInformerFactory
	config         FactoryConfig
	mu             sync.Mutex
	registeredGVRs []schema.GroupVersionResource
}

// NewFactory creates a Factory backed by the given dynamic client.
//
// RegisterHandlers must be called before Start to attach event handlers.
func NewFactory(client dynamic.Interface, cfg FactoryConfig) *Factory {
	resync := cfg.ResyncPeriod
	if resync == 0 {
		resync = DefaultResyncPeriod
	}
	return &Factory{
		dynFactory: dynamicinformer.NewDynamicSharedInformerFactory(client, resync),
		config:     cfg,
	}
}

// RegisterHandlers creates informers for all 16 resource types and both Event
// API GVRs, attaching a namespace-filtering wrapper around handler.
//
// Must be called before Start.  Calling RegisterHandlers after Start is not
// supported (AddEventHandler returns an error when the informer is already
// running).
func (f *Factory) RegisterHandlers(handler ResourceHandler) error {
	excludedNS := make(map[string]bool, len(f.config.ExcludeNamespaces))
	for _, ns := range f.config.ExcludeNamespaces {
		excludedNS[ns] = true
	}

	excludedRes := make(map[string]bool, len(f.config.ExcludeResources))
	for _, r := range f.config.ExcludeResources {
		excludedRes[r] = true
	}

	allGVRs := AllWatchedGVRs()
	for _, name := range f.config.ExtraResources {
		gvr, ok := OptionalGVRs[name]
		if !ok {
			return fmt.Errorf("informer factory: unknown extra resource %q", name)
		}
		allGVRs = append(allGVRs, gvr)
	}
	f.mu.Lock()
	defer f.mu.Unlock()

	for _, gvr := range allGVRs {
		gvr := gvr // capture loop variable for closure safety
		if excludedRes[gvr.Resource] && gvr.Resource != "events" {
			continue // 만들지 않은 informer 는 list/watch 도 하지 않는다
		}
		inf := f.dynFactory.ForResource(gvr)
		filtered := newFilteredHandler(gvr, excludedNS, handler)
		if _, err := inf.Informer().AddEventHandler(filtered); err != nil {
			return fmt.Errorf("informer factory: add handler for %v: %w", gvr, err)
		}
		f.registeredGVRs = append(f.registeredGVRs, gvr)
	}
	return nil
}

// RegisteredGVRs returns a copy of the GVRs for which informers have been
// registered via RegisterHandlers.
func (f *Factory) RegisteredGVRs() []schema.GroupVersionResource {
	f.mu.Lock()
	defer f.mu.Unlock()
	result := make([]schema.GroupVersionResource, len(f.registeredGVRs))
	copy(result, f.registeredGVRs)
	return result
}

// Start begins watching all registered informers.  It is non-blocking;
// informers run until stopCh is closed.  Must be called after RegisterHandlers.
func (f *Factory) Start(stopCh <-chan struct{}) {
	f.dynFactory.Start(stopCh)
}

// WaitForCacheSync blocks until all registered informer caches have been
// populated (HasSynced returns true) or stopCh is closed.
//
// Returns a map from GVR to sync status.  A false value indicates the informer
// for that GVR did not finish syncing before stopCh was closed.
func (f *Factory) WaitForCacheSync(stopCh <-chan struct{}) map[schema.GroupVersionResource]bool {
	return f.dynFactory.WaitForCacheSync(stopCh)
}

// HasSynced reports whether all registered informer caches have been populated.
//
// It performs a non-blocking check by calling HasSynced on each individual
// SharedIndexInformer. Returns false when:
//   - No informers have been registered yet (RegisterHandlers not called).
//   - Any registered informer has not yet completed its initial List.
//
// Safe for concurrent use; intended for the /readyz health probe.
func (f *Factory) HasSynced() bool {
	f.mu.Lock()
	gvrs := make([]schema.GroupVersionResource, len(f.registeredGVRs))
	copy(gvrs, f.registeredGVRs)
	f.mu.Unlock()

	if len(gvrs) == 0 {
		return false
	}
	for _, gvr := range gvrs {
		if !f.dynFactory.ForResource(gvr).Informer().HasSynced() {
			return false
		}
	}
	return true
}

// Shutdown stops the factory gracefully, waiting for all informer goroutines to exit.
func (f *Factory) Shutdown() {
	f.dynFactory.Shutdown()
}

// DynFactory exposes the underlying DynamicSharedInformerFactory.
// This is provided for advanced use-cases (e.g. accessing listers).
func (f *Factory) DynFactory() dynamicinformer.DynamicSharedInformerFactory {
	return f.dynFactory
}

// LiveUIDs returns the UIDs of every object in the informer caches, and the
// kinds those caches cover. Only kinds whose informer has finished its initial
// list are included, so the result is a complete inventory for the returned
// kinds. Event GVRs are skipped.
func (f *Factory) LiveUIDs() (kinds, uids []string) {
	for _, gvr := range f.RegisteredGVRs() {
		kind := KindOf(gvr)
		if gvr.Resource == "events" || kind == "" {
			continue
		}
		inf := f.dynFactory.ForResource(gvr)
		if !inf.Informer().HasSynced() {
			continue
		}
		objs, err := inf.Lister().List(labels.Everything())
		if err != nil {
			continue
		}
		kinds = append(kinds, kind)
		for _, o := range objs {
			if m, err := meta.Accessor(o); err == nil {
				uids = append(uids, string(m.GetUID()))
			}
		}
	}
	return kinds, uids
}
