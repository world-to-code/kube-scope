package normalizer

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func parseObj(t *testing.T, s string) *unstructured.Unstructured {
	t.Helper()
	u := &unstructured.Unstructured{}
	if err := json.Unmarshal([]byte(s), &u.Object); err != nil {
		t.Fatal(err)
	}
	return u
}

func asJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestExtractCiliumPolicy(t *testing.T) {
	got := asJSON(t, extractCiliumPolicy(parseObj(t, `{
	 "spec":{"endpointSelector":{"matchLabels":{"app":"a"}},"description":"x","ingress":[{}],
	  "egress":[{"toFQDNs":[{"matchName":"example.com"}],"toRequires":[{}],
	   "toPorts":[{"ports":[{"port":"443"}],"terminatingTLS":{"secret":{"name":"tls"}},
	    "rules":{"http":[{"headers":["Authorization: TOPSECRET"]}]}}]}]},
	 "specs":[{"endpointSelector":{},"enableDefaultDeny":{"egress":false},"egressDeny":[{"toEntities":["world"]}]}]}`)))
	for _, want := range []string{`"ingress":[{}]`, `"l7":["http"]`, `"other":["toRequires"]`, `"matchName":"example.com"`, `"port":"443"`,
		`"egressDeny":[{"toEntities":["world"]}]`, `"enableDefaultDeny":{"egress":false}`} {
		if !strings.Contains(got, want) {
			t.Errorf("%s 가 없다: %s", want, got)
		}
	}
	for _, no := range []string{"TOPSECRET", "Authorization", "tls", "description"} {
		if strings.Contains(got, no) {
			t.Errorf("%s 가 실렸다: %s", no, got)
		}
	}
}

func TestExtractPolicyReport(t *testing.T) {
	var results []string
	for i := range maxReportResults + 5 {
		results = append(results, fmt.Sprintf(`{"policy":"p%02d","result":"pass","message":"TOPSECRET","properties":{"a":"TOPSECRET"},"timestamp":{"seconds":%d}}`, i, i))
	}
	results = append(results, `{"policy":"zz","rule":"r","result":"fail","source":"Kyverno","message":"TOPSECRET"}`)
	out := extractPolicyReport(parseObj(t, `{"scope":{"kind":"Pod","name":"a","namespace":"n","uid":"u","apiVersion":"v1"},"results":[`+strings.Join(results, ",")+`]}`))
	list := out["results"].([]interface{})
	if len(list) != maxReportResults || out["resultsOmitted"] != int64(6) || list[0].(map[string]interface{})["policy"] != "zz" {
		t.Fatalf("위반이 먼저 남아야 한다: %d개, %v, %v", len(list), out["resultsOmitted"], list[0])
	}
	if got := asJSON(t, out); strings.Contains(got, "TOPSECRET") || strings.Contains(got, "timestamp") || !strings.Contains(got, `"uid":"u"`) {
		t.Fatalf("결과: %s", got)
	}
}

func TestExtractAdmissionPolicy(t *testing.T) {
	got := asJSON(t, extractAdmissionPolicy(parseObj(t, `{"spec":{"validationActions":["Audit"],"attestors":[{"cosign":{"key":"KEY"}}],
	 "matchConstraints":{"resourceRules":[{"resources":["pods"]},{"resources":["jobs","pods"]}]},"validations":[{"expression":"EXPR"}]}}`)))
	if got != `{"spec":{"resources":["jobs","pods"],"validationActions":["Audit"]}}` {
		t.Fatalf("결과: %s", got)
	}
}

func TestExtractKyvernoPolicy(t *testing.T) {
	// 기본 Enforce, 규칙의 failureAction 이 먼저. 바꾸기 규칙은 빼고, 패턴·서명은 버린다.
	got := asJSON(t, extractKyvernoPolicy(parseObj(t, `{"spec":{"validationFailureAction":"Enforce","rules":[
	 {"name":"a","match":{"any":[{"resources":{"kinds":["Pod","apps/v1/Deployment"]}}]},"validate":{"pattern":{"SECRET":"x"}}},
	 {"name":"b","match":{"resources":{"kinds":["Job"]}},"validate":{"failureAction":"Audit","message":"m"}},
	 {"name":"c","match":{"all":[{"resources":{"kinds":["Secret"]}}]},"mutate":{"patchStrategicMerge":{}}},
	 {"name":"d","match":{"any":[{"resources":{"kinds":["*/Pod"]}}]},"verifyImages":[{"attestors":[{"entries":[{"keys":{"publicKeys":"KEY"}}]}]}]}]}}`)))
	if got != `{"spec":{"resources":["Deployment","Job","Pod"],"validationActions":["Audit","Deny"]}}` {
		t.Fatalf("결과: %s", got)
	}
	// 동작을 정하지 않으면 Audit, 검사 규칙이 없으면 비운다
	if got := asJSON(t, extractKyvernoPolicy(parseObj(t, `{"spec":{"rules":[{"match":{"resources":{"kinds":["Pod"]}},"validate":{}}]}}`))); got != `{"spec":{"resources":["Pod"],"validationActions":["Audit"]}}` {
		t.Fatalf("기본값: %s", got)
	}
	if got := asJSON(t, extractKyvernoPolicy(parseObj(t, `{"spec":{"rules":[{"generate":{}}]}}`))); got != `{"spec":{}}` {
		t.Fatalf("만들기만: %s", got)
	}
	for in, want := range map[string]string{"Pod": "Pod", "v1/Pod": "Pod", "apps/v1/Deployment": "Deployment", "Pod/exec": "Pod/exec", "v1/Pod/exec": "Pod/exec", "*": "*", "*/Pod": "Pod"} {
		if got := kyvernoKind(in); got != want {
			t.Errorf("kyvernoKind(%q) = %q, 원하는 것 %q", in, got, want)
		}
	}
}

func TestExtractPodSecurity(t *testing.T) {
	out := extractPodSecurity(parseObj(t, `{"spec":{"hostPID":true,"volumes":[{"name":"h","hostPath":{"path":"/private"}}],
	 "securityContext":{"runAsNonRoot":true,"runAsUser":1000,"seccompProfile":{"type":"RuntimeDefault"}},
	 "containers":[{"name":"a","env":[{"name":"X","value":"TOPSECRET"}],"ports":[{"containerPort":80,"hostPort":80}],
	   "securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"],"add":["SYS_ADMIN","CHOWN"]}}},
	  {"name":"b","securityContext":{"privileged":true,"runAsNonRoot":false,"runAsUser":0,"seccompProfile":{"type":"Unconfined"}}}],
	 "initContainers":[{"name":"i"}]}}`).Object)
	got := asJSON(t, out)
	for _, want := range []string{`"hostPID":true`, `"hostPath":true`,
		`{"capAdd":["CHOWN","SYS_ADMIN"],"capDrop":["ALL"],"hostPort":true,"name":"a","noPrivilegeEscalation":true,"runAsNonRoot":true,"runAsUser":1000,"seccomp":"RuntimeDefault"}`,
		`{"name":"b","privileged":true,"runAsNonRoot":false,"runAsUser":0,"seccomp":"Unconfined"}`,
		`{"init":true,"name":"i",`} {
		if !strings.Contains(got, want) {
			t.Errorf("%s 가 없다: %s", want, got)
		}
	}
	if strings.Contains(got, "/private") || strings.Contains(got, "TOPSECRET") {
		t.Errorf("경로나 환경 변수 값이 실렸다: %s", got)
	}
	if got := asJSON(t, extractPodSecurity(map[string]interface{}{})); got != `{"containers":[]}` {
		t.Errorf("빈 Pod 도 수집했다는 표시가 있어야 한다: %s", got)
	}
}

// 관리자 정책은 우선순위, 대상, 규칙만 남긴다.
func TestExtractAdminPolicy(t *testing.T) {
	got := asJSON(t, extractAdminPolicy(parseObj(t, `{"metadata":{"name":"a","annotations":{"x":"y"}},
	 "spec":{"priority":10,"subject":{"namespaces":{}},"ingress":[{"name":"r","action":"Deny","from":[{"namespaces":{}}]}],"egress":[]},
	 "status":{"conditions":[]}}`)))
	if got != `{"spec":{"egress":[],"ingress":[{"action":"Deny","from":[{"namespaces":{}}],"name":"r"}],"priority":10,"subject":{"namespaces":{}}}}` {
		t.Fatal(got)
	}
}

// Calico 정책은 계층·순서·대상·규칙을 남기고, HTTP 조건은 있었다는 것만 남긴다. 기본 NetworkPolicy 와 섞이지 않게 그룹을 붙여 저장한다.
func TestExtractCalicoPolicy(t *testing.T) {
	got := asJSON(t, extractCalicoPolicy(parseObj(t, `{"spec":{"tier":"security","order":10,"selector":"app == 'db'","types":["Ingress"],
	 "ingress":[{"action":"Allow","protocol":"TCP","source":{"selector":"app == 'web'"},"destination":{"ports":[5432]},"http":{"paths":[{"exact":"/secret"}]}}]}}`)))
	for _, want := range []string{`"tier":"security"`, `"order":10`, `"l7":true`, `"ports":[5432]`, `"selector":"app == 'web'"`} {
		if !strings.Contains(got, want) {
			t.Errorf("%s 가 없다: %s", want, got)
		}
	}
	if strings.Contains(got, "/secret") {
		t.Errorf("HTTP 조건의 내용이 남았다: %s", got)
	}
	gvr := schema.GroupVersionResource{Group: "crd.projectcalico.org", Version: "v1", Resource: "networkpolicies"}
	if k := kindFor(gvr, parseObj(t, `{"kind":"NetworkPolicy"}`)); k != "NetworkPolicy.crd.projectcalico.org" {
		t.Errorf("종류 %s", k)
	}
}

// Antrea 정책은 계층·우선순위·대상·규칙을 남기고, L7 조건은 있었다는 것만 남긴다.
func TestExtractAntreaPolicy(t *testing.T) {
	got := asJSON(t, extractAntreaPolicy(parseObj(t, `{"spec":{"tier":"securityops","priority":5,"appliedTo":[{"podSelector":{}}],
	 "ingress":[{"name":"r","action":"Drop","from":[{"group":"g"}],"ports":[{"protocol":"TCP","port":22}],"l7Protocols":[{"http":{"path":"/secret"}}]}]}}`)))
	for _, want := range []string{`"tier":"securityops"`, `"priority":5`, `"l7Protocols":true`, `"group":"g"`, `"port":22`} {
		if !strings.Contains(got, want) {
			t.Errorf("%s 가 없다: %s", want, got)
		}
	}
	if strings.Contains(got, "/secret") {
		t.Errorf("L7 조건의 내용이 남았다: %s", got)
	}
}
