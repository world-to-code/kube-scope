package normalizer

import (
	"sync"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
)

// ─────────────────────────── test sink ───────────────────────────────────────

// capturingEventSink collects emitted RuntimeEvents for assertion.
// Safe for concurrent use.
type capturingEventSink struct {
	mu  sync.Mutex
	got []RuntimeEvent
}

func (s *capturingEventSink) PushEvent(evt RuntimeEvent) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.got = append(s.got, evt)
}

func (s *capturingEventSink) drain() []RuntimeEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.got
	s.got = nil
	return out
}

func (s *capturingEventSink) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.got)
}

// newEventNorm creates a fresh EventNormalizer + capturingEventSink pair.
func newEventNorm() (*EventNormalizer, *capturingEventSink) {
	sink := &capturingEventSink{}
	return NewEventNormalizer("test-cluster", sink), sink
}

// ─────────────────────── object builder helpers ───────────────────────────────

// makeCoreEvent creates a minimal core/v1 Event unstructured object with the
// given namespace, name, and event UID (overrides the default uid-<name> set
// by makeObj).
func makeCoreEvent(ns, name, evtUID string) *unstructured.Unstructured {
	obj := makeObj("v1", "Event", ns, name)
	obj.SetUID(types.UID(evtUID))
	return obj
}

// makeCoreEventFull returns a core/v1 Event with all common fields populated.
func makeCoreEventFull() *unstructured.Unstructured {
	obj := makeCoreEvent("default", "my-event-core", "core-uid-abc")
	obj.Object["involvedObject"] = map[string]interface{}{
		"kind":       "Pod",
		"namespace":  "default",
		"name":       "my-pod",
		"uid":        "pod-uid-xyz",
		"apiVersion": "v1",
	}
	obj.Object["reason"] = "CrashLoopBackOff"
	obj.Object["message"] = "back-off 5m0s restarting failed container"
	obj.Object["type"] = "Warning"
	obj.Object["count"] = int64(7)
	obj.Object["firstTimestamp"] = "2024-01-01T09:00:00Z"
	obj.Object["lastTimestamp"] = "2024-01-01T09:35:00Z"
	obj.Object["source"] = map[string]interface{}{
		"component": "kubelet",
		"host":      "worker-1",
	}
	return obj
}

// makeStructuredEvent creates a minimal events.k8s.io/v1 Event.
func makeStructuredEvent(ns, name, evtUID string) *unstructured.Unstructured {
	obj := makeObj("events.k8s.io/v1", "Event", ns, name)
	obj.SetUID(types.UID(evtUID))
	return obj
}

// makeStructuredEventFull returns an events.k8s.io/v1 Event with all common fields.
func makeStructuredEventFull() *unstructured.Unstructured {
	obj := makeStructuredEvent("default", "my-event-structured", "structured-uid-def")
	obj.Object["regarding"] = map[string]interface{}{
		"kind":       "Pod",
		"namespace":  "default",
		"name":       "my-pod",
		"uid":        "pod-uid-xyz",
		"apiVersion": "v1",
	}
	obj.Object["reason"] = "OOMKilled"
	obj.Object["note"] = "Container my-container was OOM killed"
	obj.Object["type"] = "Warning"
	obj.Object["eventTime"] = "2024-01-01T10:00:00.000000Z"
	obj.Object["series"] = map[string]interface{}{
		"count":            int64(3),
		"lastObservedTime": "2024-01-01T10:30:00.000000Z",
	}
	obj.Object["deprecatedFirstTimestamp"] = "2024-01-01T10:00:00Z"
	obj.Object["reportingController"] = "kubelet"
	return obj
}

// ─────────────────────────── field mapping tests ──────────────────────────────

// eventFieldMappingTest is the common structure for field-mapping test cases.
type eventFieldMappingTest struct {
	name  string
	gvr   schema.GroupVersionResource
	obj   *unstructured.Unstructured
	check func(t *testing.T, evt RuntimeEvent)
}

// TestEventNormalizer_FieldMapping is the primary table-driven test for both
// Event API schemas.  Each sub-test exercises a distinct field-mapping concern.
func TestEventNormalizer_FieldMapping(t *testing.T) {
	tests := []eventFieldMappingTest{

		// ── core/v1 Event — complete field mapping ─────────────────────────────
		{
			name: "CoreV1_AllFields",
			gvr:  coreEventGVR,
			obj:  makeCoreEventFull(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()

				if evt.RecordType != "event" {
					t.Errorf("RecordType: want %q, got %q", "event", evt.RecordType)
				}
				if evt.IdempotencyKey != "core-uid-abc" {
					t.Errorf("IdempotencyKey: want %q, got %q", "core-uid-abc", evt.IdempotencyKey)
				}
				if evt.ClusterID != "test-cluster" {
					t.Errorf("ClusterID: want %q, got %q", "test-cluster", evt.ClusterID)
				}

				// involvedObject → InvolvedObjectRef
				ref := evt.InvolvedObjectRef
				if ref.Kind != "Pod" {
					t.Errorf("InvolvedObjectRef.Kind: want Pod, got %q", ref.Kind)
				}
				if ref.Namespace != "default" {
					t.Errorf("InvolvedObjectRef.Namespace: want default, got %q", ref.Namespace)
				}
				if ref.Name != "my-pod" {
					t.Errorf("InvolvedObjectRef.Name: want my-pod, got %q", ref.Name)
				}
				if ref.UID != "pod-uid-xyz" {
					t.Errorf("InvolvedObjectRef.UID: want pod-uid-xyz, got %q", ref.UID)
				}
				if ref.APIVersion != "v1" {
					t.Errorf("InvolvedObjectRef.APIVersion: want v1, got %q", ref.APIVersion)
				}

				if evt.Reason != "CrashLoopBackOff" {
					t.Errorf("Reason: want CrashLoopBackOff, got %q", evt.Reason)
				}
				if evt.Message != "back-off 5m0s restarting failed container" {
					t.Errorf("Message: want ..., got %q", evt.Message)
				}
				if evt.Type != "Warning" {
					t.Errorf("Type: want Warning, got %q", evt.Type)
				}
				if evt.Severity != "WARN" {
					t.Errorf("Severity: want WARN, got %q", evt.Severity)
				}
				if evt.Count != 7 {
					t.Errorf("Count: want 7, got %d", evt.Count)
				}
				if evt.ReportingComponent != "kubelet" {
					t.Errorf("ReportingComponent: want kubelet, got %q", evt.ReportingComponent)
				}

				wantFirst, _ := time.Parse(time.RFC3339, "2024-01-01T09:00:00Z")
				wantLast, _ := time.Parse(time.RFC3339, "2024-01-01T09:35:00Z")
				if !evt.FirstTimestamp.Equal(wantFirst) {
					t.Errorf("FirstTimestamp: want %v, got %v", wantFirst, evt.FirstTimestamp)
				}
				if !evt.LastTimestamp.Equal(wantLast) {
					t.Errorf("LastTimestamp: want %v, got %v", wantLast, evt.LastTimestamp)
				}
				// No eventTime set → Timestamp should equal lastTimestamp.
				if !evt.Timestamp.Equal(wantLast) {
					t.Errorf("Timestamp (no eventTime): want lastTimestamp %v, got %v", wantLast, evt.Timestamp)
				}
			},
		},

		// ── core/v1 Event — eventTime takes precedence over lastTimestamp ──────
		{
			name: "CoreV1_EventTimePrecedence",
			gvr:  coreEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeCoreEvent("default", "et-evt", "uid-et")
				obj.Object["involvedObject"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Normal"
				obj.Object["lastTimestamp"] = "2024-01-01T09:00:00Z"
				obj.Object["eventTime"] = "2024-01-01T09:05:00.123456Z"
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				wantET, _ := time.Parse(time.RFC3339Nano, "2024-01-01T09:05:00.123456Z")
				if !evt.Timestamp.Equal(wantET) {
					t.Errorf("Timestamp: eventTime should take precedence, want %v, got %v", wantET, evt.Timestamp)
				}
			},
		},

		// ── core/v1 Event — Warning type → WARN severity ──────────────────────
		{
			name: "CoreV1_WarningSeverity",
			gvr:  coreEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeCoreEvent("default", "warn-evt", "uid-warn")
				obj.Object["involvedObject"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Warning"
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				if evt.Severity != "WARN" {
					t.Errorf("Severity: want WARN for Warning type, got %q", evt.Severity)
				}
			},
		},

		// ── core/v1 Event — Normal type → INFO severity ───────────────────────
		{
			name: "CoreV1_NormalInfoSeverity",
			gvr:  coreEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeCoreEvent("default", "normal-evt", "uid-normal")
				obj.Object["involvedObject"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Normal"
				obj.Object["reason"] = "Pulling"
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				if evt.Severity != "INFO" {
					t.Errorf("Severity: want INFO for Normal type, got %q", evt.Severity)
				}
			},
		},

		// ── core/v1 Event — count defaults to 1 when absent ───────────────────
		{
			name: "CoreV1_CountDefaultsToOne",
			gvr:  coreEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeCoreEvent("default", "no-count-evt", "uid-nc")
				obj.Object["involvedObject"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Normal"
				// No "count" field set
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				if evt.Count != 1 {
					t.Errorf("Count: want 1 (default when absent), got %d", evt.Count)
				}
			},
		},

		// ── core/v1 Event — source.component → ReportingComponent ─────────────
		{
			name: "CoreV1_SourceComponent",
			gvr:  coreEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeCoreEvent("default", "src-evt", "uid-src")
				obj.Object["involvedObject"] = map[string]interface{}{
					"kind": "Node", "name": "worker-1", "uid": "uid-n1",
				}
				obj.Object["type"] = "Normal"
				obj.Object["source"] = map[string]interface{}{
					"component": "node-controller",
					"host":      "master-0",
				}
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				if evt.ReportingComponent != "node-controller" {
					t.Errorf("ReportingComponent (from source.component): want node-controller, got %q", evt.ReportingComponent)
				}
			},
		},

		// ── events.k8s.io/v1 Event — complete field mapping ───────────────────
		{
			name: "StructuredV1_AllFields",
			gvr:  structuredEventGVR,
			obj:  makeStructuredEventFull(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()

				if evt.RecordType != "event" {
					t.Errorf("RecordType: want %q, got %q", "event", evt.RecordType)
				}
				if evt.IdempotencyKey != "structured-uid-def" {
					t.Errorf("IdempotencyKey: want %q, got %q", "structured-uid-def", evt.IdempotencyKey)
				}
				if evt.ClusterID != "test-cluster" {
					t.Errorf("ClusterID: want %q, got %q", "test-cluster", evt.ClusterID)
				}

				// regarding → InvolvedObjectRef
				ref := evt.InvolvedObjectRef
				if ref.Kind != "Pod" {
					t.Errorf("InvolvedObjectRef.Kind: want Pod, got %q", ref.Kind)
				}
				if ref.Namespace != "default" {
					t.Errorf("InvolvedObjectRef.Namespace: want default, got %q", ref.Namespace)
				}
				if ref.Name != "my-pod" {
					t.Errorf("InvolvedObjectRef.Name: want my-pod, got %q", ref.Name)
				}
				if ref.UID != "pod-uid-xyz" {
					t.Errorf("InvolvedObjectRef.UID: want pod-uid-xyz, got %q", ref.UID)
				}

				// note → Message
				if evt.Reason != "OOMKilled" {
					t.Errorf("Reason: want OOMKilled, got %q", evt.Reason)
				}
				if evt.Message != "Container my-container was OOM killed" {
					t.Errorf("Message (from note): want ..., got %q", evt.Message)
				}
				if evt.Type != "Warning" {
					t.Errorf("Type: want Warning, got %q", evt.Type)
				}
				if evt.Severity != "WARN" {
					t.Errorf("Severity: want WARN, got %q", evt.Severity)
				}

				// series.count → Count
				if evt.Count != 3 {
					t.Errorf("Count (from series.count): want 3, got %d", evt.Count)
				}

				// reportingController → ReportingComponent
				if evt.ReportingComponent != "kubelet" {
					t.Errorf("ReportingComponent: want kubelet, got %q", evt.ReportingComponent)
				}

				// eventTime → Timestamp
				wantTS, _ := time.Parse(time.RFC3339Nano, "2024-01-01T10:00:00.000000Z")
				if !evt.Timestamp.Equal(wantTS) {
					t.Errorf("Timestamp (from eventTime): want %v, got %v", wantTS, evt.Timestamp)
				}

				// series.lastObservedTime → LastTimestamp
				wantLast, _ := time.Parse(time.RFC3339Nano, "2024-01-01T10:30:00.000000Z")
				if !evt.LastTimestamp.Equal(wantLast) {
					t.Errorf("LastTimestamp (from series.lastObservedTime): want %v, got %v", wantLast, evt.LastTimestamp)
				}

				// deprecatedFirstTimestamp → FirstTimestamp
				wantFirst, _ := time.Parse(time.RFC3339, "2024-01-01T10:00:00Z")
				if !evt.FirstTimestamp.Equal(wantFirst) {
					t.Errorf("FirstTimestamp (from deprecatedFirstTimestamp): want %v, got %v", wantFirst, evt.FirstTimestamp)
				}
			},
		},

		// ── events.k8s.io/v1 — deprecatedCount used when series is absent ─────
		{
			name: "StructuredV1_DeprecatedCountFallback",
			gvr:  structuredEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeStructuredEvent("default", "dep-count-evt", "uid-dep")
				obj.Object["regarding"] = map[string]interface{}{
					"kind": "Deployment", "namespace": "default",
					"name": "my-dep", "uid": "dep-uid",
				}
				obj.Object["type"] = "Normal"
				obj.Object["reason"] = "ScalingReplicaSet"
				obj.Object["note"] = "Scaled up replica set"
				obj.Object["eventTime"] = "2024-01-01T11:00:00.000000Z"
				obj.Object["deprecatedCount"] = int64(10)
				// No "series" key
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				if evt.Count != 10 {
					t.Errorf("Count (from deprecatedCount): want 10, got %d", evt.Count)
				}
				if evt.InvolvedObjectRef.Kind != "Deployment" {
					t.Errorf("InvolvedObjectRef.Kind: want Deployment, got %q", evt.InvolvedObjectRef.Kind)
				}
				if evt.Message != "Scaled up replica set" {
					t.Errorf("Message (from note): want ..., got %q", evt.Message)
				}
			},
		},

		// ── events.k8s.io/v1 — series.count overrides deprecatedCount ─────────
		{
			name: "StructuredV1_SeriesCountOverridesDeprecated",
			gvr:  structuredEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeStructuredEvent("default", "series-evt", "uid-series")
				obj.Object["regarding"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Warning"
				obj.Object["reason"] = "BackOff"
				obj.Object["eventTime"] = "2024-01-01T09:00:00.000000Z"
				obj.Object["series"] = map[string]interface{}{
					"count": int64(8),
				}
				obj.Object["deprecatedCount"] = int64(3) // must be ignored
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				if evt.Count != 8 {
					t.Errorf("Count: want 8 (series.count), got %d — deprecatedCount must not take precedence", evt.Count)
				}
			},
		},

		// ── events.k8s.io/v1 — deprecatedLastTimestamp fallback ───────────────
		{
			name: "StructuredV1_DeprecatedLastTimestamp",
			gvr:  structuredEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeStructuredEvent("default", "dep-ts-evt", "uid-dep-ts")
				obj.Object["regarding"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Normal"
				obj.Object["eventTime"] = "2024-01-01T12:00:00.000000Z"
				obj.Object["deprecatedLastTimestamp"] = "2024-01-01T12:05:00Z"
				// No "series" key
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				wantLast, _ := time.Parse(time.RFC3339, "2024-01-01T12:05:00Z")
				if !evt.LastTimestamp.Equal(wantLast) {
					t.Errorf("LastTimestamp (from deprecatedLastTimestamp): want %v, got %v", wantLast, evt.LastTimestamp)
				}
			},
		},

		// ── events.k8s.io/v1 — Normal type → INFO severity ───────────────────
		{
			name: "StructuredV1_NormalInfoSeverity",
			gvr:  structuredEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeStructuredEvent("default", "normal-s-evt", "uid-ns")
				obj.Object["regarding"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Normal"
				obj.Object["reason"] = "Pulled"
				obj.Object["eventTime"] = "2024-01-01T13:00:00.000000Z"
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				if evt.Severity != "INFO" {
					t.Errorf("Severity: want INFO for Normal type, got %q", evt.Severity)
				}
			},
		},

		// ── events.k8s.io/v1 — count defaults to 1 when neither series nor deprecated ─
		{
			name: "StructuredV1_CountDefaultsToOne",
			gvr:  structuredEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeStructuredEvent("default", "no-count-s-evt", "uid-nc-s")
				obj.Object["regarding"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Normal"
				obj.Object["eventTime"] = "2024-01-01T14:00:00.000000Z"
				// Neither "series" nor "deprecatedCount" set
				return obj
			}(),
			check: func(t *testing.T, evt RuntimeEvent) {
				t.Helper()
				if evt.Count != 1 {
					t.Errorf("Count: want 1 (default when absent), got %d", evt.Count)
				}
			},
		},
	}

	for _, tc := range tests {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			n, sink := newEventNorm()
			n.OnAdd(tc.gvr, tc.obj, false)
			got := sink.drain()
			if len(got) != 1 {
				t.Fatalf("expected 1 RuntimeEvent, got %d", len(got))
			}
			tc.check(t, got[0])
		})
	}
}

// ──────────────────── upsert-key stability tests ──────────────────────────────

// TestEventNormalizer_UpsertKeyStability verifies that the IdempotencyKey is
// stable across OnUpdate calls (count bumps, field changes).
//
// The key must equal the event's metadata.uid in every emission, so the backend
// can safely upsert all observations for the same Event object.
func TestEventNormalizer_UpsertKeyStability(t *testing.T) {
	n, sink := newEventNorm()

	// Build a core/v1 Event.
	v1obj := makeCoreEvent("default", "stable-key-evt", "stable-uid-999")
	v1obj.Object["involvedObject"] = map[string]interface{}{
		"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
	}
	v1obj.Object["type"] = "Warning"
	v1obj.Object["reason"] = "BackOff"
	v1obj.Object["count"] = int64(1)

	// Bumped version: same UID, higher RV, higher count.
	v2obj := v1obj.DeepCopy()
	v2obj.SetResourceVersion("2")
	v2obj.Object["count"] = int64(5)

	n.OnAdd(coreEventGVR, v1obj, false)
	n.OnUpdate(coreEventGVR, v1obj, v2obj)

	got := sink.drain()
	if len(got) != 2 {
		t.Fatalf("expected 2 emissions (OnAdd + OnUpdate count bump), got %d", len(got))
	}

	key0 := got[0].IdempotencyKey
	key1 := got[1].IdempotencyKey

	if key0 != "stable-uid-999" {
		t.Errorf("OnAdd IdempotencyKey: want %q, got %q", "stable-uid-999", key0)
	}
	if key0 != key1 {
		t.Errorf("IdempotencyKey changed across OnUpdate: %q → %q (must remain stable)", key0, key1)
	}

	// Verify the bumped count is reflected.
	if got[1].Count != 5 {
		t.Errorf("post-bump Count: want 5, got %d", got[1].Count)
	}
}

// ──────────────────── deduplication across both API variants ──────────────────

// TestEventNormalizer_DeduplicationBothAPIs is the critical deduplication test.
//
// A Kubernetes Event object is served by BOTH the core/v1 and the
// events.k8s.io/v1 API endpoints with the same metadata.uid.  When both
// informers fire for the same event, the EventNormalizer must produce the
// same IdempotencyKey from both observations so the backend performs an
// idempotent upsert rather than creating a duplicate row.
func TestEventNormalizer_DeduplicationBothAPIs(t *testing.T) {
	n, sink := newEventNorm()

	const sharedUID = "shared-event-uid-abc123"

	// Same Kubernetes Event seen via core/v1.
	coreObj := makeCoreEvent("default", "shared-event", sharedUID)
	coreObj.Object["involvedObject"] = map[string]interface{}{
		"kind": "Pod", "namespace": "default",
		"name": "target-pod", "uid": "pod-uid-shared",
	}
	coreObj.Object["reason"] = "BackOff"
	coreObj.Object["type"] = "Warning"
	coreObj.Object["count"] = int64(3)

	// Same Kubernetes Event seen via events.k8s.io/v1.
	structObj := makeStructuredEvent("default", "shared-event", sharedUID)
	structObj.Object["regarding"] = map[string]interface{}{
		"kind": "Pod", "namespace": "default",
		"name": "target-pod", "uid": "pod-uid-shared",
	}
	structObj.Object["reason"] = "BackOff"
	structObj.Object["type"] = "Warning"
	structObj.Object["deprecatedCount"] = int64(3)
	structObj.Object["eventTime"] = "2024-01-01T09:00:00.000000Z"

	n.OnAdd(coreEventGVR, coreObj, false)
	n.OnAdd(structuredEventGVR, structObj, false)

	got := sink.drain()
	if len(got) != 2 {
		t.Fatalf("expected 2 emissions (one per API variant), got %d", len(got))
	}

	coreKey := got[0].IdempotencyKey
	structKey := got[1].IdempotencyKey

	if coreKey != sharedUID {
		t.Errorf("core/v1 IdempotencyKey: want %q, got %q", sharedUID, coreKey)
	}
	if structKey != sharedUID {
		t.Errorf("events.k8s.io/v1 IdempotencyKey: want %q, got %q", sharedUID, structKey)
	}
	if coreKey != structKey {
		t.Errorf("IdempotencyKey mismatch between API variants: %q ≠ %q — backend would create a duplicate", coreKey, structKey)
	}
}

// ─────────────────────── resync suppression tests ─────────────────────────────

// TestEventNormalizer_ResyncSuppressed verifies that same-RV OnUpdate calls
// (informer resync no-ops) do not produce any RuntimeEvent emissions, while
// different-RV updates do emit.
func TestEventNormalizer_ResyncSuppressed(t *testing.T) {
	tests := []struct {
		name string
		gvr  schema.GroupVersionResource
		obj  *unstructured.Unstructured
	}{
		{
			name: "CoreV1",
			gvr:  coreEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeCoreEvent("default", "resync-evt-core", "uid-resync-core")
				obj.Object["involvedObject"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Normal"
				return obj
			}(),
		},
		{
			name: "StructuredV1",
			gvr:  structuredEventGVR,
			obj: func() *unstructured.Unstructured {
				obj := makeStructuredEvent("default", "resync-evt-struct", "uid-resync-struct")
				obj.Object["regarding"] = map[string]interface{}{
					"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
				}
				obj.Object["type"] = "Normal"
				obj.Object["eventTime"] = "2024-01-01T09:00:00.000000Z"
				return obj
			}(),
		},
	}

	for _, tc := range tests {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			n, sink := newEventNorm()

			// Same RV = resync no-op → must not emit.
			n.OnUpdate(tc.gvr, tc.obj, tc.obj.DeepCopy())
			if c := sink.count(); c != 0 {
				t.Errorf("resync (same RV): expected 0 emissions, got %d", c)
			}

			// Different RV = real update → must emit once.
			updated := tc.obj.DeepCopy()
			updated.SetResourceVersion("2")
			n.OnUpdate(tc.gvr, tc.obj, updated)
			if c := sink.count(); c != 1 {
				t.Errorf("real update (different RV): expected 1 emission, got %d", c)
			}
		})
	}
}

// ──────────────────────── snapshot flag propagation ──────────────────────────

// TestEventNormalizer_SnapshotFlag verifies that the Snapshot field on the
// emitted RuntimeEvent correctly reflects the isInInitialList parameter.
func TestEventNormalizer_SnapshotFlag(t *testing.T) {
	n, sink := newEventNorm()

	obj := makeCoreEvent("default", "snap-evt", "uid-snap")
	obj.Object["involvedObject"] = map[string]interface{}{
		"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
	}
	obj.Object["type"] = "Normal"

	// Incremental add — must not be a snapshot.
	n.OnAdd(coreEventGVR, obj, false)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("expected 1 event, got %d", len(got))
	}
	if got[0].Snapshot {
		t.Error("Snapshot should be false for incremental add (isInInitialList=false)")
	}

	// Startup snapshot add — must be a snapshot.
	n.OnAdd(coreEventGVR, obj, true)
	got = sink.drain()
	if len(got) != 1 {
		t.Fatalf("expected 1 event, got %d", len(got))
	}
	if !got[0].Snapshot {
		t.Error("Snapshot should be true for startup snapshot add (isInInitialList=true)")
	}
}

// ────────────────────────── OnDelete is no-op ────────────────────────────────

// TestEventNormalizer_OnDelete_IsNoop verifies that OnDelete never emits a
// RuntimeEvent.  Kubernetes Events expire via API-server TTL (--event-ttl,
// default 1h), so their "deletion" is not a meaningful signal.
func TestEventNormalizer_OnDelete_IsNoop(t *testing.T) {
	n, sink := newEventNorm()

	coreObj := makeCoreEvent("default", "del-evt", "uid-del")
	coreObj.Object["involvedObject"] = map[string]interface{}{
		"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
	}

	n.OnDelete(coreEventGVR, coreObj)
	if c := sink.count(); c != 0 {
		t.Errorf("OnDelete(core/v1): expected 0 emissions, got %d", c)
	}

	structObj := makeStructuredEvent("default", "del-s-evt", "uid-del-s")
	structObj.Object["regarding"] = map[string]interface{}{
		"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
	}
	n.OnDelete(structuredEventGVR, structObj)
	if c := sink.count(); c != 0 {
		t.Errorf("OnDelete(events.k8s.io/v1): expected 0 emissions, got %d", c)
	}
}

// ────────────────── non-event GVR forwarded by mistake is silently ignored ────

// TestEventNormalizer_NonEventGVR_IsNoop verifies that the EventNormalizer
// silently ignores calls for non-event GVRs (safety valve when the same handler
// instance is registered for all GVRs including resource types).
func TestEventNormalizer_NonEventGVR_IsNoop(t *testing.T) {
	n, sink := newEventNorm()

	podGVR := schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	obj := makeObj("v1", "Pod", "default", "my-pod")

	n.OnAdd(podGVR, obj, false)
	if c := sink.count(); c != 0 {
		t.Errorf("non-event GVR OnAdd: expected 0 emissions, got %d", c)
	}

	n.OnUpdate(podGVR, obj, obj.DeepCopy())
	if c := sink.count(); c != 0 {
		t.Errorf("non-event GVR OnUpdate: expected 0 emissions, got %d", c)
	}

	n.OnDelete(podGVR, obj)
	if c := sink.count(); c != 0 {
		t.Errorf("non-event GVR OnDelete: expected 0 emissions, got %d", c)
	}
}

// ─────────────────────── count bump triggers OnUpdate emission ─────────────────

// TestEventNormalizer_CountBump_TriggersEmission verifies that a core/v1 Event
// count increment (recurring event) produces a RuntimeEvent emission from
// OnUpdate, and the emitted event carries the updated count.
func TestEventNormalizer_CountBump_TriggersEmission(t *testing.T) {
	n, sink := newEventNorm()

	obj := makeCoreEvent("default", "count-evt", "uid-count")
	obj.Object["involvedObject"] = map[string]interface{}{
		"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
	}
	obj.Object["type"] = "Warning"
	obj.Object["reason"] = "BackOff"
	obj.Object["count"] = int64(1)

	// Bump: same UID, higher RV, higher count.
	bumped := obj.DeepCopy()
	bumped.SetResourceVersion("2")
	bumped.Object["count"] = int64(5)

	n.OnUpdate(coreEventGVR, obj, bumped)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("count bump: expected 1 emission, got %d", len(got))
	}
	if got[0].Count != 5 {
		t.Errorf("Count after bump: want 5, got %d", got[0].Count)
	}
	if got[0].Reason != "BackOff" {
		t.Errorf("Reason: want BackOff, got %q", got[0].Reason)
	}
}

// ──────────────────── structured event count bump (series) ───────────────────

// TestEventNormalizer_StructuredV1_SeriesCountBump verifies that an
// events.k8s.io/v1 series.count increment triggers a RuntimeEvent emission
// with the updated count and updated LastTimestamp.
func TestEventNormalizer_StructuredV1_SeriesCountBump(t *testing.T) {
	n, sink := newEventNorm()

	obj := makeStructuredEvent("default", "series-bump-evt", "uid-series-bump")
	obj.Object["regarding"] = map[string]interface{}{
		"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
	}
	obj.Object["type"] = "Warning"
	obj.Object["reason"] = "OOMKilled"
	obj.Object["eventTime"] = "2024-01-01T10:00:00.000000Z"
	obj.Object["series"] = map[string]interface{}{
		"count": int64(2),
	}

	bumped := obj.DeepCopy()
	bumped.SetResourceVersion("2")
	bumped.Object["series"] = map[string]interface{}{
		"count":            int64(7),
		"lastObservedTime": "2024-01-01T10:45:00.000000Z",
	}

	n.OnUpdate(structuredEventGVR, obj, bumped)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("series count bump: expected 1 emission, got %d", len(got))
	}
	if got[0].Count != 7 {
		t.Errorf("Count after series bump: want 7, got %d", got[0].Count)
	}
	wantLast, _ := time.Parse(time.RFC3339Nano, "2024-01-01T10:45:00.000000Z")
	if !got[0].LastTimestamp.Equal(wantLast) {
		t.Errorf("LastTimestamp: want %v, got %v", wantLast, got[0].LastTimestamp)
	}
}

// ─────────────────────── ObservedAt is always populated ──────────────────────

// TestEventNormalizer_ObservedAt_IsSet verifies that ObservedAt is non-zero on
// every emitted RuntimeEvent.
func TestEventNormalizer_ObservedAt_IsSet(t *testing.T) {
	n, sink := newEventNorm()

	obj := makeCoreEvent("default", "obs-at-evt", "uid-obs")
	obj.Object["involvedObject"] = map[string]interface{}{
		"kind": "Pod", "namespace": "default", "name": "p1", "uid": "uid-p1",
	}
	obj.Object["type"] = "Normal"

	n.OnAdd(coreEventGVR, obj, false)
	got := sink.drain()
	if len(got) != 1 {
		t.Fatalf("expected 1 event, got %d", len(got))
	}
	if got[0].ObservedAt.IsZero() {
		t.Error("ObservedAt must not be zero")
	}
}

// ─────────────── compile-time interface check (documentation) ─────────────────

// TestEventNormalizer_ImplementsResourceHandler documents that EventNormalizer
// satisfies the informer.ResourceHandler interface.
// The compile-time guarantee is the var _ check in event.go.
func TestEventNormalizer_ImplementsResourceHandler(t *testing.T) {
	en := NewEventNormalizer("cluster", &capturingEventSink{})
	if en == nil {
		t.Fatal("NewEventNormalizer returned nil")
	}
	// If this package compiled, the informer.ResourceHandler contract is met.
}
