package normalizer

import (
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/agent/informer"
)

// 렌즈 종류는 표의 칸과 refs 만 남기고, 그룹을 붙인 이름으로 저장하고, 표의 상태 규칙을 쓴다.
func TestLensObservation(t *testing.T) {
	n := NewNormalizer("c", nil)
	gw := schema.GroupVersionResource{Group: "networking.istio.io", Version: "v1beta1", Resource: "gateways"}
	obs := n.buildObservation(gw, fromJSON(t, `{"kind":"Gateway","metadata":{"name":"public","namespace":"istio-system","uid":"u"},
		"spec":{"selector":{"istio":"ingressgateway"},"servers":[{"hosts":["*.example.com"],"port":{"number":443,"protocol":"HTTPS"},"tls":{"mode":"SIMPLE","credentialName":"hidden-a"}}]}}`), EventTypeCreated, false)
	js := string(obs.StatusJSON)
	if obs.Kind != "Gateway.networking.istio.io" || informer.KindOf(gw) != obs.Kind {
		t.Errorf("종류 %q, KindOf %q", obs.Kind, informer.KindOf(gw))
	}
	if !strings.Contains(js, `"spec.servers[].port.number":[443]`) || strings.Contains(js, "hidden") {
		t.Errorf("남긴 칸 %s", js)
	}
	if obs.DerivedStatus != DerivedStatusHealthy {
		t.Errorf("상태 %s", obs.DerivedStatus)
	}

	so := schema.GroupVersionResource{Group: "keda.sh", Version: "v1alpha1", Resource: "scaledobjects"}
	obs = n.buildObservation(so, fromJSON(t, `{"kind":"ScaledObject","metadata":{"name":"worker","namespace":"shop","uid":"u2"},
		"spec":{"scaleTargetRef":{"name":"worker"},"triggers":[{"type":"kafka","metadata":{"bootstrapServers":"hidden-b"}}]},
		"status":{"conditions":[{"type":"Ready","status":"False","reason":"ScaledObjectCheckFailed","message":"x"}]}}`), EventTypeCreated, false)
	js = string(obs.StatusJSON)
	if !strings.Contains(js, `"type":"scales"`) || !strings.Contains(js, `"name":"worker"`) || strings.Contains(js, "hidden") || !strings.Contains(js, `"conditions"`) {
		t.Errorf("refs·조건 %s", js)
	}
	if obs.DerivedStatus != DerivedStatusError || obs.StatusReason != "ScaledObjectCheckFailed" {
		t.Errorf("상태 %s %s", obs.DerivedStatus, obs.StatusReason)
	}
	// Knative Service 는 core Service 와 섞이지 않는다
	if k := informer.KindOf(schema.GroupVersionResource{Group: "serving.knative.dev", Version: "v1", Resource: "services"}); k != "Service.serving.knative.dev" {
		t.Errorf("Knative %q", k)
	}
	if k := informer.KindOf(schema.GroupVersionResource{Version: "v1", Resource: "services"}); k != "Service" {
		t.Errorf("core %q", k)
	}
}
