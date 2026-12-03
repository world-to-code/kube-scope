// Package config defines the runtime configuration for the KubeScope agent.
package config

import (
	"os"
	"strconv"
	"strings"
	"time"
)

// Config holds the full runtime configuration for the KubeScope in-cluster agent.
type Config struct {
	// ClusterID identifies the cluster in the data model. Defaults to "default".
	ClusterID string

	// ExcludeNamespaces lists namespaces to skip when dispatching informer events.
	// Cluster-scoped resources (Node, PV) are never filtered by this list.
	// Defaults to [kube-system, kube-public, kube-node-lease].
	ExcludeNamespaces []string
	// QuarantineLabels 가 nil 이 아니면 normalizer 의 격리 라벨을 바꾼다.
	QuarantineLabels []string

	// ExcludeResources lists resource types (plural, lower-case, e.g. "secrets")
	// that must not be watched at all. No informer is created for them, so the
	// agent never lists or receives those objects and the ClusterRole does not
	// need to grant access to them. The Event APIs cannot be excluded.
	ExcludeResources []string

	// ExtraResources lists optional resource types to watch, as
	// "<plural>.<group>" (e.g. "applications.argoproj.io"). Each needs its own
	// get/list/watch grant in the ClusterRole.
	ExtraResources []string

	// NodeMetrics enables reading node CPU/memory use from metrics.k8s.io
	// (metrics-server). Needs get/list on nodes.metrics.k8s.io.
	NodeMetrics bool
	// PodMetrics enables reading pod CPU/memory use from metrics.k8s.io.
	// Needs list on pods.metrics.k8s.io.
	PodMetrics bool
	// Catalog enables listing every API kind (names and a few status columns).
	Catalog bool
	// CatalogExclude lists more kinds the catalog must not read: "group" or "group/resource" ("/configmaps" for the core group).
	// Secrets, RBAC and metrics are never read whatever this says.
	CatalogExclude []string

	// Informer holds SharedInformer-specific settings.
	Informer InformerConfig

	// LogLevel is the structured-log verbosity: "debug", "info", "warn", "error".
	LogLevel string

	// Backend holds gRPC transport settings for shipping records to the backend.
	Backend BackendConfig

	// Buffer holds in-memory ring buffer settings.
	Buffer BufferConfig

	// Flush holds flush-trigger thresholds.
	Flush FlushConfig

	// MetricsPort is the HTTP port that serves /healthz, /readyz, and /metrics.
	// Defaults to 9090.
	MetricsPort int
}

// InformerConfig configures the SharedInformerFactory.
type InformerConfig struct {
	// ResyncPeriodMinutes is the informer resync period in minutes. Default: 10.
	ResyncPeriodMinutes int
}

// ResyncPeriod converts ResyncPeriodMinutes to a time.Duration.
// Returns DefaultResyncPeriod (10 min) when ResyncPeriodMinutes == 0.
func (c InformerConfig) ResyncPeriod() time.Duration {
	if c.ResyncPeriodMinutes <= 0 {
		return 10 * time.Minute
	}
	return time.Duration(c.ResyncPeriodMinutes) * time.Minute
}

// BackendConfig holds gRPC backend transport configuration.
type BackendConfig struct {
	// Address is the gRPC host:port of the KubeScope backend ingest server.
	Address string

	// APIKey is the static bearer token for API-key authentication.
	APIKey string

	// TLSEnabled controls whether TLS is used for the gRPC connection.
	TLSEnabled bool
}

// BufferConfig holds in-memory ring buffer configuration.
type BufferConfig struct {
	// MaxRecords is the maximum number of records the ring buffer will hold.
	// When the buffer is full, oldest records are dropped (drop-oldest policy).
	MaxRecords int
}

// FlushConfig holds flush-trigger configuration.
type FlushConfig struct {
	// IntervalSeconds is the maximum time between flushes.
	IntervalSeconds int

	// MaxRecords is the maximum batch size in records before a flush is triggered.
	MaxRecords int

	// MaxBytes is the maximum batch size in bytes (~2 MB) before a flush is triggered.
	MaxBytes int
}

// DefaultConfig returns a Config pre-populated with the "small" clusterSize defaults.
func DefaultConfig() Config {
	return Config{
		ClusterID: "default",
		ExcludeNamespaces: []string{
			"kube-system",
			"kube-public",
			"kube-node-lease",
		},
		Informer: InformerConfig{ResyncPeriodMinutes: 10},
		LogLevel: "info",
		Backend:  BackendConfig{TLSEnabled: true},
		Buffer:   BufferConfig{MaxRecords: 10_000},
		Flush: FlushConfig{
			IntervalSeconds: 5,
			MaxRecords:      500,
			MaxBytes:        2 * 1024 * 1024, // 2 MB
		},
		MetricsPort: 9090,
	}
}

// FromEnv returns a Config populated from environment variables, falling back
// to DefaultConfig() for any variable that is absent or empty.
//
// The Helm chart injects these variables into the agent Deployment via direct
// env: entries (resolved through values.yaml and the ConfigMap template).
//
// Supported environment variables:
//
//	KUBESCOPE_CLUSTER_ID             → ClusterID
//	KUBESCOPE_LOG_LEVEL              → LogLevel (debug|info|warn|error)
//	KUBESCOPE_BACKEND_ADDRESS        → Backend.Address
//	KUBESCOPE_BACKEND_API_KEY        → Backend.APIKey
//	KUBESCOPE_BACKEND_TLS_ENABLED    → Backend.TLSEnabled ("true"|"false")
//	KUBESCOPE_RESYNC_PERIOD_MINUTES  → Informer.ResyncPeriodMinutes (integer > 0)
//	KUBESCOPE_EXCLUDE_NAMESPACES     → ExcludeNamespaces (comma-separated list)
//	KUBESCOPE_EXCLUDE_RESOURCES      → ExcludeResources (comma-separated list, e.g. "secrets")
//	KUBESCOPE_CATALOG_EXCLUDE        → CatalogExclude (comma-separated "group" or "group/resource")
//	KUBESCOPE_BUFFER_MAX_RECORDS     → Buffer.MaxRecords (integer > 0)
//	KUBESCOPE_FLUSH_INTERVAL_SECONDS → Flush.IntervalSeconds (integer > 0)
//	KUBESCOPE_FLUSH_MAX_RECORDS      → Flush.MaxRecords (integer > 0)
//	KUBESCOPE_FLUSH_MAX_BYTES        → Flush.MaxBytes (integer > 0)
//	KUBESCOPE_METRICS_PORT           → MetricsPort (integer > 0)
func FromEnv() Config {
	cfg := DefaultConfig()

	if v := os.Getenv("KUBESCOPE_CLUSTER_ID"); v != "" {
		cfg.ClusterID = v
	}
	if v := os.Getenv("KUBESCOPE_LOG_LEVEL"); v != "" {
		cfg.LogLevel = v
	}
	if v := os.Getenv("KUBESCOPE_BACKEND_ADDRESS"); v != "" {
		cfg.Backend.Address = v
	}
	if v := os.Getenv("KUBESCOPE_BACKEND_API_KEY"); v != "" {
		cfg.Backend.APIKey = v
	}
	// TLS: any value other than "true" (case-sensitive) disables TLS.
	if v := os.Getenv("KUBESCOPE_BACKEND_TLS_ENABLED"); v != "" {
		cfg.Backend.TLSEnabled = v == "true"
	}
	if v := os.Getenv("KUBESCOPE_RESYNC_PERIOD_MINUTES"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Informer.ResyncPeriodMinutes = n
		}
	}
	// excludeNamespaces is a comma-separated list injected by Helm.
	// An empty string after split (e.g. KUBESCOPE_EXCLUDE_NAMESPACES="") is
	// treated as "no exclusions" and intentionally not overridden (keeps defaults).
	if v := os.Getenv("KUBESCOPE_EXCLUDE_NAMESPACES"); v != "" {
		parts := strings.Split(v, ",")
		filtered := parts[:0]
		for _, p := range parts {
			if t := strings.TrimSpace(p); t != "" {
				filtered = append(filtered, t)
			}
		}
		if len(filtered) > 0 {
			cfg.ExcludeNamespaces = filtered
		}
	}
	// 격리 라벨: 쉼표로 나눈 라벨 키. "-" 면 격리를 따로 보지 않는다.
	if v, ok := os.LookupEnv("KUBESCOPE_QUARANTINE_LABELS"); ok {
		cfg.QuarantineLabels = []string{}
		for _, p := range strings.Split(v, ",") {
			if t := strings.TrimSpace(p); t != "" && t != "-" {
				cfg.QuarantineLabels = append(cfg.QuarantineLabels, t)
			}
		}
	}
	if v := os.Getenv("KUBESCOPE_EXCLUDE_RESOURCES"); v != "" {
		for _, p := range strings.Split(v, ",") {
			if t := strings.ToLower(strings.TrimSpace(p)); t != "" {
				cfg.ExcludeResources = append(cfg.ExcludeResources, t)
			}
		}
	}
	if v := os.Getenv("KUBESCOPE_POD_METRICS"); v != "" {
		cfg.PodMetrics = v == "true"
	}
	if v := os.Getenv("KUBESCOPE_NODE_METRICS"); v != "" {
		cfg.NodeMetrics = v == "true"
	}
	if v := os.Getenv("KUBESCOPE_CATALOG"); v != "" {
		cfg.Catalog = v == "true"
	}
	if v := os.Getenv("KUBESCOPE_CATALOG_EXCLUDE"); v != "" {
		for _, p := range strings.Split(v, ",") {
			if t := strings.TrimSpace(p); t != "" {
				cfg.CatalogExclude = append(cfg.CatalogExclude, t)
			}
		}
	}
	if v := os.Getenv("KUBESCOPE_EXTRA_RESOURCES"); v != "" {
		for _, p := range strings.Split(v, ",") {
			if t := strings.ToLower(strings.TrimSpace(p)); t != "" {
				cfg.ExtraResources = append(cfg.ExtraResources, t)
			}
		}
	}
	if v := os.Getenv("KUBESCOPE_BUFFER_MAX_RECORDS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Buffer.MaxRecords = n
		}
	}
	if v := os.Getenv("KUBESCOPE_FLUSH_INTERVAL_SECONDS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Flush.IntervalSeconds = n
		}
	}
	if v := os.Getenv("KUBESCOPE_FLUSH_MAX_RECORDS"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Flush.MaxRecords = n
		}
	}
	if v := os.Getenv("KUBESCOPE_FLUSH_MAX_BYTES"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.Flush.MaxBytes = n
		}
	}
	if v := os.Getenv("KUBESCOPE_METRICS_PORT"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.MetricsPort = n
		}
	}

	return cfg
}
