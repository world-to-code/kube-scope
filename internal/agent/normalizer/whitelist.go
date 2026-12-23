package normalizer

import (
	"encoding/json"
	"sort"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/agent/informer"
	"github.com/world-to-code/kube-scope/internal/lens"
)

// extractorFn is a function that extracts the whitelisted fields from an
// unstructured Kubernetes object into a plain map for diff-gate comparison
// and status_json serialisation.
//
// Each resource type has its own extractor that knows which fields to include.
// Fields NOT in the extractor's output are invisible to the diff-gate —
// changes to those fields (annotations, labels, managedFields, resourceVersion)
// are silently suppressed.
//
// SECURITY INVARIANTS (enforced here, never in Helm):
//   - Secret extractors MUST NOT access .data or .stringData.
//   - ConfigMap extractors MUST NOT include .data values or hashes — only key names.
type extractorFn func(obj *unstructured.Unstructured) map[string]interface{}

// gvrExtractors maps each of the 16 watched resource GVRs to its extractor.
// Event GVRs are handled by the event normalizer and are not listed here.
var gvrExtractors = map[schema.GroupVersionResource]extractorFn{
	// Workloads
	{Group: "apps", Version: "v1", Resource: "deployments"}:  extractDeployment,
	{Group: "apps", Version: "v1", Resource: "replicasets"}:  extractReplicaSet,
	{Group: "apps", Version: "v1", Resource: "statefulsets"}: extractStatefulSet,
	{Group: "apps", Version: "v1", Resource: "daemonsets"}:   extractDaemonSet,
	{Group: "", Version: "v1", Resource: "pods"}:             extractPod,
	{Group: "batch", Version: "v1", Resource: "jobs"}:        extractJob,
	{Group: "batch", Version: "v1", Resource: "cronjobs"}:    extractCronJob,
	// Networking
	{Group: "", Version: "v1", Resource: "services"}:                       extractService,
	{Group: "", Version: "v1", Resource: "endpoints"}:                      extractEndpoints,
	{Group: "discovery.k8s.io", Version: "v1", Resource: "endpointslices"}: extractEndpointSlice,
	{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"}:     extractIngress,
	// GitOps (선택: KUBESCOPE_EXTRA_RESOURCES)
	{Group: "argoproj.io", Version: "v1alpha1", Resource: "applications"}: extractApplication,
	// 정책과 검사 결과 (선택: KUBESCOPE_EXTRA_RESOURCES). 추출기는 security.go
	{Group: "networking.k8s.io", Version: "v1", Resource: "networkpolicies"}:                           extractNetworkPolicy,
	{Group: "cilium.io", Version: "v2", Resource: "ciliumnetworkpolicies"}:                             extractCiliumPolicy,
	{Group: "cilium.io", Version: "v2", Resource: "ciliumclusterwidenetworkpolicies"}:                  extractCiliumPolicy,
	{Group: "policy.networking.k8s.io", Version: "v1alpha1", Resource: "adminnetworkpolicies"}:         extractAdminPolicy,
	{Group: "policy.networking.k8s.io", Version: "v1alpha1", Resource: "baselineadminnetworkpolicies"}: extractAdminPolicy,
	{Group: "crd.projectcalico.org", Version: "v1", Resource: "networkpolicies"}:                       extractCalicoPolicy,
	{Group: "crd.projectcalico.org", Version: "v1", Resource: "globalnetworkpolicies"}:                 extractCalicoPolicy,
	{Group: "crd.projectcalico.org", Version: "v1", Resource: "tiers"}:                                 extractCalicoTier,
	{Group: "crd.antrea.io", Version: "v1beta1", Resource: "clusternetworkpolicies"}:                   extractAntreaPolicy,
	{Group: "crd.antrea.io", Version: "v1beta1", Resource: "networkpolicies"}:                          extractAntreaPolicy,
	{Group: "crd.antrea.io", Version: "v1beta1", Resource: "tiers"}:                                    extractAntreaTier,
	{Group: "policies.kyverno.io", Version: "v1", Resource: "validatingpolicies"}:                      extractAdmissionPolicy,
	{Group: "policies.kyverno.io", Version: "v1", Resource: "imagevalidatingpolicies"}:                 extractAdmissionPolicy,
	{Group: "policies.kyverno.io", Version: "v1", Resource: "namespacedvalidatingpolicies"}:            extractAdmissionPolicy,
	{Group: "policies.kyverno.io", Version: "v1", Resource: "namespacedimagevalidatingpolicies"}:       extractAdmissionPolicy,
	{Group: "kyverno.io", Version: "v1", Resource: "clusterpolicies"}:                                  extractKyvernoPolicy,
	{Group: "kyverno.io", Version: "v1", Resource: "policies"}:                                         extractKyvernoPolicy,
	{Group: "wgpolicyk8s.io", Version: "v1alpha2", Resource: "policyreports"}:                          extractPolicyReport,
	// 자동 확장, Gateway API 등 (선택: KUBESCOPE_EXTRA_RESOURCES). 추출기는 platform.go
	hpaGVR:            extractHPA,
	gatewayGVR:        extractGateway,
	httpRouteGVR:      extractHTTPRoute,
	namespaceGVR:      extractNamespace,
	serviceAccountGVR: extractServiceAccount,
	// 추출기는 catalog.go
	pdbGVR:              extractPDB,
	resourceQuotaGVR:    extractResourceQuota,
	limitRangeGVR:       extractLimitRange,
	priorityClassGVR:    extractPriorityClass,
	storageClassGVR:     extractStorageClass,
	volumeAttachmentGVR: extractVolumeAttachment,
	ingressClassGVR:     extractIngressClass,
	gatewayClassGVR:     extractGatewayClass,
	grpcRouteGVR:        extractHTTPRoute,
	pgClusterGVR:        statusOnly("phase", "instances", "readyInstances", "currentPrimary"),
	inferenceServiceGVR: statusOnly(),
	certificateGVR:      statusOnly("notAfter", "renewalTime"),
	workflowGVR:         statusOnly("phase", "progress", "startedAt", "finishedAt"),
	// 추출기는 rbac.go
	roleGVR:               extractRole,
	clusterRoleGVR:        extractRole,
	roleBindingGVR:        extractBinding,
	clusterRoleBindingGVR: extractBinding,
	// Config (security-sensitive)
	{Group: "", Version: "v1", Resource: "configmaps"}: extractConfigMap,
	{Group: "", Version: "v1", Resource: "secrets"}:    extractSecret,
	// Storage
	{Group: "", Version: "v1", Resource: "persistentvolumeclaims"}: extractPVC,
	{Group: "", Version: "v1", Resource: "persistentvolumes"}:      extractPV,
	// Node
	{Group: "", Version: "v1", Resource: "nodes"}: extractNode,
}

// ExtractorFor returns the whitelist extractor for gvr, or nil if unknown.
// Exposed for testing; production code uses gvrExtractors directly.
func ExtractorFor(gvr schema.GroupVersionResource) extractorFn {
	f, _ := extractorFor(gvr)
	return f
}

// extractorFor 는 gvr 의 추출기다. 표에 없으면 렌즈를 찾는다 (판은 보지 않는다).
func extractorFor(gvr schema.GroupVersionResource) (extractorFn, bool) {
	if f, ok := gvrExtractors[gvr]; ok {
		return f, true
	}
	l, ok := lens.For(gvr.Group, gvr.Resource)
	if !ok {
		return nil, false
	}
	return func(obj *unstructured.Unstructured) map[string]interface{} {
		out := l.Extract(obj.Object)
		// 통신 확인이 규칙의 짜임까지 봐야 하는 종류는 spec 의 그 칸을 그대로 남긴다 (렌즈의 칸은 규칙을 가로질러 합친다).
		if keys := lensSpec[gvr.GroupResource()]; len(keys) > 0 {
			if spec, ok := obj.Object["spec"].(map[string]interface{}); ok {
				out["spec"] = pick(spec, keys...)
			}
		}
		if st, ok := obj.Object["status"].(map[string]interface{}); ok {
			if s := withConditions(map[string]interface{}{}, st); len(s) > 0 {
				out["status"] = s
			}
		}
		return out
	}, true
}

// kindFor 는 저장할 종류 이름이다. 렌즈가 그룹을 붙인 이름(Gateway.networking.istio.io)을 정했으면 그것을 쓴다.
func kindFor(gvr schema.GroupVersionResource, obj *unstructured.Unstructured) string {
	if l, ok := lens.For(gvr.Group, gvr.Resource); ok {
		return l.Stored()
	}
	if k, ok := informer.GroupKinds[gvr.GroupResource()]; ok {
		return k
	}
	return obj.GetKind()
}

// ────────────────────────────── helpers ──────────────────────────────────────

// getInt64Field extracts an integer field from a map, accepting int64, int,
// int32, and float64 (the latter emitted by standard encoding/json).
func getInt64Field(m map[string]interface{}, key string) (int64, bool) {
	v, ok := m[key]
	if !ok {
		return 0, false
	}
	switch n := v.(type) {
	case int64:
		return n, true
	case int:
		return int64(n), true
	case int32:
		return int64(n), true
	case float64:
		return int64(n), true
	}
	return 0, false
}

// nestedInt64 wraps unstructured.NestedFieldNoCopy to handle both int64 and
// float64, making it safe for both live cluster objects and hand-crafted test maps.
func nestedInt64(obj map[string]interface{}, fields ...string) (int64, bool) {
	val, found, _ := unstructured.NestedFieldNoCopy(obj, fields...)
	if !found {
		return 0, false
	}
	switch n := val.(type) {
	case int64:
		return n, true
	case int:
		return int64(n), true
	case int32:
		return int64(n), true
	case float64:
		return int64(n), true
	}
	return 0, false
}

// extractConditionSummary distils a slice of raw condition maps to
// [{type, status, reason}] — the minimum needed for diff-gating and
// DerivedStatus computation. Omits empty reason strings.
func extractConditionSummary(conds []interface{}) []map[string]interface{} {
	if len(conds) == 0 {
		return nil
	}
	out := make([]map[string]interface{}, 0, len(conds))
	for _, raw := range conds {
		c, ok := raw.(map[string]interface{})
		if !ok {
			continue
		}
		entry := make(map[string]interface{}, 3)
		if t, _ := c["type"].(string); t != "" {
			entry["type"] = t
		}
		if s, _ := c["status"].(string); s != "" {
			entry["status"] = s
		}
		if r, _ := c["reason"].(string); r != "" {
			entry["reason"] = r
		}
		if len(entry) > 0 {
			out = append(out, entry)
		}
	}
	return out
}

// extractContainerStatuses extracts the whitelisted per-container fields
// (name, ready, restartCount, state.waiting.reason, state.running,
// state.terminated.{reason,exitCode}, lastState.terminated.{reason,exitCode}).
func extractContainerStatuses(css []interface{}) []map[string]interface{} {
	out := make([]map[string]interface{}, 0, len(css))
	for _, raw := range css {
		cs, ok := raw.(map[string]interface{})
		if !ok {
			continue
		}
		entry := make(map[string]interface{})

		if name, _ := cs["name"].(string); name != "" {
			entry["name"] = name
		}
		if ready, ok := cs["ready"].(bool); ok {
			entry["ready"] = ready
		}
		if rc, ok := getInt64Field(cs, "restartCount"); ok {
			entry["restartCount"] = rc
		}

		// state: waiting / running / terminated
		if stateRaw, ok := cs["state"].(map[string]interface{}); ok {
			stateEntry := make(map[string]interface{})
			if waitRaw, ok := stateRaw["waiting"].(map[string]interface{}); ok {
				w := make(map[string]interface{})
				if r, _ := waitRaw["reason"].(string); r != "" {
					w["reason"] = r
				}
				if len(w) > 0 {
					stateEntry["waiting"] = w
				}
			}
			if _, ok := stateRaw["running"]; ok {
				stateEntry["running"] = map[string]interface{}{}
			}
			if termRaw, ok := stateRaw["terminated"].(map[string]interface{}); ok {
				t := make(map[string]interface{})
				if r, _ := termRaw["reason"].(string); r != "" {
					t["reason"] = r
				}
				if ec, ok := getInt64Field(termRaw, "exitCode"); ok {
					t["exitCode"] = ec
				}
				if len(t) > 0 {
					stateEntry["terminated"] = t
				}
			}
			if len(stateEntry) > 0 {
				entry["state"] = stateEntry
			}
		}

		// lastState: terminated only (the source of OOMKilled signals)
		if lastRaw, ok := cs["lastState"].(map[string]interface{}); ok {
			if termRaw, ok := lastRaw["terminated"].(map[string]interface{}); ok {
				t := make(map[string]interface{})
				if r, _ := termRaw["reason"].(string); r != "" {
					t["reason"] = r
				}
				if ec, ok := getInt64Field(termRaw, "exitCode"); ok {
					t["exitCode"] = ec
				}
				if len(t) > 0 {
					entry["lastState"] = map[string]interface{}{"terminated": t}
				}
			}
		}

		out = append(out, entry)
	}
	return out
}

// nodeConditionTypes is the set of Node condition types relevant for health.
var nodeConditionTypes = map[string]bool{
	"Ready":          true,
	"MemoryPressure": true,
	"DiskPressure":   true,
	"PIDPressure":    true,
}

// ────────────────────────────── extractors ───────────────────────────────────

func extractDeployment(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})
	spec := make(map[string]interface{})

	for _, field := range []string{"replicas", "availableReplicas", "readyReplicas", "updatedReplicas"} {
		if v, ok := nestedInt64(raw, "status", field); ok {
			status[field] = v
		}
	}
	if conds, ok, _ := unstructured.NestedSlice(raw, "status", "conditions"); ok {
		if s := extractConditionSummary(conds); len(s) > 0 {
			status["conditions"] = s
		}
	}
	if v, ok := nestedInt64(raw, "spec", "replicas"); ok {
		spec["replicas"] = v
	}

	if len(status) > 0 {
		result["status"] = status
	}
	if len(spec) > 0 {
		result["spec"] = spec
	}
	return result
}

func extractReplicaSet(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})
	spec := make(map[string]interface{})

	for _, field := range []string{"replicas", "availableReplicas", "readyReplicas"} {
		if v, ok := nestedInt64(raw, "status", field); ok {
			status[field] = v
		}
	}
	if v, ok := nestedInt64(raw, "spec", "replicas"); ok {
		spec["replicas"] = v
	}

	if len(status) > 0 {
		result["status"] = status
	}
	if len(spec) > 0 {
		result["spec"] = spec
	}
	return result
}

func extractStatefulSet(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})
	spec := make(map[string]interface{})

	for _, field := range []string{"replicas", "readyReplicas", "currentReplicas"} {
		if v, ok := nestedInt64(raw, "status", field); ok {
			status[field] = v
		}
	}
	if v, ok := nestedInt64(raw, "spec", "replicas"); ok {
		spec["replicas"] = v
	}

	if len(status) > 0 {
		result["status"] = status
	}
	if len(spec) > 0 {
		result["spec"] = spec
	}
	return result
}

func extractDaemonSet(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})

	for _, field := range []string{
		"desiredNumberScheduled",
		"numberReady",
		"numberAvailable",
		"numberUnavailable",
		"currentNumberScheduled",
		"updatedNumberScheduled",
	} {
		if v, ok := nestedInt64(raw, "status", field); ok {
			status[field] = v
		}
	}

	if len(status) > 0 {
		result["status"] = status
	}
	return result
}

// rootCAConfigMap 은 모든 Pod 에 자동으로 붙는다. 관계로 그리면 전부 이어지므로 뺀다.
const rootCAConfigMap = "kube-root-ca.crt"

// extractPodUses 는 Pod 가 쓰는 PVC 와 ConfigMap 의 이름만 모은다 (볼륨, env, envFrom).
// 값, 키, 마운트 경로는 읽지 않고, Secret 은 이름도 모으지 않는다.
func extractPodUses(raw map[string]interface{}) map[string]interface{} {
	pvcs, cms := map[string]bool{}, map[string]bool{}
	addCM := func(m map[string]interface{}, path ...string) {
		if n, ok, _ := unstructured.NestedString(m, path...); ok && n != "" && n != rootCAConfigMap {
			cms[n] = true
		}
	}
	each := func(m map[string]interface{}, fn func(map[string]interface{}), path ...string) {
		list, _, _ := unstructured.NestedSlice(m, path...)
		for _, item := range list {
			if o, ok := item.(map[string]interface{}); ok {
				fn(o)
			}
		}
	}
	podName, _, _ := unstructured.NestedString(raw, "metadata", "name")
	each(raw, func(v map[string]interface{}) {
		if n, ok, _ := unstructured.NestedString(v, "persistentVolumeClaim", "claimName"); ok && n != "" {
			pvcs[n] = true
		}
		if _, ok := v["ephemeral"].(map[string]interface{}); ok {
			if n, _ := v["name"].(string); n != "" {
				pvcs[podName+"-"+n] = true // 쿠버네티스가 정하는 이름
			}
		}
		addCM(v, "configMap", "name")
		each(v, func(src map[string]interface{}) { addCM(src, "configMap", "name") }, "projected", "sources")
	}, "spec", "volumes")
	for _, f := range []string{"containers", "initContainers"} {
		each(raw, func(c map[string]interface{}) {
			each(c, func(e map[string]interface{}) { addCM(e, "configMapRef", "name") }, "envFrom")
			each(c, func(e map[string]interface{}) { addCM(e, "valueFrom", "configMapKeyRef", "name") }, "env")
		}, "spec", f)
	}
	out := map[string]interface{}{}
	for key, set := range map[string]map[string]bool{"persistentVolumeClaims": pvcs, "configMaps": cms} {
		if len(set) == 0 {
			continue
		}
		names := make([]string, 0, len(set))
		for n := range set {
			names = append(names, n)
		}
		sort.Strings(names)
		out[key] = names
	}
	return out
}

func extractPod(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})
	spec := make(map[string]interface{})

	if v, ok, _ := unstructured.NestedString(raw, "status", "phase"); ok {
		status["phase"] = v
	}
	if v, ok, _ := unstructured.NestedString(raw, "status", "podIP"); ok {
		status["podIP"] = v
	}
	if conds, ok, _ := unstructured.NestedSlice(raw, "status", "conditions"); ok {
		// For pods: extract only type and status (reason comes through events)
		reduced := make([]map[string]interface{}, 0, len(conds))
		for _, raw := range conds {
			c, ok := raw.(map[string]interface{})
			if !ok {
				continue
			}
			entry := make(map[string]interface{})
			if t, _ := c["type"].(string); t != "" {
				entry["type"] = t
			}
			if s, _ := c["status"].(string); s != "" {
				entry["status"] = s
			}
			if len(entry) > 0 {
				reduced = append(reduced, entry)
			}
		}
		if len(reduced) > 0 {
			status["conditions"] = reduced
		}
	}
	if css, ok, _ := unstructured.NestedSlice(raw, "status", "containerStatuses"); ok {
		if extracted := extractContainerStatuses(css); len(extracted) > 0 {
			status["containerStatuses"] = extracted
		}
	}
	if v, ok, _ := unstructured.NestedString(raw, "spec", "nodeName"); ok {
		spec["nodeName"] = v
	}
	if cs := extractContainerImages(raw); len(cs) > 0 {
		spec["containers"] = cs
	}
	if uses := extractPodUses(raw); len(uses) > 0 {
		spec["uses"] = uses
	}
	// API 서버의 LimitRanger 가 채운 요청·제한 (어노테이션 하나만, 값이 아니라 어느 칸인지만 적힌다)
	if v := obj.GetAnnotations()[limitRangerAnnotation]; v != "" {
		if len(v) > maxLimitRanger {
			v = v[:maxLimitRanger]
		}
		spec["limitRanger"] = v
	}
	if nets := secondaryNetworks(obj.GetAnnotations()); len(nets) > 0 {
		spec["networks"] = nets
	}
	if mode := meshMode(raw, obj.GetAnnotations()); mode != "" {
		spec["mesh"] = mode
	}
	spec["security"] = extractPodSecurity(raw)
	spec["scheduling"] = extractScheduling(raw)
	// 어디에 배정될 수 있나: 스케줄링 조건 (값이 아니라 조건만 있는 필드들)
	for _, f := range []string{"serviceAccountName", "priorityClassName", "schedulerName"} {
		if v, ok, _ := unstructured.NestedString(raw, "spec", f); ok && v != "" {
			spec[f] = v
		}
	}
	if v, ok, _ := unstructured.NestedStringMap(raw, "spec", "nodeSelector"); ok && len(v) > 0 {
		spec["nodeSelector"] = v
	}
	if ts := extractTolerations(raw); len(ts) > 0 {
		spec["tolerations"] = ts
	}
	if aff, ok, _ := unstructured.NestedMap(raw, "spec", "affinity"); ok && len(aff) > 0 {
		if b, err := json.Marshal(aff); err == nil && len(b) <= maxAffinityBytes {
			spec["affinity"] = aff
		} else {
			spec["affinityOmitted"] = true // 너무 크다
		}
	}
	for _, f := range []string{"qosClass", "hostIP", "startTime"} {
		if v, ok, _ := unstructured.NestedString(raw, "status", f); ok && v != "" {
			status[f] = v
		}
	}

	if len(status) > 0 {
		result["status"] = status
	}
	if len(spec) > 0 {
		result["spec"] = spec
	}
	return result
}

const (
	limitRangerAnnotation = "kubernetes.io/limit-ranger"
	maxLimitRanger        = 512
	multusNetworks        = "k8s.v1.cni.cncf.io/networks"
	multusStatus          = "k8s.v1.cni.cncf.io/network-status"
	maxNetworks           = 8
)

// maxPodContainers caps how many containers are recorded per Pod.
const maxPodContainers = 16

// extractContainerImages returns name and image of each container in
// spec.containers (not init containers). Env, args and mounts are never read.
func extractContainerImages(raw map[string]interface{}) []interface{} {
	cs, ok, _ := unstructured.NestedSlice(raw, "spec", "containers")
	if !ok {
		return nil
	}
	out := make([]interface{}, 0, len(cs))
	for _, cRaw := range cs {
		c, ok := cRaw.(map[string]interface{})
		if !ok {
			continue
		}
		name, _ := c["name"].(string)
		image, _ := c["image"].(string)
		if name == "" && image == "" {
			continue
		}
		entry := map[string]interface{}{"name": name, "image": image}
		// 요청·제한 (수량만). env, args, 마운트는 읽지 않는다.
		res := map[string]interface{}{}
		for _, k := range []string{"requests", "limits"} {
			if v, ok, _ := unstructured.NestedStringMap(c, "resources", k); ok && len(v) > 0 {
				res[k] = v
			}
		}
		if len(res) > 0 {
			entry["resources"] = res
		}
		out = append(out, entry)
		if len(out) == maxPodContainers {
			break
		}
	}
	return out
}

func extractJob(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})

	for _, field := range []string{"active", "succeeded", "failed"} {
		if v, ok := nestedInt64(raw, "status", field); ok {
			status[field] = v
		}
	}
	if conds, ok, _ := unstructured.NestedSlice(raw, "status", "conditions"); ok {
		if s := extractConditionSummary(conds); len(s) > 0 {
			status["conditions"] = s
		}
	}
	if v, ok, _ := unstructured.NestedString(raw, "status", "completionTime"); ok {
		status["completionTime"] = v
	}

	if len(status) > 0 {
		result["status"] = status
	}
	return result
}

func extractCronJob(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})

	if v, ok, _ := unstructured.NestedString(raw, "status", "lastScheduleTime"); ok {
		status["lastScheduleTime"] = v
	}
	if v, ok, _ := unstructured.NestedString(raw, "status", "lastSuccessfulTime"); ok {
		status["lastSuccessfulTime"] = v
	}
	// active: count of currently running job refs (not the refs themselves)
	if active, ok, _ := unstructured.NestedSlice(raw, "status", "active"); ok {
		status["activeCount"] = int64(len(active))
	}

	if len(status) > 0 {
		result["status"] = status
	}
	return result
}

func extractService(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	spec := make(map[string]interface{})

	if v, ok, _ := unstructured.NestedString(raw, "spec", "type"); ok {
		spec["type"] = v
	}
	if v, ok, _ := unstructured.NestedString(raw, "spec", "clusterIP"); ok {
		spec["clusterIP"] = v
	}
	if sel, ok, _ := unstructured.NestedStringMap(raw, "spec", "selector"); ok {
		spec["selector"] = sel
	}
	// 포트는 표의 포트 칸에 쓴다 (이름 · 포트 · 대상 포트 · 프로토콜 · nodePort 만)
	if ports, ok, _ := unstructured.NestedSlice(raw, "spec", "ports"); ok {
		kept := make([]interface{}, 0, len(ports))
		for _, p := range ports {
			if m, ok := p.(map[string]interface{}); ok {
				kept = append(kept, pick(m, "name", "port", "targetPort", "protocol", "nodePort"))
			}
		}
		spec["ports"] = kept
	}

	if len(spec) > 0 {
		result["spec"] = spec
	}
	return result
}

// extractEndpoints derives ready/notReady address counts from Endpoints subsets.
// Raw addresses are not stored (they can be large and contain PII-adjacent data).
func extractEndpoints(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	var ready, notReady int
	if subsets, ok, _ := unstructured.NestedSlice(raw, "subsets"); ok {
		for _, subRaw := range subsets {
			sub, ok := subRaw.(map[string]interface{})
			if !ok {
				continue
			}
			if addrs, ok, _ := unstructured.NestedSlice(sub, "addresses"); ok {
				ready += len(addrs)
			}
			if addrs, ok, _ := unstructured.NestedSlice(sub, "notReadyAddresses"); ok {
				notReady += len(addrs)
			}
		}
	}
	return map[string]interface{}{
		"readyAddressCount":    int64(ready),
		"notReadyAddressCount": int64(notReady),
	}
}

// extractEndpointSlice derives ready/notReady endpoint counts from an EndpointSlice.
// Raw addresses are not stored.
func extractEndpointSlice(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	var ready, notReady int
	if eps, ok, _ := unstructured.NestedSlice(raw, "endpoints"); ok {
		for _, epRaw := range eps {
			ep, ok := epRaw.(map[string]interface{})
			if !ok {
				continue
			}
			addrs, ok, _ := unstructured.NestedSlice(ep, "addresses")
			if !ok {
				continue
			}
			// conditions.ready defaults to true when absent
			isReady := true
			if condRaw, ok := ep["conditions"].(map[string]interface{}); ok {
				if r, ok := condRaw["ready"].(bool); ok {
					isReady = r
				}
			}
			if isReady {
				ready += len(addrs)
			} else {
				notReady += len(addrs)
			}
		}
	}
	out := map[string]interface{}{
		"readyEndpointCount":    int64(ready),
		"notReadyEndpointCount": int64(notReady),
	}
	if targets := endpointPodTargets(raw); len(targets) > 0 {
		out["targets"] = targets
	}
	return out
}

// maxEndpointTargets caps the number of Pod UIDs recorded per EndpointSlice.
// A slice holds at most 100 endpoints by default (max 1000), so the cap only
// guards against oversized status_json.
const maxEndpointTargets = 200

// endpointPodTargets returns the sorted UIDs of the Pods an EndpointSlice
// points at (endpoints[].targetRef with kind Pod). The backend uses them, with
// the slice's owning Service, to draw Service → Pod edges without collecting
// Pod labels. Sorted so that endpoint reordering does not pass the diff-gate.
func endpointPodTargets(raw map[string]interface{}) []interface{} {
	eps, ok, _ := unstructured.NestedSlice(raw, "endpoints")
	if !ok {
		return nil
	}
	uids := make([]string, 0, len(eps))
	for _, epRaw := range eps {
		ep, ok := epRaw.(map[string]interface{})
		if !ok {
			continue
		}
		ref, ok := ep["targetRef"].(map[string]interface{})
		if !ok {
			continue
		}
		if kind, _ := ref["kind"].(string); kind != "Pod" {
			continue
		}
		if uid, _ := ref["uid"].(string); uid != "" {
			uids = append(uids, uid)
		}
	}
	sort.Strings(uids)
	if len(uids) > maxEndpointTargets {
		uids = uids[:maxEndpointTargets]
	}
	out := make([]interface{}, len(uids))
	for i, u := range uids {
		out[i] = u
	}
	return out
}

func extractIngress(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	spec := make(map[string]interface{})
	status := make(map[string]interface{})

	// spec.rules: only host + http.paths[].{path, backend.service.{name,port}}
	if rules, ok, _ := unstructured.NestedSlice(raw, "spec", "rules"); ok {
		reduced := make([]map[string]interface{}, 0, len(rules))
		for _, ruleRaw := range rules {
			rule, ok := ruleRaw.(map[string]interface{})
			if !ok {
				continue
			}
			entry := make(map[string]interface{})
			if host, _ := rule["host"].(string); host != "" {
				entry["host"] = host
			}
			if httpRaw, ok := rule["http"].(map[string]interface{}); ok {
				if pathsRaw, ok, _ := unstructured.NestedSlice(httpRaw, "paths"); ok {
					paths := make([]map[string]interface{}, 0, len(pathsRaw))
					for _, pathRaw := range pathsRaw {
						p, ok := pathRaw.(map[string]interface{})
						if !ok {
							continue
						}
						pe := make(map[string]interface{})
						if path, _ := p["path"].(string); path != "" {
							pe["path"] = path
						}
						if backRaw, ok := p["backend"].(map[string]interface{}); ok {
							if svcRaw, ok := backRaw["service"].(map[string]interface{}); ok {
								svc := make(map[string]interface{})
								if name, _ := svcRaw["name"].(string); name != "" {
									svc["name"] = name
								}
								if port, ok := svcRaw["port"].(map[string]interface{}); ok {
									if n, ok := getInt64Field(port, "number"); ok {
										svc["port"] = n
									}
								}
								if len(svc) > 0 {
									pe["backend"] = map[string]interface{}{"service": svc}
								}
							}
						}
						if len(pe) > 0 {
							paths = append(paths, pe)
						}
					}
					if len(paths) > 0 {
						entry["http"] = map[string]interface{}{"paths": paths}
					}
				}
			}
			if len(entry) > 0 {
				reduced = append(reduced, entry)
			}
		}
		if len(reduced) > 0 {
			spec["rules"] = reduced
		}
	}

	// 클래스와 기본 백엔드. TLS 는 호스트만 싣는다 (secretName 은 Secret 이름이다).
	ingSpec := asMap(raw["spec"])
	if class, _ := ingSpec["ingressClassName"].(string); class != "" {
		spec["ingressClassName"] = class
	}
	if name, _ := asMap(asMap(ingSpec["defaultBackend"])["service"])["name"].(string); name != "" {
		spec["defaultBackend"] = name
	}
	tlsHosts := []interface{}{}
	for _, t := range objects(ingSpec["tls"]) {
		hosts, _ := t["hosts"].([]interface{})
		tlsHosts = append(tlsHosts, hosts...)
	}
	if len(tlsHosts) > 0 {
		spec["tlsHosts"] = tlsHosts
	}

	// status.loadBalancer.ingress (IPs/hostnames of the LB)
	if lbIngress, ok, _ := unstructured.NestedSlice(raw, "status", "loadBalancer", "ingress"); ok {
		reduced := make([]map[string]interface{}, 0, len(lbIngress))
		for _, raw := range lbIngress {
			entry, ok := raw.(map[string]interface{})
			if !ok {
				continue
			}
			e := make(map[string]interface{})
			if ip, _ := entry["ip"].(string); ip != "" {
				e["ip"] = ip
			}
			if hostname, _ := entry["hostname"].(string); hostname != "" {
				e["hostname"] = hostname
			}
			if len(e) > 0 {
				reduced = append(reduced, e)
			}
		}
		if len(reduced) > 0 {
			status["loadBalancer"] = map[string]interface{}{"ingress": reduced}
		}
	}

	if len(spec) > 0 {
		result["spec"] = spec
	}
	if len(status) > 0 {
		result["status"] = status
	}
	return result
}

// extractConfigMap stores ONLY the key names from .data and .binaryData.
// Values are NEVER extracted — this is a security invariant enforced here.
func extractConfigMap(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})

	if data, ok, _ := unstructured.NestedMap(raw, "data"); ok {
		keys := make([]string, 0, len(data))
		for k := range data {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		result["dataKeys"] = keys
	}
	if data, ok, _ := unstructured.NestedMap(raw, "binaryData"); ok {
		keys := make([]string, 0, len(data))
		for k := range data {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		result["binaryDataKeys"] = keys
	}
	return result
}

// extractSecret stores ONLY the secret type — no .data, no .stringData.
// This is the OSS trust boundary enforced at the code level (docs/early-design/AGENT.md §8).
func extractSecret(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	// Only the Secret type field is safe to store.
	if t, ok, _ := unstructured.NestedString(raw, "type"); ok {
		result["type"] = t
	}
	// INVARIANT: .data and .stringData are deliberately not extracted.
	return result
}

func extractPVC(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})
	spec := make(map[string]interface{})

	if v, ok, _ := unstructured.NestedString(raw, "status", "phase"); ok {
		status["phase"] = v
	}
	if v, ok, _ := unstructured.NestedString(raw, "spec", "storageClassName"); ok {
		spec["storageClassName"] = v
	}
	if v, ok, _ := unstructured.NestedString(raw, "spec", "volumeName"); ok {
		spec["volumeName"] = v
	}
	// 크기 (비용 화면): 요청한 크기와 실제로 받은 크기
	if v, ok, _ := unstructured.NestedString(raw, "spec", "resources", "requests", "storage"); ok && v != "" {
		spec["request"] = v
	}
	if v, ok, _ := unstructured.NestedString(raw, "status", "capacity", "storage"); ok && v != "" {
		status["capacity"] = v
	}

	if len(status) > 0 {
		result["status"] = status
	}
	if len(spec) > 0 {
		result["spec"] = spec
	}
	return result
}

func extractPV(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})
	spec := make(map[string]interface{})

	if v, ok, _ := unstructured.NestedString(raw, "status", "phase"); ok {
		status["phase"] = v
	}
	if v, ok, _ := unstructured.NestedString(raw, "spec", "storageClassName"); ok {
		spec["storageClassName"] = v
	}

	// 크기 (비용 화면)
	if v, ok, _ := unstructured.NestedString(raw, "spec", "capacity", "storage"); ok && v != "" {
		spec["capacity"] = v
	}

	// spec.claimRef: namespace + name of the bound PVC
	if claimRef, ok, _ := unstructured.NestedMap(raw, "spec", "claimRef"); ok {
		ref := make(map[string]interface{})
		if ns, _ := claimRef["namespace"].(string); ns != "" {
			ref["namespace"] = ns
		}
		if name, _ := claimRef["name"].(string); name != "" {
			ref["name"] = name
		}
		if uid, _ := claimRef["uid"].(string); uid != "" {
			ref["uid"] = uid
		}
		if len(ref) > 0 {
			spec["claimRef"] = ref
		}
	}

	if len(status) > 0 {
		result["status"] = status
	}
	if len(spec) > 0 {
		result["spec"] = spec
	}
	return result
}

func extractNode(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	result := make(map[string]interface{})
	status := make(map[string]interface{})
	spec := make(map[string]interface{})

	// Filter conditions to the four health-relevant types.
	if conds, ok, _ := unstructured.NestedSlice(raw, "status", "conditions"); ok {
		filtered := make([]map[string]interface{}, 0, 4)
		for _, raw := range conds {
			c, ok := raw.(map[string]interface{})
			if !ok {
				continue
			}
			condType, _ := c["type"].(string)
			if !nodeConditionTypes[condType] {
				continue
			}
			entry := map[string]interface{}{"type": condType}
			if s, _ := c["status"].(string); s != "" {
				entry["status"] = s
			}
			if r, _ := c["reason"].(string); r != "" {
				entry["reason"] = r
			}
			filtered = append(filtered, entry)
		}
		if len(filtered) > 0 {
			status["conditions"] = filtered
		}
	}

	// status.allocatable: CPU/memory/pods capacity
	if alloc, ok, _ := unstructured.NestedMap(raw, "status", "allocatable"); ok {
		status["allocatable"] = alloc
	}

	if cap, ok, _ := unstructured.NestedMap(raw, "status", "capacity"); ok {
		status["capacity"] = cap
	}
	// 노드 정보: 버전·OS·런타임 (바뀌는 일이 드물다)
	info := map[string]interface{}{}
	for _, f := range []string{"kubeletVersion", "osImage", "kernelVersion", "containerRuntimeVersion", "architecture", "operatingSystem"} {
		if v, ok, _ := unstructured.NestedString(raw, "status", "nodeInfo", f); ok && v != "" {
			info[f] = v
		}
	}
	if len(info) > 0 {
		status["nodeInfo"] = info
	}
	if addrs, ok, _ := unstructured.NestedSlice(raw, "status", "addresses"); ok {
		out := make([]interface{}, 0, len(addrs))
		for _, aRaw := range addrs {
			if a, ok := aRaw.(map[string]interface{}); ok && len(out) < 8 {
				t, _ := a["type"].(string)
				addr, _ := a["address"].(string)
				out = append(out, map[string]interface{}{"type": t, "address": addr})
			}
		}
		if len(out) > 0 {
			status["addresses"] = out
		}
	}
	// 테인트: 어떤 Pod 를 받지 않는가
	if taints, ok, _ := unstructured.NestedSlice(raw, "spec", "taints"); ok {
		out := make([]interface{}, 0, len(taints))
		for _, tRaw := range taints {
			if t, ok := tRaw.(map[string]interface{}); ok && len(out) < maxTolerations {
				e := map[string]interface{}{}
				for _, k := range []string{"key", "value", "effect"} {
					if v, _ := t[k].(string); v != "" {
						e[k] = v
					}
				}
				out = append(out, e)
			}
		}
		if len(out) > 0 {
			spec["taints"] = out
		}
	}

	// spec.unschedulable (node cordon state)
	if v, ok, _ := unstructured.NestedBool(raw, "spec", "unschedulable"); ok {
		spec["unschedulable"] = v
	}

	if len(status) > 0 {
		result["status"] = status
	}
	if len(spec) > 0 {
		result["spec"] = spec
	}
	return result
}

// Argo CD Application 에서 남기는 것의 상한.
const (
	maxAppHistory   = 10
	maxAppResources = 150
)

// extractApplication 은 Argo CD Application 에서 "무엇을 어디서 가져와 언제 배포했나" 만 남긴다:
// 소스(저장소·경로·리비전), 동기화·건강 상태, 마지막 작업(누가 시작했나), 배포 이력, 관리하는 리소스의 이름.
// Helm 값이나 매개변수(비밀이 섞일 수 있다)는 읽지 않는다.
func extractApplication(obj *unstructured.Unstructured) map[string]interface{} {
	raw := obj.Object
	str := func(fields ...string) string {
		v, _, _ := unstructured.NestedString(raw, fields...)
		return v
	}
	put := func(m map[string]interface{}, k, v string) {
		if v != "" {
			m[k] = v
		}
	}
	result := map[string]interface{}{}

	source := map[string]interface{}{}
	src, ok, _ := unstructured.NestedMap(raw, "spec", "source")
	// 소스가 여럿이면(Helm 차트 + 값 파일을 둔 Git 저장소) 하나를 고른다: "무엇이 바뀌어 배포됐나" 는 Git 커밋이 답하므로
	// 차트가 아닌 소스를, 그중에서도 매니페스트 경로가 있는 것을 앞세운다. 이력의 revisions 도 같은 자리의 것을 쓴다.
	pick := -1
	if !ok {
		if list, ok, _ := unstructured.NestedSlice(raw, "spec", "sources"); ok && len(list) > 0 {
			pick = 0
			best := 0
			for i, item := range list {
				m, _ := item.(map[string]interface{})
				score := 0
				if chart, _ := m["chart"].(string); chart == "" {
					score = 1
					if path, _ := m["path"].(string); path != "" {
						score = 2
					}
				}
				if score > best {
					best, pick = score, i
				}
			}
			src, _ = list[pick].(map[string]interface{})
		}
	}
	// revisionAt 은 소스 하나짜리의 revision, 여럿이면 고른 소스 자리의 revisions 값이다.
	revisionAt := func(m map[string]interface{}) string {
		if v, _ := m["revision"].(string); v != "" || pick < 0 {
			return v
		}
		if list, _ := m["revisions"].([]interface{}); pick < len(list) {
			v, _ := list[pick].(string)
			return v
		}
		return ""
	}
	for _, k := range []string{"repoURL", "path", "targetRevision", "chart"} {
		if v, _ := src[k].(string); v != "" {
			source[k] = v
		}
	}
	spec := map[string]interface{}{}
	if len(source) > 0 {
		spec["source"] = source
	}
	put(spec, "destinationNamespace", str("spec", "destination", "namespace"))
	put(spec, "project", str("spec", "project"))
	if len(spec) > 0 {
		result["spec"] = spec
	}

	status := map[string]interface{}{}
	put(status, "sync", str("status", "sync", "status"))
	if sync, ok, _ := unstructured.NestedMap(raw, "status", "sync"); ok {
		put(status, "revision", revisionAt(sync))
	}
	put(status, "health", str("status", "health", "status"))

	if _, ok, _ := unstructured.NestedMap(raw, "status", "operationState"); ok {
		op := map[string]interface{}{}
		put(op, "phase", str("status", "operationState", "phase"))
		put(op, "startedAt", str("status", "operationState", "startedAt"))
		put(op, "finishedAt", str("status", "operationState", "finishedAt"))
		if res, ok, _ := unstructured.NestedMap(raw, "status", "operationState", "syncResult"); ok {
			put(op, "revision", revisionAt(res))
		}
		put(op, "username", str("status", "operationState", "operation", "initiatedBy", "username"))
		if auto, ok, _ := unstructured.NestedBool(raw, "status", "operationState", "operation", "initiatedBy", "automated"); ok {
			op["automated"] = auto
		}
		if len(op) > 0 {
			status["operation"] = op
		}
	}

	if hist, ok, _ := unstructured.NestedSlice(raw, "status", "history"); ok {
		if len(hist) > maxAppHistory {
			hist = hist[len(hist)-maxAppHistory:] // 최근 것
		}
		out := make([]interface{}, 0, len(hist))
		for _, hRaw := range hist {
			h, ok := hRaw.(map[string]interface{})
			if !ok {
				continue
			}
			e := map[string]interface{}{}
			for _, k := range []string{"deployedAt", "deployStartedAt"} {
				if v, _ := h[k].(string); v != "" {
					e[k] = v
				}
			}
			if v := revisionAt(h); v != "" {
				e["revision"] = v
			}
			if len(e) > 0 {
				out = append(out, e)
			}
		}
		if len(out) > 0 {
			status["history"] = out
		}
	}

	if res, ok, _ := unstructured.NestedSlice(raw, "status", "resources"); ok {
		out := make([]interface{}, 0, len(res))
		for _, rRaw := range res {
			r, ok := rRaw.(map[string]interface{})
			if !ok {
				continue
			}
			kind, _ := r["kind"].(string)
			name, _ := r["name"].(string)
			ns, _ := r["namespace"].(string)
			if kind == "" || name == "" {
				continue
			}
			out = append(out, map[string]interface{}{"kind": kind, "namespace": ns, "name": name})
			if len(out) == maxAppResources {
				break
			}
		}
		if len(out) > 0 {
			status["resources"] = out
		}
	}
	if len(status) > 0 {
		result["status"] = status
	}
	return result
}

// 메타데이터·스케줄링 조건의 상한.
const (
	maxLabels          = 60
	maxAnnotations     = 40
	maxAnnotationValue = 300
	maxTolerations     = 24
	maxAffinityBytes   = 4096
)

// 싣지 않는 어노테이션: 객체 전체의 사본(ConfigMap 이면 데이터까지 들어 있다)과 수시로 바뀌는 리더 기록.
var skippedAnnotations = map[string]bool{
	"kubectl.kubernetes.io/last-applied-configuration": true,
	"control-plane.alpha.kubernetes.io/leader":         true,
	"longhorn.io/last-applied-configmap":               true,
}

// extractMeta 는 라벨과 어노테이션을 돌려준다. 어노테이션 값은 길면 자르고, 객체 사본 같은 것은 뺀다.
// annotationsDenied 의 종류는 어노테이션을 싣지 않는다 (예: ServiceAccount 의 cnpg.io/managedSecrets 는 Secret 이름이다).
func extractMeta(obj *unstructured.Unstructured) map[string]interface{} {
	out := map[string]interface{}{}
	if ls := obj.GetLabels(); len(ls) > 0 {
		out["labels"] = capMap(ls, maxLabels, 0)
	}
	if !annotationsDenied[obj.GetKind()] {
		as := map[string]string{}
		for k, v := range obj.GetAnnotations() {
			if !skippedAnnotations[k] {
				as[k] = v
			}
		}
		if len(as) > 0 {
			out["annotations"] = capMap(as, maxAnnotations, maxAnnotationValue)
		}
	}
	if fs := obj.GetFinalizers(); len(fs) > 0 {
		out["finalizers"] = fs
	}
	return out
}

// capMap 은 키 순서로 앞의 max 개만, 값은 maxValue 글자까지만 남긴다 (0 이면 자르지 않는다).
func capMap(m map[string]string, max, maxValue int) map[string]interface{} {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	if len(keys) > max {
		keys = keys[:max]
	}
	out := make(map[string]interface{}, len(keys))
	for _, k := range keys {
		v := m[k]
		if maxValue > 0 {
			if r := []rune(v); len(r) > maxValue {
				v = string(r[:maxValue]) + "…"
			}
		}
		out[k] = v
	}
	return out
}

func extractTolerations(raw map[string]interface{}) []interface{} {
	ts, ok, _ := unstructured.NestedSlice(raw, "spec", "tolerations")
	if !ok {
		return nil
	}
	out := make([]interface{}, 0, len(ts))
	for _, tRaw := range ts {
		t, ok := tRaw.(map[string]interface{})
		if !ok || len(out) == maxTolerations {
			continue
		}
		e := map[string]interface{}{}
		for _, k := range []string{"key", "operator", "value", "effect"} {
			if v, _ := t[k].(string); v != "" {
				e[k] = v
			}
		}
		if s, ok := t["tolerationSeconds"].(int64); ok {
			e["tolerationSeconds"] = s
		}
		out = append(out, e)
	}
	return out
}

// secondaryNetworks 는 Multus 가 붙인 보조 네트워크다: 이름, 인터페이스, 주소. 주 네트워크(default)는 빼고, MAC·DNS 는 버린다.
// 붙은 상태(network-status)가 있으면 그것을, 없으면 요청(networks: "a,b" 나 JSON 목록)의 이름만 쓴다.
func secondaryNetworks(ann map[string]string) []interface{} {
	var out []interface{}
	add := func(name, iface string, ips []string) {
		if len(out) >= maxNetworks || name == "" {
			return
		}
		e := map[string]interface{}{"name": name}
		if iface != "" {
			e["interface"] = iface
		}
		if len(ips) > 0 {
			list := make([]interface{}, 0, len(ips))
			for _, ip := range ips {
				list = append(list, ip)
			}
			e["ips"] = list
		}
		out = append(out, e)
	}
	var status []struct {
		Name      string   `json:"name"`
		Interface string   `json:"interface"`
		IPs       []string `json:"ips"`
		Default   bool     `json:"default"`
	}
	if v := ann[multusStatus]; v != "" && json.Unmarshal([]byte(v), &status) == nil {
		for _, s := range status {
			if !s.Default {
				add(s.Name, s.Interface, s.IPs)
			}
		}
		return out
	}
	v := strings.TrimSpace(ann[multusNetworks])
	if v == "" {
		return nil
	}
	if strings.HasPrefix(v, "[") {
		var req []struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
			Interface string `json:"interface"`
		}
		if json.Unmarshal([]byte(v), &req) == nil {
			for _, r := range req {
				name := r.Name
				if r.Namespace != "" {
					name = r.Namespace + "/" + r.Name
				}
				add(name, r.Interface, nil)
			}
		}
		return out
	}
	for _, n := range strings.Split(v, ",") {
		name, iface, _ := strings.Cut(strings.TrimSpace(n), "@") // "macvlan-conf@net1"
		add(name, iface, nil)
	}
	return out
}

// lensSpec 은 렌즈 종류 가운데 spec 의 칸을 그대로 남기는 것이다. Istio 의 인가·mTLS 정책은 규칙마다 출발지와 대상이 짝을 이룬다.
var lensSpec = map[schema.GroupResource][]string{
	{Group: "security.istio.io", Resource: "authorizationpolicies"}: {"selector", "targetRef", "targetRefs", "action", "provider", "rules"},
	{Group: "security.istio.io", Resource: "peerauthentications"}:   {"selector", "mtls", "portLevelMtls"},
}

// meshMode 는 Pod 가 Istio 메시에 든 방식이다: sidecar(istio-proxy 컨테이너), ambient(ztunnel 이 넘겨받음), 아니면 "".
func meshMode(raw map[string]interface{}, ann map[string]string) string {
	if ann["ambient.istio.io/redirection"] == "enabled" {
		return "ambient"
	}
	if ann["sidecar.istio.io/status"] != "" {
		return "sidecar"
	}
	for _, f := range []string{"containers", "initContainers"} {
		list, _, _ := unstructured.NestedSlice(raw, "spec", f)
		for _, c := range list {
			if m, ok := c.(map[string]interface{}); ok && m["name"] == "istio-proxy" {
				return "sidecar"
			}
		}
	}
	return ""
}
