package normalizer

import (
	"encoding/json"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func fromJSON(t *testing.T, s string) *unstructured.Unstructured {
	t.Helper()
	u := &unstructured.Unstructured{}
	if err := json.Unmarshal([]byte(s), &u.Object); err != nil {
		t.Fatal(err)
	}
	return u
}

// 추출기뿐 아니라 실제로 보내는 관측 전체에 남으면 안 되는 값이 없는지 본다.
func TestPlatformKindsDropSensitiveFields(t *testing.T) {
	cases := map[string]struct {
		gvr       schema.GroupVersionResource
		in        string
		want, not []string
	}{
		"ServiceAccount 의 Secret 이름": {serviceAccountGVR,
			`{"apiVersion":"v1","kind":"ServiceAccount","metadata":{"name":"sa","namespace":"a","uid":"u","labels":{"app":"x"},
			"annotations":{"cnpg.io/managedSecrets":"hidden-a"}},"secrets":[{"name":"hidden-b"}],"imagePullSecrets":[{"name":"hidden-c"}],"automountServiceAccountToken":false}`,
			[]string{`"automountServiceAccountToken":false`, `"app":"x"`}, []string{"hidden", "ecrets"}},
		"HTTPRoute 의 헤더 값과 필터 내용": {httpRouteGVR,
			`{"kind":"HTTPRoute","metadata":{"name":"r","namespace":"a","uid":"u"},"spec":{"hostnames":["x.example"],"parentRefs":[{"kind":"Gateway","namespace":"ingress","name":"gw"}],
			"rules":[{"matches":[{"path":{"type":"PathPrefix","value":"/api"},"headers":[{"name":"X-Key","value":"hidden-a"}],"queryParams":[{"name":"q","value":"hidden-b"}]}],
			"filters":[{"type":"RequestHeaderModifier","requestHeaderModifier":{"set":[{"name":"Authorization","value":"hidden-c"}]}}],
			"backendRefs":[{"name":"web","port":80,"filters":[{"type":"RequestHeaderModifier","requestHeaderModifier":{"set":[{"name":"k","value":"hidden-d"}]}}]}]}]}}`,
			[]string{`"headers":["X-Key"]`, `"queryParams":["q"]`, `"filters":["RequestHeaderModifier"]`, `"value":"/api"`, `"name":"web"`}, []string{"hidden", "Authorization"}},
		"Gateway 의 인증서 Secret 이름": {gatewayGVR,
			`{"kind":"Gateway","metadata":{"name":"g","namespace":"a","uid":"u"},"spec":{"gatewayClassName":"cilium","listeners":[{"name":"https","protocol":"HTTPS","port":443,
			"allowedRoutes":{"namespaces":{"from":"Selector"}},"tls":{"mode":"Terminate","certificateRefs":[{"name":"hidden-a"}]}}]},
			"status":{"addresses":[{"type":"IPAddress","value":"10.0.0.1"}],"listeners":[{"name":"https","attachedRoutes":3}]}}`,
			[]string{`"tlsMode":"Terminate"`, `"allowedFrom":"Selector"`, `"attachedRoutes":3`, `"10.0.0.1"`}, []string{"hidden"}},
		"HPA 의 현재 측정값": {hpaGVR,
			`{"kind":"HorizontalPodAutoscaler","metadata":{"name":"h","namespace":"a","uid":"u"},"spec":{"minReplicas":1,"maxReplicas":5,"scaleTargetRef":{"apiVersion":"apps/v1","kind":"Deployment","name":"web"},
			"metrics":[{"type":"Resource","resource":{"name":"cpu","target":{"type":"Utilization","averageUtilization":80}}},
			{"type":"External","external":{"metric":{"name":"queue","selector":{"matchLabels":{"k":"hidden"}}},"target":{"type":"Value","value":"10"}}}]},
			"status":{"currentReplicas":2,"desiredReplicas":3,"currentMetrics":[{"type":"hidden"}]}}`,
			[]string{`"averageUtilization":80`, `"name":"cpu"`, `"name":"queue"`, `"desiredReplicas":3`}, []string{"hidden", "currentMetrics"}},
	}
	n := NewNormalizer("c", nil)
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			got := string(n.buildObservation(tc.gvr, fromJSON(t, tc.in), EventTypeCreated, false).StatusJSON)
			for _, w := range tc.want {
				if !strings.Contains(got, w) {
					t.Errorf("%s 가 없다: %s", w, got)
				}
			}
			for _, w := range tc.not {
				if strings.Contains(got, w) {
					t.Errorf("%s 가 남았다: %s", w, got)
				}
			}
		})
	}
}

func TestPlatformDerivedStatus(t *testing.T) {
	const ok = `{"type":"Accepted","status":"True"},{"type":"Programmed","status":"True"}`
	cases := []struct {
		name         string
		gvr          schema.GroupVersionResource
		status, want string
	}{
		{"HPA 정상, 최대에 닿아도", hpaGVR, `{"conditions":[{"type":"ScalingActive","status":"True"},{"type":"ScalingLimited","status":"True","reason":"TooManyReplicas"}]}`, "healthy/"},
		{"HPA 측정값을 못 읽음", hpaGVR, `{"conditions":[{"type":"ScalingActive","status":"False","reason":"FailedGetResourceMetric"}]}`, "degraded/FailedGetResourceMetric"},
		{"HPA 대상이 0개", hpaGVR, `{"conditions":[{"type":"ScalingActive","status":"False","reason":"ScalingDisabled"}]}`, "unknown/ScalingDisabled"},
		{"HPA 대상이 없음", hpaGVR, `{"conditions":[{"type":"AbleToScale","status":"False","reason":"FailedGetScale"}]}`, "degraded/FailedGetScale"},
		{"HPA 판정 전", hpaGVR, `{}`, "unknown/"},
		{"Gateway 정상", gatewayGVR, `{"conditions":[` + ok + `]}`, "healthy/"},
		{"Gateway 판정 전", gatewayGVR, `{"conditions":[{"type":"Accepted","status":"Unknown","reason":"Pending"}]}`, "pending/NotAccepted"},
		{"Gateway 거절", gatewayGVR, `{"conditions":[{"type":"Accepted","status":"False","reason":"InvalidParameters"}]}`, "error/InvalidParameters"},
		{"Gateway 리스너 하나가 나쁨", gatewayGVR, `{"conditions":[` + ok + `],"listeners":[{"name":"s","conditions":[{"type":"ResolvedRefs","status":"False","reason":"InvalidCertificateRef"}]}]}`, "degraded/InvalidCertificateRef"},
		{"HTTPRoute 를 받은 곳이 없음", httpRouteGVR, `{}`, "pending/NotAccepted"},
		{"HTTPRoute 정상", httpRouteGVR, `{"parents":[{"conditions":[{"type":"Accepted","status":"True"},{"type":"ResolvedRefs","status":"True"}]}]}`, "healthy/"},
		{"HTTPRoute 가 없는 Service 를 가리킴", httpRouteGVR, `{"parents":[{"conditions":[{"type":"Accepted","status":"True"},{"type":"ResolvedRefs","status":"False","reason":"BackendNotFound"}]}]}`, "degraded/BackendNotFound"},
		{"HTTPRoute 한 곳에서 거절", httpRouteGVR, `{"parents":[{"conditions":[{"type":"Accepted","status":"True"}]},{"conditions":[{"type":"Accepted","status":"False","reason":"NotAllowedByListeners"}]}]}`, "error/NotAllowedByListeners"},
		{"Namespace", namespaceGVR, `{"phase":"Active"}`, "healthy/"},
		{"지워지는 Namespace", namespaceGVR, `{"phase":"Terminating"}`, "terminating/Terminating"},
		{"ServiceAccount", serviceAccountGVR, `{}`, "unknown/"},
	}
	for _, tc := range cases {
		s, r := computeDerivedStatus(tc.gvr, fromJSON(t, `{"kind":"X","status":`+tc.status+`}`))
		if got := string(s) + "/" + r; got != tc.want {
			t.Errorf("%s: %s, want %s", tc.name, got, tc.want)
		}
	}
}
