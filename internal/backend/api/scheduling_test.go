package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func schedRow(uid, kind, name, raw string) store.ResourceRow {
	r := row(uid, kind, map[string]string{"Pod": "demo"}[kind], name, "healthy")
	r.StatusJSON = json.RawMessage(raw)
	return r
}

const bigNode = `{"meta":{"labels":{"disk":"ssd","gen":"3"}},"status":{"allocatable":{"cpu":"4","memory":"8Gi","pods":"10"}}}`

func TestExplainScheduling(t *testing.T) {
	affinity := func(terms string) string {
		return `{"spec":{"scheduling":{"requests":{}},"affinity":{"nodeAffinity":{"requiredDuringSchedulingIgnoredDuringExecution":{"nodeSelectorTerms":[` + terms + `]}}}}}`
	}
	tainted := func(effect string) string {
		return `{"spec":{"taints":[{"key":"gpu","value":"yes","effect":"` + effect + `"}]},"status":{"allocatable":{"cpu":"4"}}}`
	}
	cordoned := `{"spec":{"unschedulable":true,"taints":[{"key":"node.kubernetes.io/unschedulable","effect":"NoSchedule"}]},"status":{"allocatable":{"cpu":"4"}}}`
	many := make([]string, maxLabels)
	for i := range many {
		many[i] = fmt.Sprintf(`"l%d":"x"`, i)
	}
	capped := `{"meta":{"labels":{` + strings.Join(many, ",") + `}},"status":{"allocatable":{"cpu":"4"}}}`
	other := func(requests string) string {
		return `{"spec":{"nodeName":"n1","scheduling":{` + requests + `}},"status":{"phase":"Running"}}`
	}
	for _, c := range []struct {
		name, pod, node, other string
		hidden                 bool // 볼 수 없는 Pod 가 있다
		want, code             string
	}{
		{"조건 없음", `{"spec":{"scheduling":{"requests":{}}}}`, bigNode, "", false, schedPassed, ""},
		{"라벨이 맞음", `{"spec":{"nodeSelector":{"disk":"ssd"},"scheduling":{"requests":{}}}}`, bigNode, "", false, schedPassed, ""},
		{"라벨이 다름", `{"spec":{"nodeSelector":{"disk":"hdd"},"scheduling":{"requests":{}}}}`, bigNode, "", false, schedExcluded, "nodeSelector"},
		{"라벨이 잘렸을 수 있음", `{"spec":{"nodeSelector":{"disk":"hdd"},"scheduling":{"requests":{}}}}`, capped, "", false, schedUnknown, "nodeSelector"},
		{"묶음 하나만 맞으면 됨", affinity(`{"matchExpressions":[{"key":"disk","operator":"In","values":["hdd"]}]},{"matchExpressions":[{"key":"gen","operator":"Gt","values":["2"]}]}`), bigNode, "", false, schedPassed, ""},
		{"묶음 안은 모두 맞아야 함", affinity(`{"matchExpressions":[{"key":"disk","operator":"Exists"},{"key":"gen","operator":"NotIn","values":["3"]}]}`), bigNode, "", false, schedExcluded, "nodeAffinity"},
		{"빈 묶음은 맞지 않음", affinity(`{}`), bigNode, "", false, schedExcluded, "nodeAffinity"},
		{"DaemonSet 의 노드 이름", affinity(`{"matchFields":[{"key":"metadata.name","operator":"In","values":["n2"]}]}`), bigNode, "", false, schedExcluded, "nodeAffinity"},
		{"모르는 연산자", affinity(`{"matchExpressions":[{"key":"disk","operator":"Near","values":["x"]}]}`), bigNode, "", false, schedUnknown, "nodeAffinity"},
		{"너무 큰 affinity", `{"spec":{"affinityOmitted":true,"scheduling":{"requests":{}}}}`, bigNode, "", false, schedUnknown, "nodeAffinity"},
		{"테인트", `{"spec":{"scheduling":{"requests":{}}}}`, tainted("NoSchedule"), "", false, schedExcluded, "taint"},
		{"NoExecute 도 막음", `{"spec":{"scheduling":{"requests":{}}}}`, tainted("NoExecute"), "", false, schedExcluded, "taint"},
		{"선호 테인트는 막지 않음", `{"spec":{"scheduling":{"requests":{}}}}`, tainted("PreferNoSchedule"), "", false, schedPassed, ""},
		{"테인트를 허용", `{"spec":{"tolerations":[{"key":"gpu","operator":"Exists"}],"scheduling":{"requests":{}}}}`, tainted("NoSchedule"), "", false, schedPassed, ""},
		{"값이 다르면 허용이 아님", `{"spec":{"tolerations":[{"key":"gpu","value":"no"}],"scheduling":{"requests":{}}}}`, tainted("NoSchedule"), "", false, schedExcluded, "taint"},
		{"모르는 허용 연산자", `{"spec":{"tolerations":[{"key":"gpu","operator":"Gt","value":"1"}],"scheduling":{"requests":{}}}}`, tainted("NoSchedule"), "", false, schedUnknown, "taint"},
		{"cordon", `{"spec":{"scheduling":{"requests":{}}}}`, cordoned, "", false, schedExcluded, "cordon"},
		{"cordon 을 허용", `{"spec":{"tolerations":[{"operator":"Exists"}],"scheduling":{"requests":{}}}}`, cordoned, "", false, schedPassed, ""},
		{"딱 맞는 자리", `{"spec":{"scheduling":{"requests":{"cpu":"1"}}}}`, bigNode, other(`"requests":{"cpu":"3"}`), false, schedPassed, ""},
		{"CPU 부족", `{"spec":{"scheduling":{"requests":{"cpu":"1001m"}}}}`, bigNode, other(`"requests":{"cpu":"3"}`), false, schedExcluded, "resources"},
		{"노드에 없는 자원", `{"spec":{"scheduling":{"requests":{"nvidia.com/gpu":"1"}}}}`, bigNode, "", false, schedExcluded, "resources"},
		{"끝난 Pod 는 자리를 차지하지 않음", `{"spec":{"scheduling":{"requests":{"cpu":"4"}}}}`, bigNode, strings.Replace(other(`"requests":{"cpu":"3"}`), "Running", "Succeeded", 1), false, schedPassed, ""},
		{"Pod 수가 가득 참", `{"spec":{"scheduling":{"requests":{}}}}`, `{"status":{"allocatable":{"pods":"1"}}}`, other(`"requests":{}`), false, schedExcluded, "resources"},
		{"요청량을 모르는 Pod 가 있음", `{"spec":{"scheduling":{"requests":{"cpu":"1"}}}}`, bigNode, other(""), false, schedUnknown, "resources"},
		{"내용을 모르는 Pod 가 있음", `{"spec":{"scheduling":{"requests":{"cpu":"1"}}}}`, bigNode, `x`, false, schedUnknown, "resources"},
		{"볼 수 없는 Pod 가 있음", `{"spec":{"scheduling":{"requests":{"cpu":"1"}}}}`, bigNode, "", true, schedUnknown, "resources"},
		{"일부만 봐도 부족은 확실함", `{"spec":{"scheduling":{"requests":{"cpu":"2"}}}}`, bigNode, other(`"requests":{"cpu":"3"}`), true, schedExcluded, "resources"},
		{"수집 전의 Pod", `{"spec":{}}`, bigNode, "", false, schedUnknown, "resources"},
		{"잘린 노드", `{"spec":{"scheduling":{"requests":{}}}}`, "", "", false, schedUnknown, "data"},
	} {
		rows := []store.ResourceRow{schedRow("p", "Pod", "p", c.pod), schedRow("n", "Node", "n1", c.node)}
		if c.other != "" {
			rows = append(rows, schedRow("o", "Pod", "o", c.other))
		}
		got := explainScheduling(NewState(t0, rows), rows[0], !c.hidden).Nodes[0]
		code := ""
		if len(got.Checks) > 0 {
			code = got.Checks[0].Code
		}
		if got.Result != c.want || code != c.code || len(got.Checks) > 1 {
			t.Errorf("%s: %+v, 기대 %s %s", c.name, got, c.want, c.code)
		}
	}
}

func TestSchedulingAPI(t *testing.T) {
	// 이미 배정된 Pod 는 자기 요청량을 빼고 계산해야 한다.
	pod := schedRow("p", "Pod", "p", `{"spec":{"nodeName":"n1","schedulerName":"own","uses":{"persistentVolumeClaims":["data"]},"scheduling":{"requests":{"cpu":"3"},"hostPorts":true},
		"affinity":{"podAntiAffinity":{"requiredDuringSchedulingIgnoredDuringExecution":[{"topologyKey":"kubernetes.io/hostname"}]}}},"status":{"phase":"Running"}}`)
	s, h := newTestServer(&fakeReader{rows: []store.ResourceRow{pod, schedRow("n", "Node", "n1", bigNode)}})
	var out schedResponse
	if code := get(t, h, "/api/v1/resources/p/scheduling", &out); code != 200 || out.Partial || len(out.Nodes) != 1 ||
		!out.Nodes[0].Current || out.Nodes[0].Result != schedPassed || len(out.NotChecked) != 4 {
		t.Errorf("%d %+v", code, out)
	}
	if code := get(t, h, "/api/v1/resources/n/scheduling", nil); code != 400 {
		t.Errorf("Node 인데 %d", code)
	}
	if code := get(t, h, "/api/v1/resources/none/scheduling", nil); code != 404 {
		t.Errorf("없는 Pod 인데 %d", code)
	}
	s.Authz = &fixedScope{scope: scopeOf(t, "Pod")}
	out = schedResponse{}
	if get(t, h, "/api/v1/resources/p/scheduling", &out); !out.Partial {
		t.Error("노드를 모두 볼 수 없는데 알리지 않았다")
	}
}
