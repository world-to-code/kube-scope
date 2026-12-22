package normalizer

import (
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/runtime/schema"
)

func TestCatalogKindsDropSensitiveFields(t *testing.T) {
	const meta = `"metadata":{"name":"x","namespace":"a","uid":"u","labels":{"app":"x"},"annotations":{"k":"hidden-annotation","storageclass.kubernetes.io/is-default-class":"true"}}`
	cases := map[string]struct {
		gvr  schema.GroupVersionResource
		in   string
		want []string
	}{
		"StorageClass": {storageClassGVR, `{"kind":"StorageClass",` + meta + `,"provisioner":"p.io","parameters":{"csi.storage.k8s.io/provisioner-secret-name":"hidden"}}`,
			[]string{`"provisioner":"p.io"`, `"default":true`}},
		"CNPG Cluster": {pgClusterGVR, `{"kind":"Cluster",` + meta + `,"spec":{"superuserSecret":{"name":"hidden"}},
			"status":{"phase":"ok","instances":2,"readyInstances":2,"secretsResourceVersion":{"hidden":"1"},"certificates":{"serverTLSSecret":"hidden"},"conditions":[{"type":"Ready","status":"True","message":"hidden"}]}}`,
			[]string{`"readyInstances":2`, `"type":"Ready"`}},
		"InferenceService": {inferenceServiceGVR, `{"kind":"InferenceService",` + meta + `,"spec":{"predictor":{"env":"hidden"}},"status":{"url":"hidden","conditions":[{"type":"Ready","status":"True"}]}}`, []string{`"type":"Ready"`}},
		"Certificate":      {certificateGVR, `{"kind":"Certificate",` + meta + `,"spec":{"secretName":"hidden"},"status":{"notAfter":"2027-01-01T00:00:00Z"}}`, []string{`"notAfter":"2027`}},
		"Workflow": {workflowGVR, `{"kind":"Workflow",` + meta + `,"spec":{"arguments":{"parameters":[{"value":"hidden"}]}},
			"status":{"phase":"Failed","message":"hidden","nodes":{"n":{"inputs":"hidden"}},"storedWorkflowTemplateSpec":{"a":"hidden"}}}`, []string{`"phase":"Failed"`}},
	}
	n := NewNormalizer("c", nil)
	for name, tc := range cases {
		got := string(n.buildObservation(tc.gvr, fromJSON(t, tc.in), EventTypeCreated, false).StatusJSON)
		for _, w := range append(tc.want, `"app":"x"`) {
			if !strings.Contains(got, w) {
				t.Errorf("%s: %s 가 없다: %s", name, w, got)
			}
		}
		if strings.Contains(strings.ToLower(got), "hidden") || strings.Contains(strings.ToLower(got), "secret") {
			t.Errorf("%s: 남으면 안 되는 값: %s", name, got)
		}
	}
	// 어노테이션은 보여 주는 종류라 따로 본다: TLS Secret 이름과 연결 오류 메시지
	ing := string(n.buildObservation(schema.GroupVersionResource{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"},
		fromJSON(t, `{"kind":"Ingress","metadata":{"name":"i","uid":"u"},"spec":{"ingressClassName":"nginx","defaultBackend":{"service":{"name":"web"}},"tls":[{"hosts":["a.example"],"secretName":"hidden"}]}}`), EventTypeCreated, false).StatusJSON)
	if strings.Contains(ing, "hidden") || !strings.Contains(ing, `"ingressClassName":"nginx"`) || !strings.Contains(ing, `"tlsHosts":["a.example"]`) || !strings.Contains(ing, `"defaultBackend":"web"`) {
		t.Errorf("Ingress: %s", ing)
	}
	va := string(n.buildObservation(volumeAttachmentGVR, fromJSON(t, `{"kind":"VolumeAttachment","metadata":{"name":"v","uid":"u"},"spec":{"nodeName":"n1","source":{"persistentVolumeName":"pv"}},"status":{"attached":false,"attachError":{"message":"hidden"},"attachmentMetadata":{"k":"hidden"}}}`), EventTypeCreated, false).StatusJSON)
	if strings.Contains(va, "hidden") || !strings.Contains(va, `"persistentVolumeName":"pv"`) {
		t.Errorf("VolumeAttachment: %s", va)
	}
}

func TestCatalogDerivedStatus(t *testing.T) {
	const ready = `{"type":"Ready","status":"True"}`
	cases := []struct {
		name         string
		gvr          schema.GroupVersionResource
		status, want string
	}{
		{"PDB 정상, 뺄 수 있는 Pod 가 없어도", pdbGVR, `{"expectedPods":1,"currentHealthy":1,"desiredHealthy":1,"disruptionsAllowed":0}`, "healthy/"},
		{"PDB 모자람", pdbGVR, `{"expectedPods":3,"currentHealthy":1,"desiredHealthy":2}`, "degraded/InsufficientPods"},
		{"PDB 대상 없음", pdbGVR, `{"expectedPods":0}`, "unknown/NoPods"},
		{"PDB 계산 실패", pdbGVR, `{"conditions":[{"type":"DisruptionAllowed","status":"False","reason":"SyncFailed"}]}`, "degraded/SyncFailed"},
		{"할당량 89%", resourceQuotaGVR, `{"hard":{"pods":"100","cpu":"0"},"used":{"pods":"89","cpu":"0"}}`, "healthy/"},
		{"할당량 90%", resourceQuotaGVR, `{"hard":{"pods":"10","requests.memory":"1Gi"},"used":{"pods":"2","requests.memory":"922Mi"}}`, "degraded/QuotaNearlyFull"},
		{"할당량 다 참", resourceQuotaGVR, `{"hard":{"pods":"4"},"used":{"pods":"4"}}`, "degraded/QuotaExhausted"},
		{"할당량 아직 안 씀", resourceQuotaGVR, `{"hard":{"pods":"4"}}`, "healthy/"},
		{"할당량 0 은 일부러 막은 것", resourceQuotaGVR, `{"hard":{"services.loadbalancers":"0"},"used":{"services.loadbalancers":"0"}}`, "unknown/"},
		{"볼륨 연결됨", volumeAttachmentGVR, `{"attached":true}`, "healthy/"},
		{"볼륨 연결 중", volumeAttachmentGVR, `{"attached":false}`, "pending/Attaching"},
		{"볼륨 연결 오류", volumeAttachmentGVR, `{"attached":false,"attachError":{"message":"x"}}`, "error/AttachError"},
		{"GatewayClass", gatewayClassGVR, `{"conditions":[{"type":"Accepted","status":"False","reason":"InvalidParameters"}]}`, "error/InvalidParameters"},
		{"DB 정상", pgClusterGVR, `{"readyInstances":2,"conditions":[` + ready + `,{"type":"ContinuousArchiving","status":"True"}]}`, "healthy/"},
		{"DB 는 떠 있지만 WAL 보관 실패", pgClusterGVR, `{"readyInstances":2,"conditions":[` + ready + `,{"type":"ContinuousArchiving","status":"False","reason":"ContinuousArchivingFailing"}]}`, "degraded/ContinuousArchivingFailing"},
		{"DB 인스턴스 없음", pgClusterGVR, `{"readyInstances":0}`, "error/NoReadyInstances"},
		{"인증서 정상", certificateGVR, `{"conditions":[` + ready + `]}`, "healthy/"},
		{"인증서 발급 중", certificateGVR, `{"conditions":[{"type":"Ready","status":"False","reason":"DoesNotExist"},{"type":"Issuing","status":"True"}]}`, "pending/Issuing"},
		{"인증서 만료", certificateGVR, `{"conditions":[{"type":"Ready","status":"False","reason":"Expired"}]}`, "error/Expired"},
		{"추론 서비스 멈춰 둠", inferenceServiceGVR, `{"conditions":[{"type":"Stopped","status":"True"},{"type":"Ready","status":"False"}]}`, "unknown/Stopped"},
		{"추론 서비스 준비 안 됨", inferenceServiceGVR, `{"conditions":[{"type":"Ready","status":"False"}]}`, "degraded/NotReady"},
		{"워크플로 실패는 지난 결과", workflowGVR, `{"phase":"Failed"}`, "unknown/Failed"},
		{"워크플로 실행 중", workflowGVR, `{"phase":"Running"}`, "healthy/Running"},
		{"워크플로 시작 전", workflowGVR, `{}`, "pending/Pending"},
	}
	for _, tc := range cases {
		s, r := computeDerivedStatus(tc.gvr, fromJSON(t, `{"kind":"X","status":`+tc.status+`}`))
		if got := string(s) + "/" + r; got != tc.want {
			t.Errorf("%s: %s, want %s", tc.name, got, tc.want)
		}
	}
	// 지우는 중에는 예전 연결 오류가 아니라 떼는 단계의 상태를 본다.
	for status, want := range map[string]string{
		`{"attachError":{"message":"x"},"detachError":{"message":"y"}}`: "error/DetachError",
		`{"attachError":{"message":"x"}}`:                               "terminating/Detaching",
	} {
		s, r := computeDerivedStatus(volumeAttachmentGVR, fromJSON(t, `{"kind":"VolumeAttachment","metadata":{"name":"v","deletionTimestamp":"2026-05-26T13:41:35Z"},"status":`+status+`}`))
		if got := string(s) + "/" + r; got != want {
			t.Errorf("지우는 중 %s: %s, want %s", status, got, want)
		}
	}
}
