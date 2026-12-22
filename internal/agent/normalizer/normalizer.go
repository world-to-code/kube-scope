package normalizer

import (
	"bytes"
	"encoding/json"
	"reflect"
	"sort"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/agent/informer"
	"github.com/world-to-code/kube-scope/internal/agent/metrics"
	"github.com/world-to-code/kube-scope/internal/lens"
)

// maxStatusJSONBytes caps status_json at ~8 KB per observation (docs/early-design/AGENT.md §3).
// When exceeded, the byte slice is truncated and Truncated=true is set.
const maxStatusJSONBytes = 32 * 1024

// ObservationSink receives ResourceObservation records emitted by the Normalizer.
// Implementations must be safe for concurrent use from multiple informer goroutines.
type ObservationSink interface {
	Push(obs ResourceObservation)
}

// Normalizer converts informer callbacks for the 16 watched resource types
// into diff-gated ResourceObservation records.
//
// It implements informer.ResourceHandler and is safe for concurrent use.
//
// Emission rules (per docs/early-design/AGENT.md §2):
//   - OnAdd:    always emits (EventTypeCreated). Snapshot=true when isInInitialList.
//   - OnUpdate: emits (EventTypeUpdated) only when whitelisted fields differ,
//     or when ConfigMap values differ (rate limited; only key names are sent).
//     Suppresses: annotation/label churn, managedFields, resync no-ops.
//   - OnDelete: always emits (EventTypeDeleted).
//
// Security invariants:
//   - Secret .data/.stringData are never extracted (enforced in whitelist.go).
//   - ConfigMap .data values are never extracted; only key names are stored.
type Normalizer struct {
	clusterID string
	sink      ObservationSink
	reporter  metrics.Reporter

	valueChanges sync.Map // ConfigMap uid → *rate.Limiter
}

// Ensure Normalizer implements informer.ResourceHandler at compile time.
var _ informer.ResourceHandler = (*Normalizer)(nil)

// NewNormalizer creates a Normalizer that routes observations to sink.
// clusterID is injected into every emitted ResourceObservation.
func NewNormalizer(clusterID string, sink ObservationSink) *Normalizer {
	return &Normalizer{clusterID: clusterID, sink: sink}
}

// WithReporter attaches a metrics.Reporter to the Normalizer.
// When attached, observations_produced_total is incremented for every emitted
// ResourceObservation. Returns n for chaining.
func (n *Normalizer) WithReporter(r metrics.Reporter) *Normalizer {
	n.reporter = r
	return n
}

// safeReporter returns the reporter, falling back to NopReporter when nil.
func (n *Normalizer) safeReporter() metrics.Reporter {
	if n.reporter != nil {
		return n.reporter
	}
	return metrics.NopReporter{}
}

// OnAdd implements informer.ResourceHandler.
// Always emits a Created observation. Snapshot=true when this is part of the
// initial informer list (startup snapshot) — the backend uses this to
// reconcile resources deleted during an agent downtime.
// Increments observations_produced_total.
func (n *Normalizer) OnAdd(gvr schema.GroupVersionResource, obj *unstructured.Unstructured, isInInitialList bool) {
	obs := n.buildObservation(gvr, obj, EventTypeCreated, isInInitialList)
	n.sink.Push(obs)
	n.safeReporter().ObservationProduced()
}

// OnUpdate implements informer.ResourceHandler.
// Emits an Updated observation only when the whitelisted fields for the given
// GVR differ between oldObj and newObj. Identical resourceVersions (resync
// no-ops) are suppressed before the per-field comparison.
// Increments observations_produced_total when the gate passes.
func (n *Normalizer) OnUpdate(gvr schema.GroupVersionResource, oldObj, newObj *unstructured.Unstructured) {
	keys := changedConfigKeys(gvr, oldObj, newObj)
	if !n.hasWhitelistedChange(gvr, oldObj, newObj) && (len(keys) == 0 || !n.allowValueChange(string(newObj.GetUID()))) {
		return
	}
	obs := n.buildObservation(gvr, newObj, EventTypeUpdated, false)
	addChangedKeys(&obs, keys)
	n.sink.Push(obs)
	n.safeReporter().ObservationProduced()
}

// OnDelete implements informer.ResourceHandler.
// Always emits a Deleted observation so the backend can mark the resource gone.
// Increments observations_produced_total.
func (n *Normalizer) OnDelete(gvr schema.GroupVersionResource, obj *unstructured.Unstructured) {
	n.valueChanges.Delete(string(obj.GetUID()))
	obs := n.buildObservation(gvr, obj, EventTypeDeleted, false)
	n.sink.Push(obs)
	n.safeReporter().ObservationProduced()
}

// hasWhitelistedChange returns true when the diff-gate should pass
// (i.e. the observation should be emitted).
//
// The gate operates as follows:
//  1. If resourceVersions are equal → informer resync with no real change → suppress.
//  2. If no extractor is registered for gvr → unknown type → emit conservatively.
//  3. Extract whitelisted fields from both objects, serialise to JSON, compare bytes.
//     If different → emit. If same → suppress (annotation/label/managedFields churn).
func (n *Normalizer) hasWhitelistedChange(gvr schema.GroupVersionResource, oldObj, newObj *unstructured.Unstructured) bool {
	// Fast path: same resourceVersion means informer re-listed the same object.
	if oldObj.GetResourceVersion() == newObj.GetResourceVersion() {
		return false
	}

	extractor, ok := extractorFor(gvr)
	if !ok {
		// Unknown GVR — emit conservatively so we don't silently drop observations.
		return true
	}

	oldFields := extractAll(gvr, extractor, oldObj)
	newFields := extractAll(gvr, extractor, newObj)

	oldJSON, err1 := json.Marshal(oldFields)
	newJSON, err2 := json.Marshal(newFields)
	if err1 != nil || err2 != nil {
		// Serialisation failure — emit conservatively.
		return true
	}

	if !bytes.Equal(oldJSON, newJSON) {
		return true
	}
	if !reflect.DeepEqual(oldObj.GetLabels(), newObj.GetLabels()) {
		return true // 라벨은 선택자와 스케줄링에 쓰인다
	}
	// 수집 필드는 같아도 판정이 바뀌면 내보낸다: 판정은 수집하지 않는 필드도 본다
	// (지워지는 중인지, Deployment 의 세대).
	oldStatus, oldReason := computeDerivedStatus(gvr, oldObj)
	newStatus, newReason := computeDerivedStatus(gvr, newObj)
	return oldStatus != newStatus || oldReason != newReason
}

// buildObservation constructs a ResourceObservation from obj for the given
// eventType and snapshot flag.
func (n *Normalizer) buildObservation(
	gvr schema.GroupVersionResource,
	obj *unstructured.Unstructured,
	eventType EventType,
	snapshot bool,
) ResourceObservation {
	uid := string(obj.GetUID())
	rv := obj.GetResourceVersion()

	obs := ResourceObservation{
		ClusterID:       n.clusterID,
		UID:             uid,
		Kind:            kindFor(gvr, obj),
		Namespace:       obj.GetNamespace(),
		Name:            obj.GetName(),
		ResourceVersion: rv,
		ObservedAt:      time.Now().UTC(),
		EventType:       eventType,
		Snapshot:        snapshot,
		IdempotencyKey:  uid + "/" + rv,
		OwnerReferences: extractOwnerRefs(obj),
	}

	// Populate status_json from whitelisted fields.
	if extractor, ok := extractorFor(gvr); ok {
		fields := extractAll(gvr, extractor, obj)
		// 만들어진 시각은 종류와 상관없이 싣는다 (나이 표시용). 바뀌지 않는 값이라 변경 감지에는 넣지 않는다.
		if ts := obj.GetCreationTimestamp(); !ts.IsZero() {
			if fields == nil {
				fields = map[string]interface{}{}
			}
			fields["createdAt"] = ts.UTC().Format(time.RFC3339)
		}
		// 누가(어떤 도구가) 이 객체의 내용을 마지막으로 바꿨나. 판정과 무관하므로 변경 감지에는 넣지 않는다.
		if ms := extractManagers(obj); len(ms) > 0 {
			if fields == nil {
				fields = map[string]interface{}{}
			}
			fields["managers"] = ms
		}
		// 라벨과 어노테이션. 라벨이 바뀌면 관측을 내보내지만(hasWhitelistedChange) 어노테이션은 그렇지 않다:
		// 컨트롤러가 수시로 고쳐 쓰는 값이 많아 다음 관측에 실려 갈 뿐이다.
		if m := extractMeta(obj); len(m) > 0 {
			if fields == nil {
				fields = map[string]interface{}{}
			}
			fields["meta"] = m
		}
		if data, err := json.Marshal(fields); err == nil {
			if len(data) > maxStatusJSONBytes {
				// 먼저 덜 중요한 것(어노테이션)을 덜어 본다.
				if m, ok := fields["meta"].(map[string]interface{}); ok && m["annotations"] != nil {
					delete(m, "annotations")
					m["annotationsDropped"] = true
					if d, err := json.Marshal(fields); err == nil {
						data = d
					}
				}
			}
			if len(data) > maxStatusJSONBytes {
				// 그래도 크면 상세를 빼고, 판정과 관계에 쓰는 필드는 지킨다.
				base := extractor(obj)
				if base == nil {
					base = map[string]interface{}{}
				}
				for _, k := range []string{"createdAt", "managers", "meta"} {
					if v, ok := fields[k]; ok {
						base[k] = v
					}
				}
				base["detailOmitted"] = true
				if d, err := json.Marshal(base); err == nil {
					data = d
				}
			}
			if len(data) > maxStatusJSONBytes {
				// 바이트로 자르면 JSON 이 깨져 백엔드가 배치 전체를 받지 못한다. 내용을 버리고 표시만 남긴다.
				small := map[string]interface{}{}
				if v, ok := fields["createdAt"]; ok {
					small["createdAt"] = v
				}
				data, _ = json.Marshal(small)
				obs.Truncated = true
			}
			obs.StatusJSON = json.RawMessage(data)
		}
	}

	// Compute derived health status.
	obs.DerivedStatus, obs.StatusReason = computeDerivedStatus(gvr, obj)

	return obs
}

// BuildObservation is an exported wrapper around buildObservation for use by
// the reconnect snapshot function in cmd/agent/main.go.  All normalizer rules
// (whitelist extraction, derived-status computation, owner-ref extraction) are
// applied identically to the regular incremental observation path.
func (n *Normalizer) BuildObservation(
	gvr schema.GroupVersionResource,
	obj *unstructured.Unstructured,
	eventType EventType,
	snapshot bool,
) ResourceObservation {
	return n.buildObservation(gvr, obj, eventType, snapshot)
}

// extractOwnerRefs normalises the Kubernetes ownerReferences list from obj.
func extractOwnerRefs(obj *unstructured.Unstructured) []OwnerRef {
	raw := obj.GetOwnerReferences()
	if len(raw) == 0 {
		return nil
	}
	refs := make([]OwnerRef, 0, len(raw))
	for _, ref := range raw {
		controller := ref.Controller != nil && *ref.Controller
		refs = append(refs, OwnerRef{
			APIVersion: ref.APIVersion,
			Kind:       ref.Kind,
			Name:       ref.Name,
			UID:        string(ref.UID),
			Controller: controller,
		})
	}
	return refs
}

// ────────────────────────── derived status ────────────────────────────────────

var (
	podGVR         = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "pods"}
	deploymentGVR  = schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	replicaSetGVR  = schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "replicasets"}
	statefulSetGVR = schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "statefulsets"}
	daemonSetGVR   = schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "daemonsets"}
	jobGVR         = schema.GroupVersionResource{Group: "batch", Version: "v1", Resource: "jobs"}
	nodeGVR        = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "nodes"}
	pvcGVR         = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "persistentvolumeclaims"}
	pvGVR          = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "persistentvolumes"}
)

// computeDerivedStatus maps a resource's current state to the normalised
// DerivedStatus + StatusReason pair (BACKEND.md §4.2).
func computeDerivedStatus(gvr schema.GroupVersionResource, obj *unstructured.Unstructured) (DerivedStatus, string) {
	if l, ok := lens.For(gvr.Group, gvr.Resource); ok {
		s, reason := l.Health(obj.Object)
		return DerivedStatus(s), reason
	}
	switch gvr {
	case podGVR:
		return podDerivedStatus(obj)
	case deploymentGVR:
		return deploymentDerivedStatus(obj)
	case replicaSetGVR:
		// ReplicaSet 은 만들어진 직후와 파드가 뜨는 동안 가용 수가 0 이다. 그것만으로는 고장인지 알 수 없으므로
		// 오류가 아니라 대기로 둔다. 실제 고장은 그 Pod(CrashLoopBackOff 등)와 Deployment(기한 초과)가 말한다.
		if s, r := replicasDerivedStatus(obj); s != DerivedStatusError {
			return s, r
		}
		return DerivedStatusPending, "NoAvailableReplicas"
	case statefulSetGVR:
		return statefulSetDerivedStatus(obj)
	case daemonSetGVR:
		return daemonSetDerivedStatus(obj)
	case jobGVR:
		return jobDerivedStatus(obj)
	case nodeGVR:
		return nodeDerivedStatus(obj)
	case pvcGVR, pvGVR:
		return phaseDerivedStatus(obj)
	case applicationGVR:
		return applicationDerivedStatus(obj)
	case hpaGVR:
		return hpaDerivedStatus(obj)
	case gatewayGVR:
		return gatewayDerivedStatus(obj)
	case httpRouteGVR, grpcRouteGVR:
		return httpRouteDerivedStatus(obj)
	case namespaceGVR:
		return namespaceDerivedStatus(obj)
	case pdbGVR:
		return pdbDerivedStatus(obj)
	case resourceQuotaGVR:
		return resourceQuotaDerivedStatus(obj)
	case volumeAttachmentGVR:
		return volumeAttachmentDerivedStatus(obj)
	case gatewayClassGVR:
		return conditionStatus(obj, "Accepted", DerivedStatusError)
	case pgClusterGVR:
		return pgClusterDerivedStatus(obj)
	case inferenceServiceGVR:
		return inferenceServiceDerivedStatus(obj)
	case certificateGVR:
		return certificateDerivedStatus(obj)
	case workflowGVR:
		return workflowDerivedStatus(obj)
	}
	return DerivedStatusUnknown, ""
}

var applicationGVR = schema.GroupVersionResource{Group: "argoproj.io", Version: "v1alpha1", Resource: "applications"}

// applicationDerivedStatus 는 Argo CD Application 의 health 를 옮긴다. 동기화가 어긋나 있으면 이유에 적는다.
func applicationDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	health, _, _ := unstructured.NestedString(obj.Object, "status", "health", "status")
	sync, _, _ := unstructured.NestedString(obj.Object, "status", "sync", "status")
	reason := ""
	if sync != "" && sync != "Synced" {
		reason = sync
	}
	switch health {
	case "Healthy":
		if reason != "" {
			return DerivedStatusDegraded, reason
		}
		return DerivedStatusHealthy, ""
	case "Progressing":
		return DerivedStatusPending, "Progressing"
	case "Degraded":
		return DerivedStatusError, "Degraded"
	case "Missing":
		return DerivedStatusError, "Missing"
	}
	return DerivedStatusUnknown, health
}

// maxManagers caps how many managedFields entries are recorded.
const maxManagers = 5

// extractManagers returns the most recent managedFields entries that changed
// the object itself (not a subresource such as status): manager name,
// operation and time, newest first. Field contents are never read.
func extractManagers(obj *unstructured.Unstructured) []interface{} {
	mf := obj.GetManagedFields()
	type entry struct {
		manager, op string
		at          time.Time
	}
	es := make([]entry, 0, len(mf))
	for _, m := range mf {
		if m.Subresource != "" || m.Time == nil || m.Manager == "" {
			continue
		}
		es = append(es, entry{m.Manager, string(m.Operation), m.Time.UTC()})
	}
	sort.SliceStable(es, func(i, j int) bool { return es[i].at.After(es[j].at) })
	if len(es) > maxManagers {
		es = es[:maxManagers]
	}
	out := make([]interface{}, len(es))
	for i, e := range es {
		out[i] = map[string]interface{}{"manager": e.manager, "operation": e.op, "time": e.at.Format(time.RFC3339)}
	}
	return out
}

// DefaultQuarantineLabel 은 격리 라벨의 기본값이다. 어느 도구에도 묶이지 않은 KubeScope 의 이름이고,
// 격리 도구가 자기 라벨을 쓰면 차트 값 quarantine.label 로 바꾼다 (agent 와 backend 에 같은 값이 들어간다).
const DefaultQuarantineLabel = "kubescope.io/quarantine"

// QuarantineLabels 는 보안 도구가 격리한 파드에 붙이는 라벨이다 (값이 "true" 면 격리). 격리된 파드는 컨테이너가 멀쩡해도
// 침해가 의심되어 서비스에서 뺀 것이므로 오류(Quarantined)로 본다. KUBESCOPE_QUARANTINE_LABELS 로 바꾼다.
var QuarantineLabels = []string{DefaultQuarantineLabel}

// podDerivedStatus implements the Pod status mapping from BACKEND.md §4.2.
func podDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	raw := obj.Object

	// 지워지는 중인 Pod 는 문제가 아니다. 종료 신호를 받고 0 이 아닌 코드로 끝나면 phase 가 Failed 가 되지만
	// 그것은 정상 종료의 일부다 (롤아웃, 스케일 인, 수동 삭제).
	if obj.GetDeletionTimestamp() != nil {
		return DerivedStatusTerminating, "Terminating"
	}
	for _, k := range QuarantineLabels {
		if obj.GetLabels()[k] == "true" {
			return DerivedStatusError, "Quarantined"
		}
	}

	phase, _, _ := unstructured.NestedString(raw, "status", "phase")
	switch phase {
	case "Succeeded":
		return DerivedStatusHealthy, ""
	case "Failed":
		return DerivedStatusError, "PodFailed"
	case "Unknown":
		return DerivedStatusUnknown, "Unknown"
	}

	// Check container statuses for hard error reasons.
	css, _, _ := unstructured.NestedSlice(raw, "status", "containerStatuses")
	for _, csRaw := range css {
		cs, ok := csRaw.(map[string]interface{})
		if !ok {
			continue
		}
		// waiting reason
		reason, _, _ := unstructured.NestedString(cs, "state", "waiting", "reason")
		switch reason {
		case "CrashLoopBackOff", "ImagePullBackOff", "ErrImagePull",
			"CreateContainerConfigError", "InvalidImageName":
			return DerivedStatusError, reason
		}
		// OOMKilled in lastState
		lastReason, _, _ := unstructured.NestedString(cs, "lastState", "terminated", "reason")
		if lastReason == "OOMKilled" {
			return DerivedStatusDegraded, "OOMKilled"
		}
	}

	// Check for scheduling failure.
	conds, _, _ := unstructured.NestedSlice(raw, "status", "conditions")
	for _, condRaw := range conds {
		cond, ok := condRaw.(map[string]interface{})
		if !ok {
			continue
		}
		if t, _ := cond["type"].(string); t == "PodScheduled" {
			if s, _ := cond["status"].(string); s == "False" {
				reason, _ := cond["reason"].(string)
				if reason == "Unschedulable" {
					return DerivedStatusPending, "FailedScheduling"
				}
			}
		}
	}

	switch phase {
	case "Pending":
		return DerivedStatusPending, "Pending"
	case "Running":
		// Ready only when all containers report ready.
		allReady := true
		hasContainers := false
		for _, csRaw := range css {
			cs, ok := csRaw.(map[string]interface{})
			if !ok {
				continue
			}
			hasContainers = true
			if ready, _ := cs["ready"].(bool); !ready {
				allReady = false
				break
			}
		}
		if hasContainers && allReady {
			return DerivedStatusHealthy, ""
		}
		return DerivedStatusDegraded, "ContainersNotReady"
	}

	return DerivedStatusUnknown, ""
}

// deploymentDerivedStatus 는 롤아웃 중인 Deployment 를 고장과 구분한다.
//   - 롤아웃이 기한을 넘겼으면(Progressing=False) 오류.
//   - 롤아웃 중이고 쓸 수 있는 파드가 있으면 정상(RollingUpdate), 하나도 없으면 대기(Progressing).
//     새 파드가 계속 뜨지 못하면 그 Pod 가 오류로 보이고, 기한(기본 10분)이 지나면 Deployment 도 오류가 된다.
//   - 롤아웃 중이 아닐 때는 ReplicaSet 과 같은 규칙.
func deploymentDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	raw := obj.Object
	desired, _ := nestedInt64(raw, "spec", "replicas")
	if desired == 0 {
		return DerivedStatusHealthy, ""
	}
	conds, _, _ := unstructured.NestedSlice(raw, "status", "conditions")
	stillProgressing := false
	for _, condRaw := range conds {
		cond, ok := condRaw.(map[string]interface{})
		if !ok {
			continue
		}
		if t, _ := cond["type"].(string); t == "Progressing" {
			reason, _ := cond["reason"].(string)
			if s, _ := cond["status"].(string); s == "False" {
				if reason == "" {
					reason = "ProgressDeadlineExceeded"
				}
				return DerivedStatusError, reason
			}
			// 컨트롤러는 새 ReplicaSet 이 다 준비되면 이유를 NewReplicaSetAvailable 로 바꾼다. 그 전까지는 배포가 진행 중이다.
			stillProgressing = reason != "" && reason != "NewReplicaSetAvailable"
		}
	}
	available, _ := nestedInt64(raw, "status", "availableReplicas")
	updated, _ := nestedInt64(raw, "status", "updatedReplicas")
	total, _ := nestedInt64(raw, "status", "replicas")
	observed, _ := nestedInt64(raw, "status", "observedGeneration")
	// 수만 보면 끝난 것처럼 보이는 순간이 있다 (복제본 1개: 새 Pod 는 떴고 예전 Pod 는 사라졌는데 아직 준비 전).
	rolling := obj.GetGeneration() > observed || updated < desired || total > updated || (stillProgressing && available < desired)
	if !rolling {
		return replicasDerivedStatus(obj)
	}
	if available == 0 {
		return DerivedStatusPending, "Progressing"
	}
	return DerivedStatusHealthy, "RollingUpdate"
}

// replicasDerivedStatus handles ReplicaSet (and a Deployment that is not rolling out).
func replicasDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	raw := obj.Object
	desired, _ := nestedInt64(raw, "spec", "replicas")
	available, _ := nestedInt64(raw, "status", "availableReplicas")
	if desired == 0 {
		return DerivedStatusHealthy, ""
	}
	if available == 0 {
		return DerivedStatusError, "NoAvailableReplicas"
	}
	if available < desired {
		return DerivedStatusDegraded, "InsufficientReplicas"
	}
	return DerivedStatusHealthy, ""
}

func statefulSetDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	raw := obj.Object
	desired, _ := nestedInt64(raw, "spec", "replicas")
	ready, _ := nestedInt64(raw, "status", "readyReplicas")
	if desired == 0 {
		return DerivedStatusHealthy, ""
	}
	if ready == 0 {
		return DerivedStatusError, "NoReadyReplicas"
	}
	if ready < desired {
		return DerivedStatusDegraded, "InsufficientReadyReplicas"
	}
	return DerivedStatusHealthy, ""
}

func daemonSetDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	raw := obj.Object
	desired, _ := nestedInt64(raw, "status", "desiredNumberScheduled")
	ready, _ := nestedInt64(raw, "status", "numberReady")
	if desired == 0 {
		return DerivedStatusHealthy, ""
	}
	if ready == 0 {
		return DerivedStatusError, "NoReadyNodes"
	}
	if ready < desired {
		return DerivedStatusDegraded, "InsufficientReadyNodes"
	}
	return DerivedStatusHealthy, ""
}

func jobDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	raw := obj.Object
	// Check conditions for Complete / Failed.
	conds, _, _ := unstructured.NestedSlice(raw, "status", "conditions")
	for _, condRaw := range conds {
		cond, ok := condRaw.(map[string]interface{})
		if !ok {
			continue
		}
		t, _ := cond["type"].(string)
		s, _ := cond["status"].(string)
		if s != "True" {
			continue
		}
		switch t {
		case "Complete":
			return DerivedStatusHealthy, "Complete"
		case "Failed":
			return DerivedStatusError, "Failed"
		}
	}
	failed, _ := nestedInt64(raw, "status", "failed")
	if failed > 0 {
		return DerivedStatusDegraded, "SomePodsFailed"
	}
	return DerivedStatusPending, "Active"
}

func nodeDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	raw := obj.Object
	conds, _, _ := unstructured.NestedSlice(raw, "status", "conditions")
	status := map[string]string{}
	for _, condRaw := range conds {
		if cond, ok := condRaw.(map[string]interface{}); ok {
			t, _ := cond["type"].(string)
			status[t], _ = cond["status"].(string)
		}
	}
	switch status["Ready"] {
	case "True":
		for _, t := range []string{"MemoryPressure", "DiskPressure", "PIDPressure"} {
			if status[t] == "True" {
				return DerivedStatusDegraded, t
			}
		}
		return DerivedStatusHealthy, ""
	case "False":
		return DerivedStatusError, "NodeNotReady"
	case "Unknown": // 노드가 꺼지거나 kubelet 이 멈추면 컨트롤러가 Unknown 으로 바꾼다
		return DerivedStatusError, "NodeStatusUnknown"
	}
	return DerivedStatusUnknown, ""
}

// phaseDerivedStatus maps PVC/PV .status.phase to DerivedStatus.
func phaseDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	phase, _, _ := unstructured.NestedString(obj.Object, "status", "phase")
	switch phase {
	case "Bound":
		return DerivedStatusHealthy, ""
	case "Available":
		return DerivedStatusPending, "Available"
	case "Pending":
		return DerivedStatusPending, "Pending"
	case "Released":
		return DerivedStatusDegraded, "Released"
	case "Failed":
		return DerivedStatusError, "Failed"
	}
	return DerivedStatusUnknown, ""
}
