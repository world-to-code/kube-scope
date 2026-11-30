package config_test

import (
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/config"
)

// setenv sets an environment variable and returns a cleanup function that
// restores the original value (or unsets it) when called.
func setenv(t *testing.T, key, value string) {
	t.Helper()
	t.Setenv(key, value)
}

// TestDefaultConfig verifies the out-of-the-box defaults match the "small"
// clusterSize profile values documented in values.yaml and AGENT.md §9.
func TestDefaultConfig(t *testing.T) {
	cfg := config.DefaultConfig()

	if cfg.ClusterID != "default" {
		t.Errorf("ClusterID: want %q, got %q", "default", cfg.ClusterID)
	}
	if cfg.LogLevel != "info" {
		t.Errorf("LogLevel: want %q, got %q", "info", cfg.LogLevel)
	}
	if !cfg.Backend.TLSEnabled {
		t.Error("Backend.TLSEnabled: want true")
	}
	if cfg.Backend.Address != "" {
		t.Errorf("Backend.Address: want empty string, got %q", cfg.Backend.Address)
	}
	if cfg.Informer.ResyncPeriodMinutes != 10 {
		t.Errorf("Informer.ResyncPeriodMinutes: want 10, got %d", cfg.Informer.ResyncPeriodMinutes)
	}
	wantExclude := []string{"kube-system", "kube-public", "kube-node-lease"}
	if len(cfg.ExcludeNamespaces) != len(wantExclude) {
		t.Errorf("ExcludeNamespaces len: want %d, got %d", len(wantExclude), len(cfg.ExcludeNamespaces))
	}
	for i, ns := range wantExclude {
		if i >= len(cfg.ExcludeNamespaces) || cfg.ExcludeNamespaces[i] != ns {
			t.Errorf("ExcludeNamespaces[%d]: want %q, got %q", i, ns, cfg.ExcludeNamespaces[i])
		}
	}
	if cfg.Buffer.MaxRecords != 10_000 {
		t.Errorf("Buffer.MaxRecords: want 10000, got %d", cfg.Buffer.MaxRecords)
	}
	if cfg.Flush.IntervalSeconds != 5 {
		t.Errorf("Flush.IntervalSeconds: want 5, got %d", cfg.Flush.IntervalSeconds)
	}
	if cfg.Flush.MaxRecords != 500 {
		t.Errorf("Flush.MaxRecords: want 500, got %d", cfg.Flush.MaxRecords)
	}
	wantMaxBytes := 2 * 1024 * 1024
	if cfg.Flush.MaxBytes != wantMaxBytes {
		t.Errorf("Flush.MaxBytes: want %d (2 MiB), got %d", wantMaxBytes, cfg.Flush.MaxBytes)
	}
	if cfg.MetricsPort != 9090 {
		t.Errorf("MetricsPort: want 9090, got %d", cfg.MetricsPort)
	}
}

// TestResyncPeriod verifies the helper converts ResyncPeriodMinutes correctly
// and returns the 10-minute default when the value is 0 or negative.
func TestResyncPeriod(t *testing.T) {
	tests := []struct {
		minutes int
		want    time.Duration
	}{
		{0, 10 * time.Minute},
		{-1, 10 * time.Minute},
		{5, 5 * time.Minute},
		{30, 30 * time.Minute},
	}
	for _, tc := range tests {
		ic := config.InformerConfig{ResyncPeriodMinutes: tc.minutes}
		if got := ic.ResyncPeriod(); got != tc.want {
			t.Errorf("ResyncPeriod(%d): want %v, got %v", tc.minutes, tc.want, got)
		}
	}
}

// ── FromEnv tests ────────────────────────────────────────────────────────────

// TestFromEnv_NoEnv verifies that FromEnv returns the same values as
// DefaultConfig when no environment variables are set.
func TestFromEnv_NoEnv(t *testing.T) {
	// Explicitly unset all watched env vars so this test is deterministic
	// regardless of the host environment.
	envKeys := []string{
		"KUBESCOPE_CLUSTER_ID",
		"KUBESCOPE_LOG_LEVEL",
		"KUBESCOPE_BACKEND_ADDRESS",
		"KUBESCOPE_BACKEND_API_KEY",
		"KUBESCOPE_BACKEND_TLS_ENABLED",
		"KUBESCOPE_RESYNC_PERIOD_MINUTES",
		"KUBESCOPE_EXCLUDE_NAMESPACES",
		"KUBESCOPE_BUFFER_MAX_RECORDS",
		"KUBESCOPE_FLUSH_INTERVAL_SECONDS",
		"KUBESCOPE_FLUSH_MAX_RECORDS",
		"KUBESCOPE_FLUSH_MAX_BYTES",
		"KUBESCOPE_METRICS_PORT",
	}
	for _, k := range envKeys {
		t.Setenv(k, "") // t.Setenv restores value after test
	}

	got := config.FromEnv()
	want := config.DefaultConfig()

	if got.ClusterID != want.ClusterID {
		t.Errorf("ClusterID: want %q, got %q", want.ClusterID, got.ClusterID)
	}
	if got.LogLevel != want.LogLevel {
		t.Errorf("LogLevel: want %q, got %q", want.LogLevel, got.LogLevel)
	}
	if got.Backend.TLSEnabled != want.Backend.TLSEnabled {
		t.Errorf("Backend.TLSEnabled: want %v, got %v", want.Backend.TLSEnabled, got.Backend.TLSEnabled)
	}
	if got.Buffer.MaxRecords != want.Buffer.MaxRecords {
		t.Errorf("Buffer.MaxRecords: want %d, got %d", want.Buffer.MaxRecords, got.Buffer.MaxRecords)
	}
	if got.MetricsPort != want.MetricsPort {
		t.Errorf("MetricsPort: want %d, got %d", want.MetricsPort, got.MetricsPort)
	}
}

// TestFromEnv_ClusterID verifies KUBESCOPE_CLUSTER_ID overrides the default.
func TestFromEnv_ClusterID(t *testing.T) {
	setenv(t, "KUBESCOPE_CLUSTER_ID", "prod-cluster-1")
	cfg := config.FromEnv()
	if cfg.ClusterID != "prod-cluster-1" {
		t.Errorf("ClusterID: want %q, got %q", "prod-cluster-1", cfg.ClusterID)
	}
}

// TestFromEnv_LogLevel verifies KUBESCOPE_LOG_LEVEL overrides the default.
func TestFromEnv_LogLevel(t *testing.T) {
	for _, level := range []string{"debug", "warn", "error"} {
		t.Run(level, func(t *testing.T) {
			setenv(t, "KUBESCOPE_LOG_LEVEL", level)
			cfg := config.FromEnv()
			if cfg.LogLevel != level {
				t.Errorf("LogLevel: want %q, got %q", level, cfg.LogLevel)
			}
		})
	}
}

// TestFromEnv_BackendAddress verifies KUBESCOPE_BACKEND_ADDRESS is loaded.
func TestFromEnv_BackendAddress(t *testing.T) {
	setenv(t, "KUBESCOPE_BACKEND_ADDRESS", "grpc.backend.internal:9443")
	cfg := config.FromEnv()
	if cfg.Backend.Address != "grpc.backend.internal:9443" {
		t.Errorf("Backend.Address: want %q, got %q", "grpc.backend.internal:9443", cfg.Backend.Address)
	}
}

// TestFromEnv_BackendAPIKey verifies KUBESCOPE_BACKEND_API_KEY is loaded.
func TestFromEnv_BackendAPIKey(t *testing.T) {
	setenv(t, "KUBESCOPE_BACKEND_API_KEY", "super-secret-token")
	cfg := config.FromEnv()
	if cfg.Backend.APIKey != "super-secret-token" {
		t.Errorf("Backend.APIKey: want %q, got %q", "super-secret-token", cfg.Backend.APIKey)
	}
}

// TestFromEnv_TLSEnabled verifies both "true" and "false" parse correctly.
func TestFromEnv_TLSEnabled(t *testing.T) {
	tests := []struct {
		value string
		want  bool
	}{
		{"true", true},
		{"false", false},
		{"True", false},  // case-sensitive: only "true" enables TLS
		{"FALSE", false},
		{"1", false},     // not "true" — TLS disabled
	}
	for _, tc := range tests {
		t.Run(tc.value, func(t *testing.T) {
			setenv(t, "KUBESCOPE_BACKEND_TLS_ENABLED", tc.value)
			cfg := config.FromEnv()
			if cfg.Backend.TLSEnabled != tc.want {
				t.Errorf("TLSEnabled(%q): want %v, got %v", tc.value, tc.want, cfg.Backend.TLSEnabled)
			}
		})
	}
}

// TestFromEnv_ResyncPeriodMinutes verifies integer parsing and invalid-value
// fallback for KUBESCOPE_RESYNC_PERIOD_MINUTES.
func TestFromEnv_ResyncPeriodMinutes(t *testing.T) {
	tests := []struct {
		value string
		want  int
	}{
		{"15", 15},
		{"1", 1},
		{"0", 10},    // 0 is invalid — keep default
		{"-5", 10},   // negative — keep default
		{"abc", 10},  // non-integer — keep default
	}
	for _, tc := range tests {
		t.Run(tc.value, func(t *testing.T) {
			setenv(t, "KUBESCOPE_RESYNC_PERIOD_MINUTES", tc.value)
			cfg := config.FromEnv()
			if cfg.Informer.ResyncPeriodMinutes != tc.want {
				t.Errorf("ResyncPeriodMinutes(%q): want %d, got %d", tc.value, tc.want, cfg.Informer.ResyncPeriodMinutes)
			}
		})
	}
}

// TestFromEnv_ExcludeNamespaces verifies comma-separated namespace parsing.
func TestFromEnv_ExcludeNamespaces(t *testing.T) {
	tests := []struct {
		desc  string
		value string
		want  []string
	}{
		{
			desc:  "two namespaces",
			value: "kube-system,monitoring",
			want:  []string{"kube-system", "monitoring"},
		},
		{
			desc:  "three namespaces",
			value: "kube-system,monitoring,cert-manager",
			want:  []string{"kube-system", "monitoring", "cert-manager"},
		},
		{
			desc:  "single namespace",
			value: "kube-system",
			want:  []string{"kube-system"},
		},
		{
			desc:  "spaces are trimmed",
			value: "kube-system , monitoring",
			want:  []string{"kube-system", "monitoring"},
		},
	}
	for _, tc := range tests {
		t.Run(tc.desc, func(t *testing.T) {
			setenv(t, "KUBESCOPE_EXCLUDE_NAMESPACES", tc.value)
			cfg := config.FromEnv()
			if len(cfg.ExcludeNamespaces) != len(tc.want) {
				t.Errorf("ExcludeNamespaces len: want %d, got %d (value=%q)", len(tc.want), len(cfg.ExcludeNamespaces), tc.value)
				return
			}
			for i, ns := range tc.want {
				if cfg.ExcludeNamespaces[i] != ns {
					t.Errorf("ExcludeNamespaces[%d]: want %q, got %q", i, ns, cfg.ExcludeNamespaces[i])
				}
			}
		})
	}
}

// TestFromEnv_ExcludeNamespaces_Empty verifies that an empty env var preserves
// the default exclusion list rather than clearing it.
func TestFromEnv_ExcludeNamespaces_Empty(t *testing.T) {
	t.Setenv("KUBESCOPE_EXCLUDE_NAMESPACES", "")
	cfg := config.FromEnv()
	defaults := config.DefaultConfig()
	if len(cfg.ExcludeNamespaces) != len(defaults.ExcludeNamespaces) {
		t.Errorf("empty EXCLUDE_NAMESPACES should keep defaults; want %v, got %v",
			defaults.ExcludeNamespaces, cfg.ExcludeNamespaces)
	}
}

// TestFromEnv_BufferMaxRecords verifies buffer override and invalid fallback.
func TestFromEnv_BufferMaxRecords(t *testing.T) {
	tests := []struct {
		value string
		want  int
	}{
		{"50000", 50_000},
		{"200000", 200_000},
		{"99999", 99_999},
		{"0", 10_000},    // 0 → keep default
		{"-1", 10_000},   // negative → keep default
		{"bad", 10_000},  // non-integer → keep default
	}
	for _, tc := range tests {
		t.Run(tc.value, func(t *testing.T) {
			setenv(t, "KUBESCOPE_BUFFER_MAX_RECORDS", tc.value)
			cfg := config.FromEnv()
			if cfg.Buffer.MaxRecords != tc.want {
				t.Errorf("Buffer.MaxRecords(%q): want %d, got %d", tc.value, tc.want, cfg.Buffer.MaxRecords)
			}
		})
	}
}

// TestFromEnv_FlushIntervalSeconds verifies flush interval override.
func TestFromEnv_FlushIntervalSeconds(t *testing.T) {
	tests := []struct {
		value string
		want  int
	}{
		{"30", 30},
		{"10", 10},
		{"0", 5},     // 0 → keep default (5)
		{"-1", 5},    // negative → keep default
		{"abc", 5},   // non-integer → keep default
	}
	for _, tc := range tests {
		t.Run(tc.value, func(t *testing.T) {
			setenv(t, "KUBESCOPE_FLUSH_INTERVAL_SECONDS", tc.value)
			cfg := config.FromEnv()
			if cfg.Flush.IntervalSeconds != tc.want {
				t.Errorf("Flush.IntervalSeconds(%q): want %d, got %d", tc.value, tc.want, cfg.Flush.IntervalSeconds)
			}
		})
	}
}

// TestFromEnv_FlushMaxRecords verifies flush max-records override.
func TestFromEnv_FlushMaxRecords(t *testing.T) {
	tests := []struct {
		value string
		want  int
	}{
		{"777", 777},
		{"1000", 1000},
		{"0", 500},    // 0 → keep default
		{"-5", 500},   // negative → keep default
	}
	for _, tc := range tests {
		t.Run(tc.value, func(t *testing.T) {
			setenv(t, "KUBESCOPE_FLUSH_MAX_RECORDS", tc.value)
			cfg := config.FromEnv()
			if cfg.Flush.MaxRecords != tc.want {
				t.Errorf("Flush.MaxRecords(%q): want %d, got %d", tc.value, tc.want, cfg.Flush.MaxRecords)
			}
		})
	}
}

// TestFromEnv_FlushMaxBytes verifies flush max-bytes override.
func TestFromEnv_FlushMaxBytes(t *testing.T) {
	const defaultMaxBytes = 2 * 1024 * 1024
	tests := []struct {
		value string
		want  int
	}{
		{"1048576", 1_048_576},  // 1 MiB explicit
		{"4194304", 4_194_304},  // 4 MiB (medium profile)
		{"8388608", 8_388_608},  // 8 MiB (large profile)
		{"0", defaultMaxBytes},  // 0 → keep default
		{"-1", defaultMaxBytes}, // negative → keep default
		{"abc", defaultMaxBytes}, // non-integer → keep default
	}
	for _, tc := range tests {
		t.Run(tc.value, func(t *testing.T) {
			setenv(t, "KUBESCOPE_FLUSH_MAX_BYTES", tc.value)
			cfg := config.FromEnv()
			if cfg.Flush.MaxBytes != tc.want {
				t.Errorf("Flush.MaxBytes(%q): want %d, got %d", tc.value, tc.want, cfg.Flush.MaxBytes)
			}
		})
	}
}

// TestFromEnv_MetricsPort verifies the metrics HTTP server port override.
func TestFromEnv_MetricsPort(t *testing.T) {
	tests := []struct {
		value string
		want  int
	}{
		{"8080", 8080},
		{"9090", 9090},
		{"0", 9090},    // 0 → keep default
		{"-1", 9090},   // negative → keep default
		{"abc", 9090},  // non-integer → keep default
	}
	for _, tc := range tests {
		t.Run(tc.value, func(t *testing.T) {
			setenv(t, "KUBESCOPE_METRICS_PORT", tc.value)
			cfg := config.FromEnv()
			if cfg.MetricsPort != tc.want {
				t.Errorf("MetricsPort(%q): want %d, got %d", tc.value, tc.want, cfg.MetricsPort)
			}
		})
	}
}

// TestFromEnv_AllTunables verifies that all tunables can be set simultaneously
// without any field clobbering another (integration smoke-test for FromEnv).
func TestFromEnv_AllTunables(t *testing.T) {
	setenv(t, "KUBESCOPE_CLUSTER_ID", "my-cluster")
	setenv(t, "KUBESCOPE_LOG_LEVEL", "debug")
	setenv(t, "KUBESCOPE_BACKEND_ADDRESS", "backend.example.com:9443")
	setenv(t, "KUBESCOPE_BACKEND_API_KEY", "tok-xyz")
	setenv(t, "KUBESCOPE_BACKEND_TLS_ENABLED", "false")
	setenv(t, "KUBESCOPE_RESYNC_PERIOD_MINUTES", "20")
	setenv(t, "KUBESCOPE_EXCLUDE_NAMESPACES", "ns-a,ns-b")
	setenv(t, "KUBESCOPE_BUFFER_MAX_RECORDS", "75000")
	setenv(t, "KUBESCOPE_FLUSH_INTERVAL_SECONDS", "15")
	setenv(t, "KUBESCOPE_FLUSH_MAX_RECORDS", "750")
	setenv(t, "KUBESCOPE_FLUSH_MAX_BYTES", "3145728")
	setenv(t, "KUBESCOPE_METRICS_PORT", "8080")

	cfg := config.FromEnv()

	checks := []struct {
		name string
		got  interface{}
		want interface{}
	}{
		{"ClusterID", cfg.ClusterID, "my-cluster"},
		{"LogLevel", cfg.LogLevel, "debug"},
		{"Backend.Address", cfg.Backend.Address, "backend.example.com:9443"},
		{"Backend.APIKey", cfg.Backend.APIKey, "tok-xyz"},
		{"Backend.TLSEnabled", cfg.Backend.TLSEnabled, false},
		{"Informer.ResyncPeriodMinutes", cfg.Informer.ResyncPeriodMinutes, 20},
		{"Buffer.MaxRecords", cfg.Buffer.MaxRecords, 75_000},
		{"Flush.IntervalSeconds", cfg.Flush.IntervalSeconds, 15},
		{"Flush.MaxRecords", cfg.Flush.MaxRecords, 750},
		{"Flush.MaxBytes", cfg.Flush.MaxBytes, 3_145_728},
		{"MetricsPort", cfg.MetricsPort, 8080},
	}
	for _, c := range checks {
		if c.got != c.want {
			t.Errorf("%s: want %v, got %v", c.name, c.want, c.got)
		}
	}
	if len(cfg.ExcludeNamespaces) != 2 || cfg.ExcludeNamespaces[0] != "ns-a" || cfg.ExcludeNamespaces[1] != "ns-b" {
		t.Errorf("ExcludeNamespaces: want [ns-a ns-b], got %v", cfg.ExcludeNamespaces)
	}
}

// TestFromEnv_OverridePrecedence verifies that an explicit env var overrides
// the default even when the default is non-zero — matching the clusterSize
// profile override semantics in the Helm chart.
func TestFromEnv_OverridePrecedence(t *testing.T) {
	// The default buffer.maxRecords for the "small" profile is 10000.
	// Helm resolves 99999 and injects it via KUBESCOPE_BUFFER_MAX_RECORDS.
	setenv(t, "KUBESCOPE_BUFFER_MAX_RECORDS", "99999")
	cfg := config.FromEnv()
	if cfg.Buffer.MaxRecords != 99_999 {
		t.Errorf("explicit override: want 99999, got %d", cfg.Buffer.MaxRecords)
	}
}
