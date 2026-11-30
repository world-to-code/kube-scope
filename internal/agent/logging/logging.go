// Package logging provides structured JSON logging for the KubeScope agent.
//
// The logger is built on top of the standard library's log/slog package and
// writes JSON-formatted log entries to a configurable writer (defaults to
// os.Stderr). The log level is configurable at construction time and supports
// four levels: debug, info, warn, and error.
//
// # Helm integration
//
// The Helm chart injects the log level as the KUBESCOPE_LOG_LEVEL environment
// variable (mapped from the `logLevel` Helm value). The agent binary reads this
// variable via config.FromEnv() and passes it to New (or NewDefault).
//
// # Usage
//
//	log := logging.NewDefault(os.Getenv("KUBESCOPE_LOG_LEVEL"))
//	log.Info("agent starting", "cluster_id", clusterID)
//	log.Debug("informer event", "kind", "Pod", "name", "my-pod")
//	log.Warn("buffer near capacity", "utilization_pct", 87.5)
//	log.Error("flush failed", "err", err)
package logging

import (
	"io"
	"log/slog"
	"os"
	"strings"
)

// Supported log level names (case-insensitive).
const (
	LevelDebug = "debug"
	LevelInfo  = "info"
	LevelWarn  = "warn"
	LevelError = "error"
)

// New creates a *slog.Logger that writes structured JSON log entries to w.
//
// level is one of "debug", "info", "warn" / "warning", or "error"
// (comparison is case-insensitive). Unknown or empty strings default to "info".
//
// Messages whose level is below the configured level are silently discarded.
// For example, when level is "warn", Debug and Info calls produce no output.
func New(w io.Writer, level string) *slog.Logger {
	opts := &slog.HandlerOptions{
		Level: parseLevel(level),
	}
	return slog.New(slog.NewJSONHandler(w, opts))
}

// NewDefault creates a *slog.Logger that writes to os.Stderr at the given level.
//
// This is the production constructor. In main() use:
//
//	log := logging.NewDefault(os.Getenv("KUBESCOPE_LOG_LEVEL"))
func NewDefault(level string) *slog.Logger {
	return New(os.Stderr, level)
}

// ParseLevel converts a level string to the corresponding slog.Level value.
// It is exported so callers can validate level strings from configuration.
// Unknown strings return slog.LevelInfo and ok=false.
func ParseLevel(level string) (slog.Level, bool) {
	l := parseLevel(level)
	switch strings.ToLower(strings.TrimSpace(level)) {
	case LevelDebug, LevelInfo, LevelWarn, "warning", LevelError:
		return l, true
	default:
		return l, false
	}
}

// parseLevel maps a level string to a slog.Level, defaulting to LevelInfo.
// Unknown or empty strings fall back to slog.LevelInfo (info behaviour).
func parseLevel(level string) slog.Level {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case LevelDebug:
		return slog.LevelDebug
	case LevelInfo, "":
		return slog.LevelInfo
	case LevelWarn, "warning":
		return slog.LevelWarn
	case LevelError:
		return slog.LevelError
	default:
		// Any unrecognised level string falls back to info.
		return slog.LevelInfo
	}
}
