package api

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestRisks(t *testing.T) {
	for _, c := range []struct{ name, rules, want string }{
		{"모든 것", `[{"apiGroups":[""],"resources":["secrets"],"verbs":["get"]},{"apiGroups":["*"],"resources":["*"],"verbs":["*"]}]`, "[{all false}]"},
		{"보기만", `[{"apiGroups":["","apps"],"resources":["pods","deployments","pods/log"],"verbs":["get","list","watch"]}]`, "[]"},
		{"모든 리소스를 읽으면 Secret 도 읽는다. GET 으로 exec 도 된다", `[{"apiGroups":["*"],"resources":["*"],"verbs":["get"]}]`, "[{secrets false} {exec false} {nodes false}]"},
		{"core 의 모든 리소스를 만든다", `[{"apiGroups":[""],"resources":["*"],"verbs":["create"]}]`, "[{tokens false} {exec false} {nodes false} {workloads false}]"},
		{"다른 그룹의 secrets 는 아니다", `[{"apiGroups":["x.io"],"resources":["secrets"],"verbs":["*"]}]`, "[]"},
		{"pods 만으로는 exec 이 아니다", `[{"apiGroups":[""],"resources":["pods"],"verbs":["get"]}]`, "[]"},
		{"하위 리소스의 와일드카드", `[{"apiGroups":[""],"resources":["*/exec"],"verbs":["create"]}]`, "[{exec false}]"},
		{"이름으로 좁힌 bind", `[{"apiGroups":["rbac.authorization.k8s.io"],"resources":["clusterroles"],"verbs":["bind"],"nameCount":2}]`, "[{rbac true}]"},
		{"하나라도 좁히지 않았으면", `[{"apiGroups":[""],"resources":["secrets"],"verbs":["get"],"nameCount":1},{"apiGroups":[""],"resources":["secrets"],"verbs":["list"]}]`, "[{secrets false}]"},
		{"이름으로 좁힌 와일드카드는 전부가 아니다", `[{"apiGroups":["*"],"resources":["*"],"verbs":["*"],"nameCount":1}]`,
			"[{rbac true} {impersonate true} {tokens true} {secrets true} {exec true} {nodes true} {workloads true}]"},
		{"배치 작업 만들기", `[{"apiGroups":["batch"],"resources":["jobs"],"verbs":["create"]}]`, "[{workloads false}]"},
		{"URL 규칙", `[{"nonResourceURLs":["*"],"verbs":["*"]}]`, "[]"},
	} {
		var rules []RBACRule
		if err := json.Unmarshal([]byte(c.rules), &rules); err != nil {
			t.Fatal(err)
		}
		if got := fmt.Sprint(risksOf(rules)); got != c.want {
			t.Errorf("%s: %s, 기대 %s", c.name, got, c.want)
		}
	}
}

func rbacRows() []store.ResourceRow {
	return []store.ResourceRow{
		rawRow("cr", "ClusterRole", "", "edit", `{"spec":{"rules":[{"apiGroups":[""],"resources":["secrets"],"verbs":["get"]}]}}`),
		rawRow("r", "Role", "shop", "edit", `{"spec":{"rules":[]}}`),
		rawRow("idle", "Role", "shop", "idle", `{"spec":{"rules":[]}}`),
		rawRow("b1", "RoleBinding", "shop", "b1", `{"spec":{"roleRef":{"kind":"ClusterRole","name":"edit"},"subjects":[{"kind":"User","name":"kim"}]}}`),
		rawRow("b2", "RoleBinding", "shop", "b2", `{"spec":{"roleRef":{"kind":"Role","name":"edit"}}}`),
		rawRow("b3", "RoleBinding", "bank", "b3", `{"spec":{"roleRef":{"kind":"Role","name":"edit"},"subjects":[]}}`),
		rawRow("b4", "ClusterRoleBinding", "", "b4", `{"spec":{"roleRef":{"kind":"ClusterRole","name":"edit"},"subjects":[]}}`),
	}
}

func TestRBACState(t *testing.T) {
	st := NewState(time.Now(), rbacRows())
	if len(st.Rows) != 0 || len(st.summaries) != 0 {
		t.Errorf("목록과 그래프에 RBAC 이 들어갔다: %d", len(st.Rows))
	}
	all := st.RBAC(nil)
	got := ""
	for _, b := range all.Bindings {
		got += b.UID + "=" + b.Role + " "
	}
	// 같은 이름이어도 Role 과 ClusterRole, 다른 네임스페이스의 Role 을 구별한다.
	if got != "b4=cr b3= b1=cr b2=r " || !all.Collected {
		t.Errorf("바인딩: %s %v", got, all.Collected)
	}
	if len(all.Roles) != 2 || all.Roles[0].UID != "cr" || fmt.Sprint(all.Roles[0].Risks) != "[{secrets false}]" || all.Roles[1].UID != "r" {
		t.Errorf("역할: %+v", all.Roles)
	}
	shop := "shop"
	if v := st.RBAC(&shop); len(v.Bindings) != 3 { // 클러스터 전체의 바인딩은 어느 네임스페이스에나 적용된다
		t.Errorf("shop: %+v", v.Bindings)
	}
	raw, _ := json.Marshal(NewState(time.Now(), nil).RBAC(nil))
	var empty map[string]any
	if err := json.Unmarshal(raw, &empty); err != nil || empty["collected"] != false || empty["roles"] == nil || empty["bindings"] == nil {
		t.Errorf("수집하지 않았을 때: %s", raw)
	}
}

func TestRBACIsForRoot(t *testing.T) {
	f := &fakeReader{rows: rbacRows()}
	s, h := newTestServer(f)
	scope := func(user string) *store.Scope {
		var grants []access.Grant
		for i, ns := range []string{access.Any, ""} {
			grants = append(grants, access.Grant{ID: fmt.Sprint(i), User: "u", Permission: access.ResourceHistory,
				Scope: access.Scope{Namespace: ns, Group: access.Any, Resource: access.Any, Name: access.Any}})
		}
		sc, err := store.NewAccessScope(access.NewState(time.Now(), []access.Unit{{ID: "t"}},
			[]access.User{{ID: "u", Unit: "t"}, {ID: "root", Unit: "t", Root: true}}, nil, nil, grants), user)
		if err != nil {
			t.Fatal(err)
		}
		return sc
	}
	s.Authz = &fixedScope{scope: scope("u")}
	if code := get(t, h, "/api/v1/security/rbac", nil); code != 403 || f.stateCalls != 0 {
		t.Errorf("모든 것을 볼 수 있는 사용자: %d, 읽은 횟수 %d", code, f.stateCalls)
	}
	s.Authz = &fixedScope{scope: scope("root")}
	var out RBAC
	if code := get(t, h, "/api/v1/security/rbac?namespace=shop", &out); code != 200 || len(out.Bindings) != 3 {
		t.Errorf("최고 관리자: %d %+v", code, out.Bindings)
	}
}

func TestRBACUsage(t *testing.T) {
	rows := append(rbacRows(), rawRow("b5", "RoleBinding", "shop", "b5", `{"spec":{"roleRef":{"kind":"ClusterRole","name":"edit"},"subjects":[{"kind":"ServiceAccount","name":"ci"},{"kind":"User","name":"lee"}]}}`))
	f := &fakeReader{rows: rows, k8sAudit: []store.K8sAudit{
		{At: t0.Add(-40 * 24 * time.Hour), User: "kim"}, // 30일 밖
		{At: t0.Add(-2 * time.Hour), User: "system:serviceaccount:shop:ci"},
		{At: t0.Add(-time.Hour), User: "nobody"}, // 강한 권한이 없는 사람은 묻지 않는다
	}}
	_, h := newTestServer(f)
	var out RBACUsage
	if code := get(t, h, "/api/v1/security/rbac/usage", &out); code != 200 {
		t.Fatalf("code %d", code)
	}
	if !out.Collected || out.Days != 30 || len(out.Last) != 1 || !out.Last["ServiceAccount:shop/ci"].Equal(t0.Add(-2*time.Hour)) {
		t.Errorf("마지막 사용: %+v", out)
	}
	// 감사 기록이 3일 치만 있으면 3일로 줄여 말한다
	f.k8sAudit = []store.K8sAudit{{At: t0.Add(-3 * 24 * time.Hour), User: "lee"}}
	if code := get(t, h, "/api/v1/security/rbac/usage", &out); code != 200 || out.Days != 3 || !out.Last["User:lee"].Equal(t0.Add(-3*24*time.Hour)) {
		t.Errorf("짧은 기록: %d %+v", code, out)
	}
	// 감사 기록이 없으면 Collected 가 false
	f.k8sAudit = nil
	if code := get(t, h, "/api/v1/security/rbac/usage", &out); code != 200 || out.Collected {
		t.Errorf("기록 없음: %+v", out)
	}
}
