package access

import (
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"sigs.k8s.io/yaml"
)

func TestChangePermissions(t *testing.T) {
	web := Scope{Namespace: "shop", Group: "apps", Resource: "deployments", Name: "web"}
	grant := func(p Permission, sc Scope, life time.Duration) Grant {
		g := Grant{User: "root", Permission: p, Scope: sc}
		if life != 0 {
			g.Expires = now.Add(life)
		}
		return g
	}
	s := state(nil)
	// root 는 받지 않아도 모두 할 수 있다 (Secret 은 빼고). 다른 사람은 받은 것만 한다.
	for p := range Catalog {
		if s.Can("root", p, web) != RootHas(p) || s.Can("dev", p, web) {
			t.Errorf("%s: root %v, dev %v", p, s.Can("root", p, web), s.Can("dev", p, web))
		}
	}
	for life, expect := range map[time.Duration]error{0: ErrInvalid, MaxChange + time.Second: ErrInvalid, MaxChange: nil, time.Hour: nil} {
		_, err := s.Issue("root", grant(WorkloadRestart, web, life))
		want(t, "재시작 "+life.String(), err, expect)
	}
	_, err := s.Issue("root", grant(ResourceView, web, 0))
	want(t, "보기는 만료 없이", err, nil)

	g := grant(WorkloadRestart, web, time.Hour)
	g.ID, g.User = "g", "dev"
	s = state(nil, g)
	other := web
	other.Name = "api"
	if !s.Can("dev", WorkloadRestart, web) || s.Can("dev", WorkloadRestart, other) || s.Can("dev", WorkloadScale, web) {
		t.Error("받은 것만 할 수 있어야 한다")
	}
	g.Expires = now.Add(-time.Second)
	if state(nil, g).Can("dev", WorkloadRestart, web) {
		t.Error("만료된 권한을 쓴다")
	}
}

// 바꾸는 동작은 빠짐없이 Change 여야 하고, 보는 권한이 바꾸는 권한을 포함하면 안 된다.
func TestChangeCatalog(t *testing.T) {
	for p, info := range Catalog {
		changes := strings.HasSuffix(string(p), ".create") || strings.HasSuffix(string(p), ".patch") || strings.HasSuffix(string(p), ".delete") ||
			strings.HasSuffix(string(p), ".edit") || strings.HasSuffix(string(p), ".exec") || strings.HasSuffix(string(p), ".scale") || strings.HasSuffix(string(p), ".restart") || strings.HasSuffix(string(p), ".cordon") || strings.HasSuffix(string(p), ".drain") ||
			p == NodeLogs || p == NodeShell || p == TerminalKubectl // 읽기지만 kubelet API 로 가는 문이라, 셸은 노드 root 라, kubectl 은 그 사람의 신원으로 API 를 그대로 불러 만료를 꼭 정한다
		if !info.Management && changes != info.Change {
			t.Errorf("%s: Change=%v", p, info.Change)
		}
		for q, other := range Catalog {
			if !info.Change && other.Change && Implies(p, q) {
				t.Errorf("%s 가 %s 를 포함한다", p, q)
			}
		}
	}
}

// 코드, 정책, 관리기의 RBAC, 사용자 역할에 있는 역할 이름이 같아야 한다.
func TestRoleLists(t *testing.T) {
	for _, path := range []string{"kubescope-access/policy.yaml", "kubescope-access/manager.yaml", "kubescope-live/rbac.yaml"} {
		raw, err := os.ReadFile("../../../deploy/" + path)
		if err != nil {
			t.Fatal(err)
		}
		for role := range RoleResources {
			if !strings.Contains(string(raw), role) {
				t.Errorf("%s 에 역할 %s 가 없다", path, role)
			}
		}
	}
	// 역할이 다루는 리소스가 사용자 역할 파일과 같아야 한다 (하위 리소스는 뺀다).
	raw, err := os.ReadFile("../../../deploy/kubescope-live/rbac.yaml")
	if err != nil {
		t.Fatal(err)
	}
	inFile := map[string][]string{}
	for _, doc := range strings.Split(string(raw), "\n---\n") {
		var v struct {
			Kind     string
			Metadata struct{ Name string }
			Rules    []struct{ APIGroups, Resources []string }
		}
		if err := yaml.Unmarshal([]byte(doc), &v); err != nil {
			t.Fatal(err)
		}
		if v.Kind != "ClusterRole" || !strings.HasPrefix(v.Metadata.Name, "kubescope-user-") {
			continue
		}
		for _, r := range v.Rules {
			for _, g := range r.APIGroups {
				for _, res := range r.Resources {
					if !strings.Contains(res, "/") {
						inFile[v.Metadata.Name] = append(inFile[v.Metadata.Name], g+"/"+res)
					}
				}
			}
		}
	}
	for role, list := range RoleResources {
		got := slices.Sorted(slices.Values(slices.Compact(slices.Sorted(slices.Values(inFile[role])))))
		if want := slices.Sorted(slices.Values(list)); !slices.Equal(got, want) {
			t.Errorf("%s: 파일 %v, 코드 %v", role, got, want)
		}
		delete(inFile, role)
	}
	if len(inFile) > 0 {
		t.Errorf("코드에 없는 역할: %v", inFile)
	}
	// 관리기의 정책은 표시 역할을 보호하는 네임스페이스에만 허용한다.
	policy, err := os.ReadFile("../../../deploy/kubescope-access/policy.yaml")
	if err != nil || !strings.Contains(string(policy), "variables.role != '"+RoleRoot+"' || variables.ns in ['"+strings.Join(Protected, "', '")+"']") {
		t.Errorf("관리기 정책의 표시 역할 규칙이 다르다: %v", err)
	}
	raw, err = os.ReadFile("../../../deploy/kubescope-live/changes-policy.yaml")
	if err != nil || !strings.Contains(string(raw), "['"+strings.Join(Protected, "', '")+"']") || !strings.Contains(string(raw), "check('kubescope-root')") {
		t.Errorf("변경 정책이 막는 네임스페이스가 다르다: %v", err)
	}
}
