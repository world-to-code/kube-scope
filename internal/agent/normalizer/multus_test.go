package normalizer

import (
	"encoding/json"
	"testing"

	"k8s.io/apimachinery/pkg/runtime/schema"
)

// Multus 의 보조 네트워크: 붙은 상태가 있으면 그것을, 없으면 요청의 이름만. 주 네트워크와 MAC 은 버린다.
func TestSecondaryNetworks(t *testing.T) {
	status := `[{"name":"cbr0","interface":"eth0","ips":["10.0.0.5"],"default":true},{"name":"shop/macvlan","interface":"net1","ips":["192.168.1.5"],"mac":"aa:bb"}]`
	for name, c := range map[string]struct {
		ann  map[string]string
		want string
	}{
		"상태":      {map[string]string{multusStatus: status, multusNetworks: "macvlan"}, `[{"interface":"net1","ips":["192.168.1.5"],"name":"shop/macvlan"}]`},
		"이름 목록":   {map[string]string{multusNetworks: "a, b@net2"}, `[{"name":"a"},{"interface":"net2","name":"b"}]`},
		"JSON 요청": {map[string]string{multusNetworks: `[{"name":"c","namespace":"x","interface":"net3"}]`}, `[{"interface":"net3","name":"x/c"}]`},
		"없음":      {map[string]string{}, `null`},
	} {
		b, _ := json.Marshal(secondaryNetworks(c.ann))
		if string(b) != c.want {
			t.Errorf("%s: %s", name, b)
		}
	}
}

// Istio 메시: 어노테이션이나 istio-proxy 컨테이너(네이티브 사이드카는 initContainers)로 안다.
func TestMeshMode(t *testing.T) {
	for want, c := range map[string]struct {
		raw string
		ann map[string]string
	}{
		"ambient": {`{}`, map[string]string{"ambient.istio.io/redirection": "enabled"}},
		"sidecar": {`{"spec":{"initContainers":[{"name":"istio-proxy"}]}}`, nil},
		"":        {`{"spec":{"containers":[{"name":"app"}]}}`, nil},
	} {
		var raw map[string]interface{}
		_ = json.Unmarshal([]byte(c.raw), &raw)
		if got := meshMode(raw, c.ann); got != want {
			t.Errorf("%q: %q", want, got)
		}
	}
	f, _ := extractorFor(schema.GroupVersionResource{Group: "security.istio.io", Version: "v1", Resource: "authorizationpolicies"})
	out := f(parseObj(t, `{"spec":{"action":"DENY","selector":{"matchLabels":{"app":"db"}},"rules":[{"from":[{"source":{"namespaces":["shop"]}}],"to":[{"operation":{"paths":["/admin"]}}]}]}}`))
	b, _ := json.Marshal(out["spec"])
	if string(b) != `{"action":"DENY","rules":[{"from":[{"source":{"namespaces":["shop"]}}],"to":[{"operation":{"paths":["/admin"]}}]}],"selector":{"matchLabels":{"app":"db"}}}` {
		t.Fatal(string(b))
	}
}
