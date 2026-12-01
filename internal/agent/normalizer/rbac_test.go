package normalizer

import (
	"encoding/json"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func TestRBACExtractors(t *testing.T) {
	for name, c := range map[string]struct {
		extract    extractorFn
		in         string
		has, hides []string
	}{
		"Secret 이름은 싣지 않는다": {extractRole, `{"rules":[{"apiGroups":[""],"resources":["secrets"],"verbs":["get"],"resourceNames":["db-password","tls"]}]}`,
			[]string{`"nameCount":2`, `"secrets"`}, []string{"db-password", "resourceNames"}},
		"다른 리소스가 섞여 있어도": {extractRole, `{"rules":[{"resources":["serviceaccounts","secrets"],"verbs":["get"],"resourceNames":["db-password"]}]}`,
			[]string{`"nameCount":1`}, []string{"db-password"}},
		"와일드카드여도":      {extractRole, `{"rules":[{"resources":["*"],"verbs":["*"],"resourceNames":["db-password"]}]}`, []string{`"nameCount":1`}, []string{"db-password"}},
		"하위 리소스와 CRD도": {extractRole, `{"rules":[{"resources":["secrets/x","externalsecrets","configmaps"],"verbs":["get"],"resourceNames":["db-password"]}]}`, nil, []string{"db-password"}},
		"리소스가 없어도":     {extractRole, `{"rules":[{"verbs":["get"],"resourceNames":["db-password"]}]}`, []string{`"nameCount":1`}, []string{"db-password"}},
		"bind 할 역할의 이름은 싣는다": {extractRole, `{"aggregationRule":{},"rules":[{"resources":["clusterroles"],"verbs":["bind"],"resourceNames":["view"]}]}`,
			[]string{`"resourceNames":["view"]`, `"aggregated":true`}, nil},
		"바인딩": {extractBinding, `{"roleRef":{"apiGroup":"x","kind":"ClusterRole","name":"admin"},"subjects":[{"kind":"ServiceAccount","name":"a","namespace":"b","extra":"db-password"}]}`,
			[]string{`"roleRef":{"kind":"ClusterRole","name":"admin"}`, `"subjects":[{"kind":"ServiceAccount","name":"a","namespace":"b"}]`}, []string{"db-password"}},
		"받는 사람이 없는 바인딩": {extractBinding, `{"roleRef":{"kind":"Role","name":"r"}}`, []string{`"subjects":[]`}, nil},
	} {
		var obj unstructured.Unstructured
		if err := json.Unmarshal([]byte(c.in), &obj.Object); err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(c.extract(&obj))
		if err != nil {
			t.Fatal(err)
		}
		for _, v := range c.has {
			if !strings.Contains(string(raw), v) {
				t.Errorf("%s: %s 가 없다: %s", name, v, raw)
			}
		}
		for _, v := range c.hides {
			if strings.Contains(string(raw), v) {
				t.Errorf("%s: %s 가 실렸다: %s", name, v, raw)
			}
		}
	}
	// 어노테이션에는 last-applied 처럼 원본의 사본이 있을 수 있다.
	for _, kind := range []string{"Role", "ClusterRole", "RoleBinding", "ClusterRoleBinding"} {
		if !annotationsDenied[kind] {
			t.Errorf("%s 의 어노테이션을 싣는다", kind)
		}
	}
}
