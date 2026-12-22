package informer

import (
	"fmt"
	"slices"
	"sort"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/dynamic/dynamicinformer"

	"github.com/world-to-code/kube-scope/internal/lens"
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

	// Usable 은 추가 종류를 이 클러스터에서 볼 수 있는지 확인한다 (API 가 있고 list·watch 권한이 있는가).
	// 볼 수 없는 종류는 건너뛴다: 없는 CRD 의 informer 는 끝내 동기화되지 않아 에이전트가 준비되지 못한다.
	// nil 이면 확인하지 않는다.
	Usable func(schema.GroupVersionResource) (bool, string)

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
	skipped        map[string]string // 건너뛴 추가 종류 → 이유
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
	for _, name := range expandExtras(f.config.ExtraResources) {
		gvr, ok := OptionalGVRs[name]
		if l, isLens := lensByKey(name); isLens {
			// 렌즈는 판을 여럿 적는다. 서버가 주는 첫 판을 쓴다.
			gvr, ok = f.lensGVR(l, name)
			if !ok {
				continue
			}
			allGVRs = append(allGVRs, gvr)
			continue
		}
		if !ok {
			return fmt.Errorf("informer factory: unknown extra resource %q", name)
		}
		if f.config.Usable != nil {
			if usable, why := f.config.Usable(gvr); !usable {
				f.mu.Lock()
				if f.skipped == nil {
					f.skipped = map[string]string{}
				}
				f.skipped[name] = why
				f.mu.Unlock()
				continue
			}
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

// expandExtras 는 "all" 을 OptionalGVRs 전체로 바꾼다. 같은 이름은 한 번만 남긴다.
func expandExtras(names []string) []string {
	seen := map[string]bool{}
	var out []string
	add := func(n string) {
		if !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	for _, n := range names {
		if n != "all" {
			add(n)
			continue
		}
		all := make([]string, 0, len(OptionalGVRs))
		for k := range OptionalGVRs {
			all = append(all, k)
		}
		for _, l := range lens.All() {
			all = append(all, l.Key())
		}
		sort.Strings(all)
		for _, k := range all {
			add(k)
		}
	}
	return out
}

// Skipped 는 볼 수 없어 건너뛴 추가 종류와 그 이유다.
func (f *Factory) Skipped() map[string]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[string]string, len(f.skipped))
	for k, v := range f.skipped {
		out[k] = v
	}
	return out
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

// Objects 는 gvr 의 캐시에 있는 것 중 수집 대상만 돌려준다. 제외한 네임스페이스의 것은 뺀다.
// 이벤트 핸들러를 거치지 않고 캐시를 직접 읽는 곳(재연결 스냅샷, 살아 있는 목록)은 반드시 이것을 쓴다.
// 등록된 종류(RegisteredGVRs)에만 불러야 한다: 다른 종류에 부르면 그 informer 가 새로 만들어진다.
func (f *Factory) Objects(gvr schema.GroupVersionResource) ([]*unstructured.Unstructured, error) {
	objs, err := f.dynFactory.ForResource(gvr).Lister().List(labels.Everything())
	if err != nil {
		return nil, err
	}
	out := make([]*unstructured.Unstructured, 0, len(objs))
	for _, o := range objs {
		u, ok := o.(*unstructured.Unstructured)
		if !ok || (!IsClusterScoped(gvr) && slices.Contains(f.config.ExcludeNamespaces, u.GetNamespace())) {
			continue
		}
		out = append(out, u)
	}
	return out, nil
}

// LiveUIDs returns the UIDs of every collected object in the informer caches
// (excluded namespaces are left out, as in Objects), and the
// kinds those caches cover. Only kinds whose informer has finished its initial
// list are included, so the result is a complete inventory for the returned
// kinds. Event GVRs are skipped.
func (f *Factory) LiveUIDs() (kinds, uids []string) {
	for _, gvr := range f.RegisteredGVRs() {
		kind := KindOf(gvr)
		if gvr.Resource == "events" || kind == "" {
			continue
		}
		if !f.dynFactory.ForResource(gvr).Informer().HasSynced() {
			continue
		}
		objs, err := f.Objects(gvr)
		if err != nil {
			continue
		}
		kinds = append(kinds, kind)
		for _, o := range objs {
			uids = append(uids, string(o.GetUID()))
		}
	}
	return kinds, uids
}

func lensByKey(name string) (lens.Lens, bool) {
	for _, l := range lens.All() {
		if l.Key() == name {
			return l, true
		}
	}
	return lens.Lens{}, false
}

// lensGVR 는 렌즈의 판 가운데 볼 수 있는 첫 판이다. 하나도 없으면 건너뛴 까닭을 남긴다.
func (f *Factory) lensGVR(l lens.Lens, name string) (schema.GroupVersionResource, bool) {
	why := ""
	for _, v := range l.Versions {
		gvr := schema.GroupVersionResource{Group: l.Group, Version: v, Resource: l.Resource}
		if f.config.Usable == nil {
			return gvr, true
		}
		ok, reason := f.config.Usable(gvr)
		if ok {
			return gvr, true
		}
		if why == "" {
			why = reason
		}
	}
	f.mu.Lock()
	if f.skipped == nil {
		f.skipped = map[string]string{}
	}
	f.skipped[name] = why
	f.mu.Unlock()
	return schema.GroupVersionResource{}, false
}
