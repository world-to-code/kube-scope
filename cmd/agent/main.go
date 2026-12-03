// Command agent is the KubeScope in-cluster Kubernetes agent.
//
// The agent watches 16 resource types and both Kubernetes Event APIs via
// cluster-wide SharedInformers, normalizes events into a two-stream model
// (ResourceObservation + RuntimeEvent), and ships batches to the KubeScope
// backend via gRPC streaming with at-least-once delivery.
//
// # Pipeline
//
//	SharedInformerFactory (18 GVRs, 10-min resync, namespace exclusion)
//	   └─► muxHandler (routes to Normalizer or EventNormalizer based on GVR)
//	         ├─► Normalizer        → ResourceObservation → combinedSink
//	         └─► EventNormalizer   → RuntimeEvent        → combinedSink
//	                                                             │
//	                                                      flusher.Flusher
//	                                                      (ring buffer, batching)
//	                                                             │
//	                                                    transport.Client
//	                                                    (gRPC streaming)
//
// # Graceful shutdown
//
// On SIGTERM (or SIGINT) the agent:
//  1. Cancels the main context — stops informers, the flusher ticker.
//  2. Calls finalFlush with a 25-second deadline to drain any records buffered
//     since the last regular flush; the transport context (transportCtx) remains
//     active so the flusher can still push through the gRPC stream.
//  3. Logs the outcome ("all records delivered" or "N records lost") and exits
//     with code 0 on success, or code 1 when the deadline was exceeded.
//
// No panic is issued on deadline expiry — lost records at shutdown are an
// acceptable trade-off when the backend is unavailable. Cross-restart
// durability is deferred to v2.
//
// # Environment variables (injected by the Helm Deployment template)
//
// All variables below are resolved by the Helm chart from values.yaml, with
// clusterSize-profile defaults applied before injection. See config.FromEnv()
// for parsing rules and fallback behaviour.
//
//   - KUBESCOPE_CLUSTER_ID             — cluster identifier (default: "default")
//   - KUBESCOPE_LOG_LEVEL              — debug|info|warn|error (default: "info")
//   - KUBESCOPE_BACKEND_ADDRESS        — gRPC host:port (default: "")
//   - KUBESCOPE_BACKEND_API_KEY        — static API key (from Secret)
//   - KUBESCOPE_BACKEND_TLS_ENABLED    — "true"|"false" (default: "true")
//   - KUBESCOPE_RESYNC_PERIOD_MINUTES  — informer resync period (default: 10)
//   - KUBESCOPE_EXCLUDE_NAMESPACES     — comma-separated list
//   - KUBESCOPE_BUFFER_MAX_RECORDS     — ring buffer capacity (small=10000)
//   - KUBESCOPE_FLUSH_INTERVAL_SECONDS — flush timer (small=5)
//   - KUBESCOPE_FLUSH_MAX_RECORDS      — flush batch record limit (small=500)
//   - KUBESCOPE_FLUSH_MAX_BYTES        — flush batch byte limit (small=2097152)
//   - KUBESCOPE_METRICS_PORT           — HTTP /healthz /readyz /metrics port
package main

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"

	"github.com/world-to-code/kube-scope/internal/agent/buffer"
	"github.com/world-to-code/kube-scope/internal/agent/catalog"
	"github.com/world-to-code/kube-scope/internal/agent/config"
	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/health"
	"github.com/world-to-code/kube-scope/internal/agent/informer"
	"github.com/world-to-code/kube-scope/internal/agent/logger"
	"github.com/world-to-code/kube-scope/internal/agent/metrics"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/agent/shutdown"
	"github.com/world-to-code/kube-scope/internal/agent/transport"
)

// ─────────────────────────────────────────────────────────────────────────────
// combinedSink — bridges flusher.Flusher to the normalizer sink interfaces
// ─────────────────────────────────────────────────────────────────────────────

// combinedSink wraps a *flusher.Flusher and implements both
// normalizer.ObservationSink (for Normalizer) and normalizer.EventSink (for
// EventNormalizer), multiplexing both streams into the single ring-buffer
// backed Flusher.
type combinedSink struct {
	f *flusher.Flusher
}

// Push implements normalizer.ObservationSink.
func (s *combinedSink) Push(obs normalizer.ResourceObservation) {
	s.f.Push(flusher.Record{Observation: &obs})
}

// PushEvent implements normalizer.EventSink.
func (s *combinedSink) PushEvent(evt normalizer.RuntimeEvent) {
	s.f.Push(flusher.Record{Event: &evt})
}

// ─────────────────────────────────────────────────────────────────────────────
// muxHandler — routes informer events to the appropriate normalizer
// ─────────────────────────────────────────────────────────────────────────────

// muxHandler implements informer.ResourceHandler and dispatches each event to
// either the EventNormalizer (for Event API GVRs) or the Normalizer (for all
// 16 resource-type GVRs).
type muxHandler struct {
	norm      informer.ResourceHandler // normalizer.Normalizer
	eventNorm informer.ResourceHandler // normalizer.EventNormalizer
	eventGVRs map[schema.GroupVersionResource]bool
}

func (h *muxHandler) OnAdd(gvr schema.GroupVersionResource, obj *unstructured.Unstructured, isInInitialList bool) {
	if h.eventGVRs[gvr] {
		h.eventNorm.OnAdd(gvr, obj, isInInitialList)
	} else {
		h.norm.OnAdd(gvr, obj, isInInitialList)
	}
}

func (h *muxHandler) OnUpdate(gvr schema.GroupVersionResource, oldObj, newObj *unstructured.Unstructured) {
	if h.eventGVRs[gvr] {
		h.eventNorm.OnUpdate(gvr, oldObj, newObj)
	} else {
		h.norm.OnUpdate(gvr, oldObj, newObj)
	}
}

func (h *muxHandler) OnDelete(gvr schema.GroupVersionResource, obj *unstructured.Unstructured) {
	if h.eventGVRs[gvr] {
		h.eventNorm.OnDelete(gvr, obj)
	} else {
		h.norm.OnDelete(gvr, obj)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// main
// ─────────────────────────────────────────────────────────────────────────────

// inventoryInterval 은 살아 있는 목록을 다시 보내는 간격이다.
const inventoryInterval = 5 * time.Minute

func main() {
	if len(os.Args) > 1 && os.Args[1] == "rbac" {
		if err := rbacCommand(os.Args[2:], os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	// ── 1. Configuration ──────────────────────────────────────────────────────
	// Load all application-level tunables from environment variables injected by
	// the Helm chart Deployment template (via values.yaml → ConfigMap → env:).
	// Falls back to DefaultConfig() (small clusterSize profile) for any unset var.
	cfg := config.FromEnv()
	if cfg.QuarantineLabels != nil {
		normalizer.QuarantineLabels = cfg.QuarantineLabels
	}

	// Initialise the structured JSON logger.
	log := logger.NewDefault(cfg.LogLevel)

	log.Info("KubeScope agent starting",
		"cluster_id", cfg.ClusterID,
		"log_level", cfg.LogLevel,
		"backend_address", cfg.Backend.Address,
		"tls_enabled", cfg.Backend.TLSEnabled,
		"buffer_max_records", cfg.Buffer.MaxRecords,
		"flush_interval_seconds", cfg.Flush.IntervalSeconds,
		"flush_max_records", cfg.Flush.MaxRecords,
		"flush_max_bytes", cfg.Flush.MaxBytes,
		"resync_period_minutes", cfg.Informer.ResyncPeriodMinutes,
		"exclude_namespaces", cfg.ExcludeNamespaces,
		"exclude_resources", cfg.ExcludeResources,
		"metrics_port", cfg.MetricsPort,
	)

	// ── 2. Kubernetes dynamic client ──────────────────────────────────────────
	// Try in-cluster config (ServiceAccount token) first; fall back to kubeconfig
	// for local development.
	restCfg, err := rest.InClusterConfig()
	if err != nil {
		kubeconfig := os.Getenv("KUBECONFIG")
		if kubeconfig == "" {
			homeDir, _ := os.UserHomeDir()
			kubeconfig = filepath.Join(homeDir, ".kube", "config")
		}
		restCfg, err = clientcmd.BuildConfigFromFlags("", kubeconfig)
		if err != nil {
			log.Error("unable to load Kubernetes client configuration",
				"err", err,
				"hint", "ensure the agent runs in-cluster with a ServiceAccount, or set KUBECONFIG",
			)
			os.Exit(1)
		}
		log.Info("using kubeconfig for Kubernetes client (non-cluster mode)", "path", kubeconfig)
	}

	dynClient, err := dynamic.NewForConfig(restCfg)
	if err != nil {
		log.Error("failed to create Kubernetes dynamic client", "err", err)
		os.Exit(1)
	}

	// ── 3. Prometheus metrics ─────────────────────────────────────────────────
	reg := prometheus.NewRegistry()
	m := metrics.New(reg)

	// ── 4. In-memory ring buffer ──────────────────────────────────────────────
	// Fixed capacity; drop-oldest under backpressure (never blocks informers).
	buf := buffer.New[flusher.Record](cfg.Buffer.MaxRecords)

	// ── 5. Reconnect snapshot function ────────────────────────────────────────
	// Called by the transport client on each (re)connection to build the startup
	// snapshot batch.  Uses a closure over factory + norm pointers that are
	// assigned after construction below.
	//
	// The snapshot iterates the 16 watched resource types from the informer
	// lister cache and builds ResourceObservation records with Snapshot=true.
	// Event GVRs are skipped here — they are ephemeral and already re-listed by
	// the informer's initial List on each reconnect.
	var factory *informer.Factory
	var norm *normalizer.Normalizer

	snapshotFn := func() []flusher.Record {
		if factory == nil || norm == nil {
			return nil
		}
		var records []flusher.Record
		// 등록된 종류만 돈다. 제외한 종류에 ForResource 를 부르면 그 informer 가 새로 만들어진다.
		for _, gvr := range factory.RegisteredGVRs() {
			if gvr.Resource == "events" {
				continue
			}
			objs, listErr := factory.Objects(gvr)
			if listErr != nil {
				log.Warn("snapshot: lister error", "gvr", gvr, "err", listErr)
				continue
			}
			for _, u := range objs {
				obs := norm.BuildObservation(gvr, u, normalizer.EventTypeCreated, true)
				records = append(records, flusher.Record{Observation: &obs})
			}
		}
		log.Info("snapshot built for reconnect", "record_count", len(records))
		return records
	}

	// ── 6. gRPC transport client ──────────────────────────────────────────────
	// The transport uses its own context (transportCtx) which outlives mainCtx.
	// This keeps the gRPC stream alive during the 25-second final flush window
	// so that the flusher can push the last batch through the stream before
	// the agent process exits.
	transportCtx, transportCancel := context.WithCancel(context.Background())
	defer transportCancel()

	transportCfg := transport.DefaultConfig()
	transportCfg.Address = cfg.Backend.Address
	transportCfg.APIKey = cfg.Backend.APIKey
	transportCfg.TLSEnabled = cfg.Backend.TLSEnabled

	transportClient := transport.New(transportCfg, snapshotFn, nil, nil, nil)

	// ── 7. Flusher (ring buffer + batch assembly) ─────────────────────────────
	flushCfg := flusher.Config{
		Interval:   time.Duration(cfg.Flush.IntervalSeconds) * time.Second,
		MaxRecords: cfg.Flush.MaxRecords,
		MaxBytes:   cfg.Flush.MaxBytes,
	}
	fl := flusher.New(buf, transportClient, flushCfg, flusher.SystemClock{}).
		WithReporter(m)

	// ── 8. Normalizers ────────────────────────────────────────────────────────
	// combinedSink bridges both normalizer types into the single Flusher.Push method.
	sink := &combinedSink{f: fl}

	// norm normalizes the 16 resource types into ResourceObservation records.
	norm = normalizer.NewNormalizer(cfg.ClusterID, sink).WithReporter(m)

	// eventNorm normalizes both Event APIs into RuntimeEvent records.
	eventNorm := normalizer.NewEventNormalizer(cfg.ClusterID, sink).WithReporter(m)

	// ── 9. Informer factory ────────────────────────────────────────────────────
	// Registers cluster-wide SharedInformers for all 16 resource types and both
	// Kubernetes Event API GVRs.  Namespace exclusion is applied in the filteredHandler.
	// 추가 종류는 이 클러스터에 있고 읽을 수 있는 것만 본다 (없는 CRD 는 건너뛴다).
	usableCheck, err := informer.UsableCheck(restCfg)
	if err != nil {
		log.Error("failed to build resource check", "err", err)
		os.Exit(1)
	}
	factory = informer.NewFactory(dynClient, informer.FactoryConfig{
		ExcludeNamespaces: cfg.ExcludeNamespaces,
		ExcludeResources:  cfg.ExcludeResources,
		ExtraResources:    cfg.ExtraResources,
		Usable:            usableCheck,
		ResyncPeriod:      cfg.Informer.ResyncPeriod(),
	})

	// Build the event GVR set for muxHandler routing.
	eventGVRSet := make(map[schema.GroupVersionResource]bool, len(informer.EventGVRs))
	for _, gvr := range informer.EventGVRs {
		eventGVRSet[gvr] = true
	}

	handler := &muxHandler{
		norm:      norm,
		eventNorm: eventNorm,
		eventGVRs: eventGVRSet,
	}
	if err := factory.RegisterHandlers(handler); err != nil {
		log.Error("failed to register informer handlers", "err", err)
		os.Exit(1)
	}
	for name, why := range factory.Skipped() {
		log.Warn("추가 종류를 건너뜀", "resource", name, "reason", why)
	}

	// ── 10. Health / readiness / metrics HTTP server ──────────────────────────
	healthSrv := health.New(
		health.SyncCheckerFunc(factory.HasSynced),
		health.ConnectedCheckerFunc(transportClient.Connected),
	).WithMetrics(metrics.Handler(reg))

	httpAddr := fmt.Sprintf(":%d", cfg.MetricsPort)
	httpServer := &http.Server{
		Addr:    httpAddr,
		Handler: healthSrv.Handler(),
	}

	// ── 11. Main application context ─────────────────────────────────────────
	// mainCancel is invoked by shutdown.Run on SIGTERM/SIGINT to halt the
	// informer goroutines, the flusher ticker, and the informer WaitForCacheSync.
	mainCtx, mainCancel := context.WithCancel(context.Background())
	defer mainCancel()

	// ── 12. Start goroutines ──────────────────────────────────────────────────

	// gRPC transport (long-lived stream; reconnects with exponential backoff).
	// Uses transportCtx so it outlives mainCtx for the final flush window.
	go transportClient.Run(transportCtx)

	// Flusher (periodic + threshold-triggered flush from ring buffer → transport).
	flusherDone := make(chan struct{})
	go func() {
		defer close(flusherDone)
		fl.Run(mainCtx)
	}()

	// SharedInformer factory (populates the in-memory informer cache from the
	// Kubernetes API server via list/watch).  Informers stop when mainCtx is done.
	factory.Start(mainCtx.Done())

	// WaitForCacheSync goroutine — blocks until all 18 informer caches have been
	// populated (initial List completed for each GVR).  Once synced, the startup
	// snapshot batch (all OnAdd calls with isInInitialList=true) is flushed
	// immediately so the backend receives a point-in-time baseline before the
	// first incremental updates arrive.
	go func() {
		log.Info("waiting for informer caches to sync",
			"gvr_count", len(informer.AllWatchedGVRs()))
		syncResults := factory.WaitForCacheSync(mainCtx.Done())
		allSynced := true
		for _, synced := range syncResults {
			if !synced {
				allSynced = false
				break
			}
		}
		if allSynced {
			log.Info("all informer caches synced; flushing startup snapshot")
			m.SetInformersSynced(true)
			fl.FlushNow() // ship the snapshot batch immediately
			if cfg.NodeMetrics {
				go runNodeUsage(mainCtx, dynClient, transportClient.SendBatch, log)
			}
			if cfg.PodMetrics {
				go runPodUsage(mainCtx, dynClient, cfg.ClusterID, func() ([]*unstructured.Unstructured, error) {
					return factory.Objects(podGVR)
				}, transportClient.SendBatch, log)
			}
			if cfg.Catalog {
				if col, err := catalog.New(restCfg); err != nil {
					log.Error("catalog: client setup failed", "err", err)
				} else {
					col.ClusterID, col.ExcludeNamespaces, col.Send, col.Log = cfg.ClusterID, cfg.ExcludeNamespaces, transportClient.SendBatch, log
					// 잘못된 값을 무시하면 빼려던 것을 읽게 되므로, 종류 목록을 끈다.
					if ex, bad := catalog.NewExcluder(cfg.CatalogExclude); len(bad) > 0 {
						log.Error("catalog: KUBESCOPE_CATALOG_EXCLUDE 에 잘못된 값이 있어 종류 목록을 끈다", "values", bad)
					} else {
						col.Exclude = ex
						go col.Run(mainCtx)
					}
				}
			}
			// 살아 있는 목록을 보낸다: 에이전트가 보지 못한 사이에 지워진 것(재시작 중의 삭제 등)을 백엔드가 삭제로 기록한다.
			// 시작 직후 한 번, 그 뒤로 주기적으로.
			go func() {
				tick := time.NewTicker(inventoryInterval)
				defer tick.Stop()
				for {
					taken := time.Now().UTC() // 목록을 읽기 전의 시각: 그 뒤에 생긴 것은 건드리지 않는다
					kinds, uids := factory.LiveUIDs()
					if len(kinds) > 0 {
						inv := &flusher.Inventory{ClusterID: cfg.ClusterID, TakenAt: taken, Kinds: kinds, UIDs: uids}
						if err := transportClient.SendBatch(mainCtx, flusher.Batch{Inventory: inv}); err != nil {
							log.Warn("inventory: send failed", "err", err)
						}
					}
					select {
					case <-mainCtx.Done():
						return
					case <-tick.C:
					}
				}
			}()
		} else {
			log.Warn("informer cache sync incomplete (context cancelled before full sync)")
			m.SetInformersSynced(false)
		}
	}()

	// HTTP health and metrics server (liveness, readiness, Prometheus /metrics).
	go func() {
		log.Info("health/metrics server starting", "addr", httpAddr)
		if httpErr := httpServer.ListenAndServe(); httpErr != nil && httpErr != http.ErrServerClosed {
			log.Error("health/metrics server error", "err", httpErr)
		}
	}()
	defer httpServer.Close()

	// ── 13. Signal channel ────────────────────────────────────────────────────
	// Buffered (size 1) so a second signal does not block the kernel sender.
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
	defer signal.Stop(sigCh)

	// ── 14. Final flush function ──────────────────────────────────────────────
	// Called by shutdown.Run with a context bounded by shutdown.DefaultDeadline
	// (25 s).  Drains remaining records from the ring buffer and waits for the
	// flusher's Run goroutine to exit (which performs its own final flush using
	// context.Background(), keeping the transport alive).
	//
	// The transport context (transportCtx) is NOT cancelled until after this
	// function returns (via the deferred transportCancel at main exit), giving
	// the transport the full 25-second window to deliver the last batch.
	finalFlush := func(ctx context.Context) int {
		fl.FlushNow() // trigger an immediate drain of the ring buffer

		select {
		case <-flusherDone: // flusher.Run exited after its final flush completed
			return 0 // ring buffer is empty; records pushed to transport queue
		case <-ctx.Done(): // 25-second deadline exceeded
			return buf.Len() // records still in ring buffer (not yet sent)
		}
	}

	// ── 15. Graceful shutdown ─────────────────────────────────────────────────
	// shutdown.Run blocks until a signal arrives on sigCh, then:
	//   1. Calls mainCancel to halt informers and the flusher ticker.
	//   2. Calls finalFlush with a 25-second deadline.
	//   3. Returns FlushSucceeded or DeadlineExceeded.
	result := shutdown.Run(sigCh, mainCancel, finalFlush, shutdown.DefaultDeadline)

	log.Info("KubeScope agent stopped", "shutdown_result", result.String())

	if result == shutdown.DeadlineExceeded {
		// Records were lost. Exit 1 so Kubernetes restarts the pod and the
		// operator can see the failure in exit-code monitoring.
		os.Exit(1)
	}
}
