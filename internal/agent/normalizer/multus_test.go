package normalizer

import (
	"encoding/json"
	"testing"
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
