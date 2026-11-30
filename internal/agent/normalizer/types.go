// Package normalizer converts informer callbacks into the two-stream data model:
//   - ResourceObservation — diff-gated, whitelisted-field snapshots of resource state
//   - RuntimeEvent        — normalized Kubernetes Events (handled in event.go)
//
// The normalizer is the authoritative implementation of AGENT.md §2 and §3.
package normalizer

import (
	"encoding/json"
	"time"
)

// EventType discriminates the kind of ResourceObservation.
type EventType string

const (
	// EventTypeCreated is emitted for OnAdd callbacks.
	EventTypeCreated EventType = "Created"
	// EventTypeUpdated is emitted for OnUpdate callbacks when whitelisted fields change.
	EventTypeUpdated EventType = "Updated"
	// EventTypeDeleted is emitted for OnDelete callbacks.
	EventTypeDeleted EventType = "Deleted"
)

// DerivedStatus is the normalised health signal computed from resource state.
// It maps to the backend timeline severity and incident severity.
type DerivedStatus string

const (
	// DerivedStatusHealthy means all containers/replicas are ready.
	DerivedStatusHealthy DerivedStatus = "healthy"
	// DerivedStatusDegraded means some but not all capacity is available.
	DerivedStatusDegraded DerivedStatus = "degraded"
	// DerivedStatusError means a hard failure (CrashLoop, ImagePullBackOff, OOMKilled…).
	DerivedStatusError DerivedStatus = "error"
	// DerivedStatusPending means the resource is waiting for scheduling/provisioning.
	DerivedStatusPending DerivedStatus = "pending"
	// DerivedStatusTerminating means a Pod is in the Terminating phase.
	DerivedStatusTerminating DerivedStatus = "terminating"
	// DerivedStatusUnknown is the catch-all when no rule matches.
	DerivedStatusUnknown DerivedStatus = "unknown"
)

// OwnerRef is a normalised Kubernetes ownerReference used by the Relationship Graph.
type OwnerRef struct {
	APIVersion string `json:"apiVersion,omitempty"`
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	UID        string `json:"uid"`
	Controller bool   `json:"controller,omitempty"`
}

// ResourceObservation is the diff-gated, whitelisted-field snapshot of a
// Kubernetes resource emitted by the Normalizer.
//
// It corresponds to one append-only row in the backend resource_observation
// table (see BACKEND.md §5). Observations are emitted:
//   - Always on OnAdd (EventType=Created). Snapshot=true for startup/reconnect list.
//   - On OnUpdate only when whitelisted fields differ (EventType=Updated).
//   - Always on OnDelete (EventType=Deleted).
//
// The IdempotencyKey enables at-least-once delivery with backend upsert dedup.
type ResourceObservation struct {
	// Core identity — matches AGENT.md §2 "통합 레코드 필드".
	ClusterID       string    `json:"cluster_id"`
	UID             string    `json:"resource_uid"`
	Kind            string    `json:"kind"`
	Namespace       string    `json:"namespace"`
	Name            string    `json:"name"`
	ResourceVersion string    `json:"resource_version"`
	ObservedAt      time.Time `json:"timestamp"`

	// EventType discriminates Created / Updated / Deleted.
	EventType EventType `json:"event_type"`

	// Snapshot is true when the record originates from a startup or reconnect
	// snapshot flush (isInInitialList=true from the informer) rather than an
	// incremental informer event.
	Snapshot bool `json:"snapshot"`

	// IdempotencyKey deduplicates backend upserts.
	// Format: "<uid>/<resourceVersion>" for observations.
	IdempotencyKey string `json:"idempotency_key"`

	// DerivedStatus is the normalised health signal (see BACKEND.md §4.2).
	DerivedStatus DerivedStatus `json:"derived_status,omitempty"`

	// StatusReason qualifies DerivedStatus with the specific signal
	// (e.g. "CrashLoopBackOff", "OOMKilled", "FailedScheduling").
	StatusReason string `json:"status_reason,omitempty"`

	// OwnerReferences enables Relationship Graph edge construction (see BACKEND.md §6.2).
	OwnerReferences []OwnerRef `json:"owner_references,omitempty"`

	// StatusJSON holds the whitelisted subset of status/spec fields.
	// Capped at maxStatusJSONBytes (~8 KB); Truncated=true when the cap is hit.
	// Secret .data/.stringData and ConfigMap .data values are never included.
	StatusJSON json.RawMessage `json:"status_json,omitempty"`

	// Truncated is true when StatusJSON was capped at the 8 KB limit.
	Truncated bool `json:"truncated,omitempty"`
}
