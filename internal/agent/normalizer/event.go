package normalizer

// event.go — RuntimeEvent type and EventNormalizer.
//
// The EventNormalizer maps both Kubernetes Event API schemas to the unified
// RuntimeEvent model defined in BACKEND.md §4.1:
//
//   core/v1 Event          (legacy, still emitted by many controllers)
//   events.k8s.io/v1 Event (structured, preferred in k8s ≥ 1.19)
//
// Both schemas normalise to the same RuntimeEvent shape, with the event's
// metadata.uid used as the IdempotencyKey.  This guarantees that the same
// Kubernetes Event object — which the API server serves at both endpoints —
// yields the same IdempotencyKey regardless of which Event API the informer
// happens to observe it from, enabling safe backend upsert deduplication.

import (
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/agent/informer"
	"github.com/world-to-code/kube-scope/internal/agent/metrics"
)

// ObjectRef is a lightweight reference to a Kubernetes resource, embedded in
// RuntimeEvent as the InvolvedObjectRef field.
//
// It normalises the involvedObject (core/v1 Event) and regarding
// (events.k8s.io/v1 Event) fields to a single shape.
type ObjectRef struct {
	APIVersion string `json:"apiVersion,omitempty"`
	Kind       string `json:"kind"`
	Namespace  string `json:"namespace,omitempty"`
	Name       string `json:"name"`
	UID        string `json:"uid,omitempty"`
}

// RuntimeEvent is the normalised representation of a Kubernetes Event produced
// by EventNormalizer for both core/v1 and events.k8s.io/v1 schemas.
//
// It maps to an append-only row in the backend runtime_event table
// (BACKEND.md §5).  The IdempotencyKey enables at-least-once delivery with
// backend upsert deduplication.
//
// Key invariant: the same Kubernetes Event object observed via the core/v1 and
// the events.k8s.io/v1 APIs produces the same IdempotencyKey (event
// metadata.uid).  The backend must therefore upsert (not duplicate) such pairs.
type RuntimeEvent struct {
	// RecordType is always "event" to distinguish from ResourceObservation in
	// the multiplexed gRPC stream.
	RecordType string `json:"record_type"`

	// IdempotencyKey is the stable deduplication key.
	// Format: event.metadata.uid
	//
	// Both core/v1 and events.k8s.io/v1 serve the same etcd object and
	// therefore share the same UID — this is the deduplication guarantee.
	IdempotencyKey string `json:"idempotency_key"`

	ClusterID  string    `json:"cluster_id"`
	Timestamp  time.Time `json:"timestamp"`
	ObservedAt time.Time `json:"observed_at"`

	// InvolvedObjectRef is the resource the event pertains to.
	// Normalised from: involvedObject (core/v1) or regarding (events.k8s.io/v1).
	InvolvedObjectRef ObjectRef `json:"involved_object_ref"`

	// Reason is the event reason (e.g. CrashLoopBackOff, OOMKilled).
	Reason string `json:"reason"`
	// Message is the human-readable event description.
	// Populated from message (core/v1) or note (events.k8s.io/v1).
	Message string `json:"message"`
	// Type is Normal or Warning (Kubernetes Event .type field).
	Type string `json:"type"`
	// Severity is the backend severity enum derived from Type.
	// "Warning" → "WARN"; anything else → "INFO".
	Severity string `json:"severity"`

	// Count is the number of observed occurrences of this event.
	// Populated from count (core/v1) or series.count / deprecatedCount
	// (events.k8s.io/v1).  Defaults to 1 when absent.
	Count int64 `json:"count"`

	// FirstTimestamp is the earliest recorded occurrence.
	// Zero when not available in the source event.
	FirstTimestamp time.Time `json:"first_timestamp,omitempty"`

	// LastTimestamp is the most recent occurrence.
	// Zero when not available in the source event.
	LastTimestamp time.Time `json:"last_timestamp,omitempty"`

	// Snapshot is true when the record originates from a startup or reconnect
	// snapshot listing rather than an incremental informer event.
	Snapshot bool `json:"snapshot"`

	// ReportingComponent is the controller or component that raised the event.
	// Populated from source.component (core/v1) or reportingController
	// (events.k8s.io/v1).
	ReportingComponent string `json:"reporting_component,omitempty"`
}

// EventSink receives RuntimeEvent records emitted by EventNormalizer.
// Implementations must be safe for concurrent use from multiple informer goroutines.
type EventSink interface {
	PushEvent(evt RuntimeEvent)
}

// event GVR sentinels — used to dispatch between the two Event API schemas.
var (
	coreEventGVR = schema.GroupVersionResource{
		Group: "", Version: "v1", Resource: "events",
	}
	structuredEventGVR = schema.GroupVersionResource{
		Group: "events.k8s.io", Version: "v1", Resource: "events",
	}
)

// EventNormalizer maps core/v1 Event and events.k8s.io/v1 Event objects to the
// unified RuntimeEvent model and delivers them to an EventSink.
//
// It implements informer.ResourceHandler and is safe for concurrent use.
//
// Emission rules:
//   - OnAdd:    always emits. Snapshot=true when isInInitialList=true.
//   - OnUpdate: emits when resourceVersion changes (resync no-ops suppressed).
//               Backend upsert deduplicates by IdempotencyKey.
//   - OnDelete: no-op — Events expire via API-server TTL (default 1 h), not
//               via meaningful deletion signals.
//
// Non-event GVRs forwarded to this handler are silently ignored (normalize
// returns nil).
type EventNormalizer struct {
	clusterID string
	sink      EventSink
	reporter  metrics.Reporter
}

// Ensure EventNormalizer satisfies informer.ResourceHandler at compile time.
var _ informer.ResourceHandler = (*EventNormalizer)(nil)

// NewEventNormalizer creates an EventNormalizer that routes RuntimeEvents to sink.
// clusterID is injected into every emitted RuntimeEvent.
func NewEventNormalizer(clusterID string, sink EventSink) *EventNormalizer {
	return &EventNormalizer{clusterID: clusterID, sink: sink}
}

// WithReporter attaches a metrics.Reporter to the EventNormalizer.
// When attached, events_produced_total is incremented for every emitted
// RuntimeEvent. Returns n for chaining.
func (n *EventNormalizer) WithReporter(r metrics.Reporter) *EventNormalizer {
	n.reporter = r
	return n
}

// safeReporter returns the reporter, falling back to NopReporter when nil.
func (n *EventNormalizer) safeReporter() metrics.Reporter {
	if n.reporter != nil {
		return n.reporter
	}
	return metrics.NopReporter{}
}

// OnAdd implements informer.ResourceHandler.
// Always emits a RuntimeEvent.  Snapshot=true when isInInitialList=true.
// Increments events_produced_total.
func (n *EventNormalizer) OnAdd(gvr schema.GroupVersionResource, obj *unstructured.Unstructured, isInInitialList bool) {
	evt := n.normalize(gvr, obj)
	if evt == nil {
		return
	}
	evt.Snapshot = isInInitialList
	n.sink.PushEvent(*evt)
	n.safeReporter().EventProduced()
}

// OnUpdate implements informer.ResourceHandler.
// Emits a RuntimeEvent whenever the resourceVersion changes.
// Same-RV calls (informer resync no-ops) are suppressed.
// Count bumps and other field changes are always forwarded; the backend upserts
// by IdempotencyKey so duplicates are safe.
// Increments events_produced_total when the gate passes.
func (n *EventNormalizer) OnUpdate(gvr schema.GroupVersionResource, oldObj, newObj *unstructured.Unstructured) {
	// Suppress resync no-ops: same resourceVersion means nothing really changed.
	if oldObj.GetResourceVersion() == newObj.GetResourceVersion() {
		return
	}
	evt := n.normalize(gvr, newObj)
	if evt == nil {
		return
	}
	n.sink.PushEvent(*evt)
	n.safeReporter().EventProduced()
}

// OnDelete implements informer.ResourceHandler.
// No-op: Kubernetes Events expire via API-server TTL, not meaningful deletion.
func (n *EventNormalizer) OnDelete(_ schema.GroupVersionResource, _ *unstructured.Unstructured) {}

// normalize dispatches to the appropriate schema normalizer based on gvr.
// Returns nil when gvr is not an event GVR (the caller silently ignores nil).
func (n *EventNormalizer) normalize(gvr schema.GroupVersionResource, obj *unstructured.Unstructured) *RuntimeEvent {
	switch gvr {
	case coreEventGVR:
		return n.normalizeCoreEvent(obj)
	case structuredEventGVR:
		return n.normalizeStructuredEvent(obj)
	default:
		return nil
	}
}

// normalizeCoreEvent maps a core/v1 Event (the legacy API) to RuntimeEvent.
//
// Field mapping:
//
//	metadata.uid              → IdempotencyKey
//	involvedObject.*          → InvolvedObjectRef
//	reason                    → Reason
//	message                   → Message
//	type                      → Type / Severity
//	count                     → Count (default 1 when absent)
//	firstTimestamp            → FirstTimestamp
//	lastTimestamp / eventTime → LastTimestamp / Timestamp
//	source.component          → ReportingComponent
func (n *EventNormalizer) normalizeCoreEvent(obj *unstructured.Unstructured) *RuntimeEvent {
	raw := obj.Object
	uid := string(obj.GetUID())

	invRef := ObjectRef{
		Kind:       stringField(raw, "involvedObject", "kind"),
		Namespace:  stringField(raw, "involvedObject", "namespace"),
		Name:       stringField(raw, "involvedObject", "name"),
		UID:        stringField(raw, "involvedObject", "uid"),
		APIVersion: stringField(raw, "involvedObject", "apiVersion"),
	}

	reason := stringField(raw, "reason")
	message := stringField(raw, "message")
	evtType := stringField(raw, "type")

	count, _ := nestedInt64(raw, "count")
	if count == 0 {
		count = 1
	}

	firstTS := parseKubeTime(stringField(raw, "firstTimestamp"))
	lastTS := parseKubeTime(stringField(raw, "lastTimestamp"))

	// eventTime takes precedence over lastTimestamp as the primary timestamp.
	ts := lastTS
	if et := parseKubeTime(stringField(raw, "eventTime")); !et.IsZero() {
		ts = et
	}
	if ts.IsZero() {
		ts = time.Now().UTC()
	}

	return &RuntimeEvent{
		RecordType:         "event",
		IdempotencyKey:     uid,
		ClusterID:          n.clusterID,
		Timestamp:          ts,
		ObservedAt:         time.Now().UTC(),
		InvolvedObjectRef:  invRef,
		Reason:             reason,
		Message:            message,
		Type:               evtType,
		Severity:           severityFromType(evtType),
		Count:              count,
		FirstTimestamp:     firstTS,
		LastTimestamp:      lastTS,
		ReportingComponent: stringField(raw, "source", "component"),
	}
}

// normalizeStructuredEvent maps an events.k8s.io/v1 Event to RuntimeEvent.
//
// Field mapping:
//
//	metadata.uid                                     → IdempotencyKey
//	regarding.*                                      → InvolvedObjectRef
//	reason                                           → Reason
//	note                                             → Message
//	type                                             → Type / Severity
//	series.count (or deprecatedCount)               → Count (default 1 when absent)
//	eventTime                                        → Timestamp (primary)
//	series.lastObservedTime (or deprecatedLastTimestamp) → LastTimestamp
//	deprecatedFirstTimestamp                         → FirstTimestamp
//	reportingController                              → ReportingComponent
func (n *EventNormalizer) normalizeStructuredEvent(obj *unstructured.Unstructured) *RuntimeEvent {
	raw := obj.Object
	uid := string(obj.GetUID())

	// regarding is the events.k8s.io/v1 equivalent of involvedObject.
	invRef := ObjectRef{
		Kind:       stringField(raw, "regarding", "kind"),
		Namespace:  stringField(raw, "regarding", "namespace"),
		Name:       stringField(raw, "regarding", "name"),
		UID:        stringField(raw, "regarding", "uid"),
		APIVersion: stringField(raw, "regarding", "apiVersion"),
	}

	reason := stringField(raw, "reason")
	note := stringField(raw, "note") // equivalent to .message in core/v1
	evtType := stringField(raw, "type")

	// Count: series.count takes precedence over deprecatedCount.
	count, hasSeries := nestedInt64(raw, "series", "count")
	if !hasSeries || count == 0 {
		dc, _ := nestedInt64(raw, "deprecatedCount")
		if dc > 0 {
			count = dc
		}
	}
	if count == 0 {
		count = 1
	}

	// Timestamps.
	firstTS := parseKubeTime(stringField(raw, "deprecatedFirstTimestamp"))

	// lastTimestamp: series.lastObservedTime > deprecatedLastTimestamp.
	lastTS := parseKubeTime(stringField(raw, "series", "lastObservedTime"))
	if lastTS.IsZero() {
		lastTS = parseKubeTime(stringField(raw, "deprecatedLastTimestamp"))
	}

	// Primary timestamp: eventTime is mandatory in events.k8s.io/v1.
	ts := parseKubeTime(stringField(raw, "eventTime"))
	if ts.IsZero() {
		ts = lastTS
	}
	if ts.IsZero() {
		ts = time.Now().UTC()
	}

	return &RuntimeEvent{
		RecordType:         "event",
		IdempotencyKey:     uid,
		ClusterID:          n.clusterID,
		Timestamp:          ts,
		ObservedAt:         time.Now().UTC(),
		InvolvedObjectRef:  invRef,
		Reason:             reason,
		Message:            note,
		Type:               evtType,
		Severity:           severityFromType(evtType),
		Count:              count,
		FirstTimestamp:     firstTS,
		LastTimestamp:      lastTS,
		ReportingComponent: stringField(raw, "reportingController"),
	}
}

// ─────────────────────────── helpers ─────────────────────────────────────────

// severityFromType maps the Kubernetes Event .type field ("Normal" / "Warning")
// to the backend severity enum ("INFO" / "WARN").
func severityFromType(evtType string) string {
	if evtType == "Warning" {
		return "WARN"
	}
	return "INFO"
}

// stringField is a convenience wrapper around unstructured.NestedString that
// returns the empty string (rather than a bool/error) when the field is absent
// or the path does not point to a string.
func stringField(obj map[string]interface{}, path ...string) string {
	s, _, _ := unstructured.NestedString(obj, path...)
	return s
}

// parseKubeTime parses a Kubernetes timestamp string.
// It tries RFC3339Nano first (for MicroTime fields such as eventTime and
// series.lastObservedTime), then falls back to RFC3339 (for Time fields such
// as firstTimestamp and lastTimestamp).  Returns the zero time when s is empty
// or cannot be parsed with either format.
func parseKubeTime(s string) time.Time {
	if s == "" {
		return time.Time{}
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t
	}
	return time.Time{}
}
