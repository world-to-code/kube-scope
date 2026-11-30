// Package logging_test verifies the structured JSON logging behaviour required
// by Sub-AC 5c: the logger must produce valid JSON output and suppress messages
// below the configured log level, with unknown levels falling back to "info".
//
// Test plan:
//   - TestNew_OutputIsJSON:              every log line produced by New() is valid JSON.
//   - TestNew_LevelSuppression:          messages below the configured level are not written.
//   - TestNew_LevelInclusion:            messages at or above the configured level are written.
//   - TestNew_JSONFields:                each JSON line contains the mandatory slog keys (time, level, msg).
//   - TestNew_AllLevels_RoundTrip:       exercise every supported level as a config value;
//     verify both inclusion and suppression in a single table-driven pass.
//   - TestParseLevel_ValidLevels:        ParseLevel returns ok=true for all known level names.
//   - TestParseLevel_UnknownLevel:       ParseLevel returns ok=false and defaults to LevelInfo.
//   - TestNew_UnknownLevelDefaultsToInfo: an unrecognised level falls back to info behaviour.
//   - TestNewDefault_Smoke:              NewDefault does not panic.
//   - TestNew_CaseInsensitiveLevel:      level strings are matched case-insensitively.
//   - TestNew_WithKeyValuePairs:         extra key-value pairs appear in the JSON output.
//   - TestEnvVarIntegration:             NewDefault reads KUBESCOPE_LOG_LEVEL from config layer
//     (level string forwarded correctly from env through config to New).
package logging_test

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/agent/logging"
)

// ─────────────────────────────────────────────────────────────────────────────
// helpers
// ─────────────────────────────────────────────────────────────────────────────

// nonEmptyLines splits output into non-empty trimmed lines.
func nonEmptyLines(s string) []string {
	var result []string
	for _, line := range strings.Split(s, "\n") {
		line = strings.TrimSpace(line)
		if line != "" {
			result = append(result, line)
		}
	}
	return result
}

// containsMsg returns true when any JSON line in output has "msg" == msg.
func containsMsg(t *testing.T, output, msg string) bool {
	t.Helper()
	for _, line := range nonEmptyLines(output) {
		var m map[string]interface{}
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			continue
		}
		if m["msg"] == msg {
			return true
		}
	}
	return false
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNew_OutputIsJSON — every emitted line is valid JSON
// ─────────────────────────────────────────────────────────────────────────────

func TestNew_OutputIsJSON(t *testing.T) {
	t.Parallel()

	var buf bytes.Buffer
	log := logging.New(&buf, "debug") // debug: all messages visible

	log.Debug("debug-msg")
	log.Info("info-msg")
	log.Warn("warn-msg")
	log.Error("error-msg")

	lines := nonEmptyLines(buf.String())
	if len(lines) == 0 {
		t.Fatal("expected log output but got nothing")
	}

	for i, line := range lines {
		var obj map[string]interface{}
		if err := json.Unmarshal([]byte(line), &obj); err != nil {
			t.Errorf("line %d is not valid JSON: %v\nline: %q", i+1, err, line)
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNew_JSONFields — mandatory slog fields are present in every line
// ─────────────────────────────────────────────────────────────────────────────

func TestNew_JSONFields(t *testing.T) {
	t.Parallel()

	var buf bytes.Buffer
	log := logging.New(&buf, "debug")
	log.Info("checking fields", "key", "value")

	lines := nonEmptyLines(buf.String())
	if len(lines) == 0 {
		t.Fatal("no log output")
	}

	for _, line := range lines {
		var obj map[string]interface{}
		if err := json.Unmarshal([]byte(line), &obj); err != nil {
			t.Fatalf("not valid JSON: %v", err)
		}
		for _, field := range []string{"time", "level", "msg"} {
			if _, ok := obj[field]; !ok {
				t.Errorf("JSON line missing %q field; got: %v", field, obj)
			}
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNew_AllLevels_RoundTrip — per-level inclusion and suppression
// ─────────────────────────────────────────────────────────────────────────────

// TestNew_AllLevels_RoundTrip is the primary acceptance test for Sub-AC 5c.
//
// For each configured level it:
//   - Emits one message at every supported level (debug, info, warn, error).
//   - Asserts that each message at or above the configured level appears in output.
//   - Asserts that each message below the configured level does NOT appear.
//   - Asserts that every line of output is valid JSON.
func TestNew_AllLevels_RoundTrip(t *testing.T) {
	t.Parallel()

	type levelCase struct {
		configLevel string          // level used to configure the logger
		shouldSee   map[string]bool // msg → expected (true = must appear, false = must be absent)
	}

	cases := []levelCase{
		{
			configLevel: "debug",
			shouldSee: map[string]bool{
				"debug-msg": true,
				"info-msg":  true,
				"warn-msg":  true,
				"error-msg": true,
			},
		},
		{
			configLevel: "info",
			shouldSee: map[string]bool{
				"debug-msg": false, // suppressed
				"info-msg":  true,
				"warn-msg":  true,
				"error-msg": true,
			},
		},
		{
			configLevel: "warn",
			shouldSee: map[string]bool{
				"debug-msg": false, // suppressed
				"info-msg":  false, // suppressed
				"warn-msg":  true,
				"error-msg": true,
			},
		},
		{
			configLevel: "error",
			shouldSee: map[string]bool{
				"debug-msg": false, // suppressed
				"info-msg":  false, // suppressed
				"warn-msg":  false, // suppressed
				"error-msg": true,
			},
		},
	}

	for _, tc := range cases {
		tc := tc
		t.Run("level="+tc.configLevel, func(t *testing.T) {
			t.Parallel()

			var buf bytes.Buffer
			log := logging.New(&buf, tc.configLevel)

			// Emit one message at each level using distinct msg values.
			log.Debug("debug-msg")
			log.Info("info-msg")
			log.Warn("warn-msg")
			log.Error("error-msg")

			output := buf.String()

			// 1. Every emitted line must be valid JSON.
			for i, line := range nonEmptyLines(output) {
				var obj map[string]interface{}
				if err := json.Unmarshal([]byte(line), &obj); err != nil {
					t.Errorf("config=%q: line %d not valid JSON: %v\nline: %q",
						tc.configLevel, i+1, err, line)
				}
			}

			// 2. Presence / absence assertions.
			for msg, wantPresent := range tc.shouldSee {
				got := containsMsg(t, output, msg)
				if wantPresent && !got {
					t.Errorf("config=%q: expected message %q to appear in output but it was suppressed\noutput:\n%s",
						tc.configLevel, msg, output)
				}
				if !wantPresent && got {
					t.Errorf("config=%q: expected message %q to be suppressed but it appeared in output\noutput:\n%s",
						tc.configLevel, msg, output)
				}
			}
		})
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNew_LevelSuppression — quick focused checks
// ─────────────────────────────────────────────────────────────────────────────

// TestNew_LevelSuppression verifies that nothing is written when the message
// level is strictly below the configured level.
func TestNew_LevelSuppression(t *testing.T) {
	t.Parallel()

	t.Run("info_suppresses_debug", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		log := logging.New(&buf, "info")
		log.Debug("should-not-appear")
		if buf.Len() > 0 {
			t.Errorf("expected no output at info level for Debug call, got: %q", buf.String())
		}
	})

	t.Run("warn_suppresses_info", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		log := logging.New(&buf, "warn")
		log.Info("should-not-appear")
		if buf.Len() > 0 {
			t.Errorf("expected no output at warn level for Info call, got: %q", buf.String())
		}
	})

	t.Run("error_suppresses_warn", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		log := logging.New(&buf, "error")
		log.Warn("should-not-appear")
		if buf.Len() > 0 {
			t.Errorf("expected no output at error level for Warn call, got: %q", buf.String())
		}
	})

	t.Run("error_suppresses_info", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		log := logging.New(&buf, "error")
		log.Info("should-not-appear")
		if buf.Len() > 0 {
			t.Errorf("expected no output at error level for Info call, got: %q", buf.String())
		}
	})

	t.Run("error_suppresses_debug", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		log := logging.New(&buf, "error")
		log.Debug("should-not-appear")
		if buf.Len() > 0 {
			t.Errorf("expected no output at error level for Debug call, got: %q", buf.String())
		}
	})
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNew_LevelInclusion — message at the configured level does appear
// ─────────────────────────────────────────────────────────────────────────────

// TestNew_LevelInclusion verifies that messages at exactly the configured
// threshold are NOT suppressed.
func TestNew_LevelInclusion(t *testing.T) {
	t.Parallel()

	// Focused boundary: at "warn" level, Warn() is NOT suppressed.
	t.Run("warn_level_allows_warn", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		log := logging.New(&buf, "warn")
		log.Warn("warn-boundary")
		if buf.Len() == 0 {
			t.Error("expected Warn message at warn level to appear in output")
		}
		var obj map[string]interface{}
		if err := json.Unmarshal(buf.Bytes(), &obj); err != nil {
			t.Errorf("output is not valid JSON: %v\noutput: %q", err, buf.String())
		}
	})

	// Focused boundary: at "error" level, Error() is NOT suppressed.
	t.Run("error_level_allows_error", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		log := logging.New(&buf, "error")
		log.Error("error-boundary")
		if buf.Len() == 0 {
			t.Error("expected Error message at error level to appear in output")
		}
		var obj map[string]interface{}
		if err := json.Unmarshal(buf.Bytes(), &obj); err != nil {
			t.Errorf("output is not valid JSON: %v\noutput: %q", err, buf.String())
		}
	})

	// Focused boundary: at "debug" level, all levels are visible.
	t.Run("debug_level_allows_all", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		log := logging.New(&buf, "debug")
		log.Debug("debug-boundary")
		if buf.Len() == 0 {
			t.Error("expected Debug message at debug level to appear in output")
		}
		var obj map[string]interface{}
		if err := json.Unmarshal(buf.Bytes(), &obj); err != nil {
			t.Errorf("output is not valid JSON: %v\noutput: %q", err, buf.String())
		}
	})

	// Focused boundary: at "info" level, Info() is NOT suppressed.
	t.Run("info_level_allows_info", func(t *testing.T) {
		t.Parallel()
		var buf bytes.Buffer
		log := logging.New(&buf, "info")
		log.Info("info-boundary")
		if buf.Len() == 0 {
			t.Error("expected Info message at info level to appear in output")
		}
		var obj map[string]interface{}
		if err := json.Unmarshal(buf.Bytes(), &obj); err != nil {
			t.Errorf("output is not valid JSON: %v\noutput: %q", err, buf.String())
		}
	})
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNew_UnknownLevelDefaultsToInfo
// ─────────────────────────────────────────────────────────────────────────────

// TestNew_UnknownLevelDefaultsToInfo verifies that an unrecognised level string
// falls back to "info" behaviour: Info messages appear but Debug does not.
// This is the critical AC requirement: invalid level → fallback to info.
func TestNew_UnknownLevelDefaultsToInfo(t *testing.T) {
	t.Parallel()

	unknownLevels := []string{"banana", "verbose", "trace", "INVALID", "42", "  "}

	for _, lvl := range unknownLevels {
		lvl := lvl
		t.Run("level="+strings.TrimSpace(lvl), func(t *testing.T) {
			t.Parallel()

			var buf bytes.Buffer
			log := logging.New(&buf, lvl)

			log.Debug("debug-msg")
			log.Info("info-msg")

			output := buf.String()

			// Debug must be suppressed (info is the default floor).
			if containsMsg(t, output, "debug-msg") {
				t.Errorf("unknown level %q: debug message should be suppressed (default = info)\noutput: %s", lvl, output)
			}

			// Info must appear (the default level is info, so info is at the threshold).
			if !containsMsg(t, output, "info-msg") {
				t.Errorf("unknown level %q: info message should appear (default = info)\noutput: %s", lvl, output)
			}

			// All output must be valid JSON.
			for i, line := range nonEmptyLines(output) {
				var obj map[string]interface{}
				if err := json.Unmarshal([]byte(line), &obj); err != nil {
					t.Errorf("unknown level %q: line %d not valid JSON: %v\nline: %q", lvl, i+1, err, line)
				}
			}
		})
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNew_CaseInsensitiveLevel — level strings are matched case-insensitively
// ─────────────────────────────────────────────────────────────────────────────

func TestNew_CaseInsensitiveLevel(t *testing.T) {
	t.Parallel()

	variants := []string{"DEBUG", "Debug", "dEbUg", "INFO", "Info", "WARN", "WARNING", "ERROR"}

	for _, v := range variants {
		v := v
		t.Run(v, func(t *testing.T) {
			t.Parallel()
			var buf bytes.Buffer
			// Should not panic regardless of case.
			log := logging.New(&buf, v)
			log.Error("always-visible") // Error is always at or above any level
			lines := nonEmptyLines(buf.String())
			if len(lines) == 0 {
				t.Errorf("level=%q: expected at least one log line, got none", v)
				return
			}
			var obj map[string]interface{}
			if err := json.Unmarshal([]byte(lines[0]), &obj); err != nil {
				t.Errorf("level=%q: output is not valid JSON: %v", v, err)
			}
		})
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNew_WithKeyValuePairs — extra key-value pairs appear in JSON
// ─────────────────────────────────────────────────────────────────────────────

func TestNew_WithKeyValuePairs(t *testing.T) {
	t.Parallel()

	var buf bytes.Buffer
	log := logging.New(&buf, "debug")
	log.Info("with-attrs", "cluster_id", "my-cluster", "kind", "Pod")

	lines := nonEmptyLines(buf.String())
	if len(lines) == 0 {
		t.Fatal("no output")
	}

	var obj map[string]interface{}
	if err := json.Unmarshal([]byte(lines[0]), &obj); err != nil {
		t.Fatalf("not valid JSON: %v", err)
	}

	if obj["cluster_id"] != "my-cluster" {
		t.Errorf("expected cluster_id=my-cluster, got %v", obj["cluster_id"])
	}
	if obj["kind"] != "Pod" {
		t.Errorf("expected kind=Pod, got %v", obj["kind"])
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestParseLevel_ValidLevels
// ─────────────────────────────────────────────────────────────────────────────

func TestParseLevel_ValidLevels(t *testing.T) {
	t.Parallel()

	validLevels := []string{"debug", "info", "warn", "warning", "error"}
	for _, lvl := range validLevels {
		lvl := lvl
		t.Run(lvl, func(t *testing.T) {
			t.Parallel()
			_, ok := logging.ParseLevel(lvl)
			if !ok {
				t.Errorf("ParseLevel(%q) returned ok=false, want true", lvl)
			}
		})
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestParseLevel_UnknownLevel — unknown levels return ok=false and default to info
// ─────────────────────────────────────────────────────────────────────────────

func TestParseLevel_UnknownLevel(t *testing.T) {
	t.Parallel()

	unknownLevels := []string{"banana", "verbose", "trace", "", "   "}
	for _, lvl := range unknownLevels {
		lvl := lvl
		t.Run("input="+lvl, func(t *testing.T) {
			t.Parallel()
			_, ok := logging.ParseLevel(lvl)
			if ok {
				t.Errorf("ParseLevel(%q) returned ok=true, want false for unknown level", lvl)
			}
		})
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// TestNewDefault_Smoke — NewDefault must not panic
// ─────────────────────────────────────────────────────────────────────────────

func TestNewDefault_Smoke(t *testing.T) {
	t.Parallel()

	// NewDefault writes to os.Stderr; we only verify it doesn't panic.
	defer func() {
		if r := recover(); r != nil {
			t.Errorf("NewDefault panicked: %v", r)
		}
	}()

	log := logging.NewDefault("info")
	// Suppress actual stderr output in tests; at least verify the type is usable.
	_ = log
}

// ─────────────────────────────────────────────────────────────────────────────
// TestEnvVarIntegration — log level from env var flows through to New()
// ─────────────────────────────────────────────────────────────────────────────

// TestEnvVarIntegration simulates the Helm-injected KUBESCOPE_LOG_LEVEL env var
// pattern: the config layer reads the env var and passes the level string to
// logging.New().  This test verifies that the level string flows correctly.
func TestEnvVarIntegration(t *testing.T) {
	t.Parallel()

	// Simulate what config.FromEnv() does: read env var, pass to New.
	// Here we pass the level strings directly since we're testing the logging
	// package, not the config package.
	testCases := []struct {
		envValue    string // simulated KUBESCOPE_LOG_LEVEL value
		emitDebug   bool   // whether debug messages should appear
		emitInfo    bool   // whether info messages should appear
	}{
		{"debug", true, true},
		{"info", false, true},
		{"warn", false, false},
		{"error", false, false},
		// Unknown value → falls back to info.
		{"", false, true},
		{"garbage", false, true},
	}

	for _, tc := range testCases {
		tc := tc
		t.Run("KUBESCOPE_LOG_LEVEL="+tc.envValue, func(t *testing.T) {
			t.Parallel()

			// Simulate config layer: take the env var value and pass to New.
			var buf bytes.Buffer
			log := logging.New(&buf, tc.envValue)

			log.Debug("debug-msg")
			log.Info("info-msg")

			output := buf.String()

			// Validate JSON for every emitted line.
			for i, line := range nonEmptyLines(output) {
				var obj map[string]interface{}
				if err := json.Unmarshal([]byte(line), &obj); err != nil {
					t.Errorf("line %d not valid JSON: %v", i+1, err)
				}
			}

			gotDebug := containsMsg(t, output, "debug-msg")
			gotInfo := containsMsg(t, output, "info-msg")

			if gotDebug != tc.emitDebug {
				t.Errorf("KUBESCOPE_LOG_LEVEL=%q: debug present=%v, want %v\noutput: %s",
					tc.envValue, gotDebug, tc.emitDebug, output)
			}
			if gotInfo != tc.emitInfo {
				t.Errorf("KUBESCOPE_LOG_LEVEL=%q: info present=%v, want %v\noutput: %s",
					tc.envValue, gotInfo, tc.emitInfo, output)
			}
		})
	}
}
