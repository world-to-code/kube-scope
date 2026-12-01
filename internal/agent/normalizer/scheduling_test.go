package normalizer

import (
	"encoding/json"
	"testing"
)

func TestExtractScheduling(t *testing.T) {
	for _, c := range []struct{ name, pod, want string }{
		{"컨테이너의 합", `{"spec":{"containers":[{"resources":{"requests":{"cpu":"100m","memory":"1Gi"}}},{"resources":{"requests":{"cpu":"1"}}},{}]}}`,
			`{"requests":{"cpu":"1100m","memory":"1Gi"}}`},
		{"초기화 컨테이너가 더 크다", `{"spec":{"containers":[{"resources":{"requests":{"cpu":"100m"}}}],"initContainers":[{"resources":{"requests":{"cpu":"2"}}},{"resources":{"requests":{"cpu":"1"}}}]}}`,
			`{"requests":{"cpu":"2"}}`},
		{"사이드카는 뒤의 초기화와 함께 돈다", `{"spec":{"containers":[{"resources":{"requests":{"cpu":"100m"}}}],"initContainers":[{"resources":{"requests":{"cpu":"1"}}},{"restartPolicy":"Always","resources":{"requests":{"cpu":"200m"}}},{"resources":{"requests":{"cpu":"900m"}}}]}}`,
			`{"requests":{"cpu":"1100m"}}`},
		{"Pod 단위 요청과 overhead", `{"spec":{"resources":{"requests":{"cpu":"2"}},"overhead":{"cpu":"250m"},"containers":[{"resources":{"requests":{"cpu":"100m","memory":"1Gi"}}}]}}`,
			`{"requests":{"cpu":"2250m","memory":"1Gi"}}`},
		{"요청 없음", `{"spec":{"containers":[{}]}}`, `{"requests":{}}`},
		{"읽지 못한 요청은 모름", `{"spec":{"containers":[{"resources":{"requests":{"cpu":"많이"}}}]}}`, `{}`},
		{"계산하지 않는 조건", `{"spec":{"schedulingGates":[{"name":"x"}],"resourceClaims":[{"name":"gpu"}],"topologySpreadConstraints":[{"whenUnsatisfiable":"DoNotSchedule"}],"containers":[{"ports":[{"containerPort":80,"hostPort":80}]}]}}`,
			`{"hostPorts":true,"requests":{},"resourceClaims":true,"schedulingGates":true,"topologySpread":true}`},
		{"선호 조건은 제외 이유가 아니다", `{"spec":{"topologySpreadConstraints":[{"whenUnsatisfiable":"ScheduleAnyway"}],"containers":[{"ports":[{"containerPort":80}]}]}}`, `{"requests":{}}`},
	} {
		var raw map[string]interface{}
		if err := json.Unmarshal([]byte(c.pod), &raw); err != nil {
			t.Fatal(err)
		}
		got, err := json.Marshal(extractScheduling(raw))
		if err != nil || string(got) != c.want {
			t.Errorf("%s: %s, 기대 %s %v", c.name, got, c.want, err)
		}
	}
}
