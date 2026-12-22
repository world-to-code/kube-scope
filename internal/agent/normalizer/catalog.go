package normalizer

import (
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// 안정성·할당량, 저장소·경로 클래스, 오퍼레이터 리소스의 추출기 (KUBESCOPE_EXTRA_RESOURCES 로 켠다). 일부러 버리는 것:
//   - StorageClass 의 parameters: Secret 이름이 들어갈 수 있다.
//   - VolumeAttachment 의 오류 메시지와 attachmentMetadata: 오류가 있었다는 사실만 남긴다.
//   - 오퍼레이터 리소스의 spec 과 어노테이션: 비밀번호, 인자, Secret 이름이 들어갈 수 있다. 상태에서 정해 둔 필드만 싣는다.

var (
	pdbGVR              = schema.GroupVersionResource{Group: "policy", Version: "v1", Resource: "poddisruptionbudgets"}
	resourceQuotaGVR    = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "resourcequotas"}
	limitRangeGVR       = schema.GroupVersionResource{Group: "", Version: "v1", Resource: "limitranges"}
	priorityClassGVR    = schema.GroupVersionResource{Group: "scheduling.k8s.io", Version: "v1", Resource: "priorityclasses"}
	storageClassGVR     = schema.GroupVersionResource{Group: "storage.k8s.io", Version: "v1", Resource: "storageclasses"}
	volumeAttachmentGVR = schema.GroupVersionResource{Group: "storage.k8s.io", Version: "v1", Resource: "volumeattachments"}
	ingressClassGVR     = schema.GroupVersionResource{Group: "networking.k8s.io", Version: "v1", Resource: "ingressclasses"}
	gatewayClassGVR     = schema.GroupVersionResource{Group: "gateway.networking.k8s.io", Version: "v1", Resource: "gatewayclasses"}
	grpcRouteGVR        = schema.GroupVersionResource{Group: "gateway.networking.k8s.io", Version: "v1", Resource: "grpcroutes"}
	pgClusterGVR        = schema.GroupVersionResource{Group: "postgresql.cnpg.io", Version: "v1", Resource: "clusters"}
	inferenceServiceGVR = schema.GroupVersionResource{Group: "serving.kserve.io", Version: "v1beta1", Resource: "inferenceservices"}
	certificateGVR      = schema.GroupVersionResource{Group: "cert-manager.io", Version: "v1", Resource: "certificates"}
	workflowGVR         = schema.GroupVersionResource{Group: "argoproj.io", Version: "v1alpha1", Resource: "workflows"}
)

// annotationsDenied 는 어노테이션을 통째로 싣지 않는 종류다. Secret 이름이나 설정의 사본이 적힐 수 있다.
var annotationsDenied = map[string]bool{"Secret": true, "ServiceAccount": true, "StorageClass": true,
	"Cluster": true, "InferenceService": true, "Certificate": true, "Workflow": true,
	"Role": true, "ClusterRole": true, "RoleBinding": true, "ClusterRoleBinding": true}

func extractPDB(obj *unstructured.Unstructured) map[string]interface{} {
	status := asMap(obj.Object["status"])
	return map[string]interface{}{
		"spec":   pick(asMap(obj.Object["spec"]), "minAvailable", "maxUnavailable", "selector"),
		"status": withConditions(pick(status, "currentHealthy", "desiredHealthy", "disruptionsAllowed", "expectedPods"), status)}
}

func extractResourceQuota(obj *unstructured.Unstructured) map[string]interface{} {
	return map[string]interface{}{"spec": pick(asMap(obj.Object["spec"]), "scopes"),
		"status": pick(asMap(obj.Object["status"]), "hard", "used")}
}

func extractLimitRange(obj *unstructured.Unstructured) map[string]interface{} {
	limits := []map[string]interface{}{}
	for _, l := range objects(asMap(obj.Object["spec"])["limits"]) {
		limits = append(limits, pick(l, "type", "min", "max", "default", "defaultRequest", "maxLimitRequestRatio"))
	}
	return map[string]interface{}{"spec": map[string]interface{}{"limits": limits}}
}

func extractPriorityClass(obj *unstructured.Unstructured) map[string]interface{} {
	return map[string]interface{}{"spec": pick(obj.Object, "value", "globalDefault", "preemptionPolicy")}
}

// isDefaultClass 는 기본 클래스 표시를 읽는다. 어노테이션 전체 대신 이 값만 싣는다.
func isDefaultClass(obj *unstructured.Unstructured, key string) bool {
	return obj.GetAnnotations()[key] == "true"
}

func extractStorageClass(obj *unstructured.Unstructured) map[string]interface{} {
	spec := pick(obj.Object, "provisioner", "reclaimPolicy", "volumeBindingMode", "allowVolumeExpansion")
	spec["default"] = isDefaultClass(obj, "storageclass.kubernetes.io/is-default-class")
	return map[string]interface{}{"spec": spec}
}

func extractVolumeAttachment(obj *unstructured.Unstructured) map[string]interface{} {
	spec, status := asMap(obj.Object["spec"]), asMap(obj.Object["status"])
	out := pick(spec, "attacher", "nodeName")
	if pv, _ := asMap(spec["source"])["persistentVolumeName"].(string); pv != "" {
		out["persistentVolumeName"] = pv
	}
	return map[string]interface{}{"spec": out, "status": pick(status, "attached")}
}

func extractIngressClass(obj *unstructured.Unstructured) map[string]interface{} {
	spec := pick(asMap(obj.Object["spec"]), "controller")
	spec["default"] = isDefaultClass(obj, "ingressclass.kubernetes.io/is-default-class")
	return map[string]interface{}{"spec": spec}
}

func extractGatewayClass(obj *unstructured.Unstructured) map[string]interface{} {
	return map[string]interface{}{"spec": pick(asMap(obj.Object["spec"]), "controllerName"),
		"status": withConditions(map[string]interface{}{}, asMap(obj.Object["status"]))}
}

// statusOnly 는 상태에서 정해 둔 필드와 조건만 싣는 추출기를 만든다.
func statusOnly(fields ...string) extractorFn {
	return func(obj *unstructured.Unstructured) map[string]interface{} {
		status := asMap(obj.Object["status"])
		return map[string]interface{}{"status": withConditions(pick(status, fields...), status)}
	}
}

// ────────────────────────────── 상태 판정 ──────────────────────────────

// 할당량이 이만큼 차면 나빠짐으로 본다 (%).
const quotaNearlyFull = 90

// resourceQuotaDerivedStatus 는 가장 많이 찬 항목으로 판정한다. 한도가 0 인 항목은 일부러 막아 둔 것이라 뺀다.
func resourceQuotaDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	status := asMap(obj.Object["status"])
	hard, used := asMap(status["hard"]), asMap(status["used"])
	worst := -1.0
	for name, h := range hard {
		hs, _ := h.(string)
		limit, err := resource.ParseQuantity(hs)
		if err != nil || limit.Sign() <= 0 {
			continue
		}
		us, _ := used[name].(string)
		now, err := resource.ParseQuantity(us)
		if err != nil {
			now = resource.Quantity{} // 아직 쓴 것이 없다
		}
		if p := now.AsApproximateFloat64() / limit.AsApproximateFloat64() * 100; p > worst {
			worst = p
		}
	}
	switch {
	case worst < 0:
		return DerivedStatusUnknown, ""
	case worst >= 100:
		return DerivedStatusDegraded, "QuotaExhausted"
	case worst >= quotaNearlyFull:
		return DerivedStatusDegraded, "QuotaNearlyFull"
	}
	return DerivedStatusHealthy, ""
}

func pdbDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	status := asMap(obj.Object["status"])
	if s, r := findCondition(status["conditions"], "DisruptionAllowed"); s == "False" && r == "SyncFailed" {
		return DerivedStatusDegraded, r
	}
	expected, known := getInt64Field(status, "expectedPods")
	if !known {
		return DerivedStatusUnknown, ""
	}
	if expected == 0 {
		return DerivedStatusUnknown, "NoPods"
	}
	current, _ := getInt64Field(status, "currentHealthy")
	desired, _ := getInt64Field(status, "desiredHealthy")
	if current < desired {
		return DerivedStatusDegraded, "InsufficientPods"
	}
	return DerivedStatusHealthy, "" // 뺄 수 있는 Pod 가 0개인 것은 하나뿐인 DB 처럼 의도한 설정일 수 있다
}

func volumeAttachmentDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	status := asMap(obj.Object["status"])
	// 지우는 중이면 떼는 단계라, 예전에 남은 연결 오류는 보지 않는다.
	deleting := obj.GetDeletionTimestamp() != nil
	switch {
	case deleting && status["detachError"] != nil:
		return DerivedStatusError, "DetachError"
	case deleting:
		return DerivedStatusTerminating, "Detaching"
	case status["attachError"] != nil:
		return DerivedStatusError, "AttachError"
	case status["attached"] == true:
		return DerivedStatusHealthy, ""
	}
	return DerivedStatusPending, "Attaching"
}

// conditionStatus 는 조건 하나로 판정한다: True 는 정상, False 는 bad, 그 밖은 대기.
func conditionStatus(obj *unstructured.Unstructured, kind string, bad DerivedStatus) (DerivedStatus, string) {
	switch s, r := findCondition(asMap(obj.Object["status"])["conditions"], kind); s {
	case "True":
		return DerivedStatusHealthy, ""
	case "False":
		if r == "" {
			r = "Not" + kind
		}
		return bad, r
	}
	return DerivedStatusPending, "Not" + kind
}

func pgClusterDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	status := asMap(obj.Object["status"])
	if ready, known := getInt64Field(status, "readyInstances"); known && ready == 0 {
		return DerivedStatusError, "NoReadyInstances"
	}
	if s, r := conditionStatus(obj, "Ready", DerivedStatusDegraded); s != DerivedStatusHealthy {
		return s, r
	}
	// DB 는 떠 있어도 백업이 안 되면 복구할 수 없다. Pod 만 봐서는 드러나지 않는다.
	for _, kind := range []string{"ContinuousArchiving", "LastBackupSucceeded"} {
		if s, r := findCondition(status["conditions"], kind); s == "False" {
			return DerivedStatusDegraded, r
		}
	}
	return DerivedStatusHealthy, ""
}

func certificateDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	s, r := conditionStatus(obj, "Ready", DerivedStatusError)
	if s == DerivedStatusError {
		if issuing, _ := findCondition(asMap(obj.Object["status"])["conditions"], "Issuing"); issuing == "True" {
			return DerivedStatusPending, "Issuing"
		}
	}
	return s, r
}

func inferenceServiceDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	if s, _ := findCondition(asMap(obj.Object["status"])["conditions"], "Stopped"); s == "True" {
		return DerivedStatusUnknown, "Stopped"
	}
	return conditionStatus(obj, "Ready", DerivedStatusDegraded)
}

// workflowDerivedStatus: 끝난 실행의 실패는 지난 결과라 지금의 문제로 세지 않고 이유로만 남긴다.
func workflowDerivedStatus(obj *unstructured.Unstructured) (DerivedStatus, string) {
	switch phase, _ := asMap(obj.Object["status"])["phase"].(string); phase {
	case "Succeeded", "Running":
		return DerivedStatusHealthy, phase
	case "Failed", "Error":
		return DerivedStatusUnknown, phase
	}
	return DerivedStatusPending, "Pending"
}
