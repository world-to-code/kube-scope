package access

import (
	"os"
	"strings"
	"testing"
	"time"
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
	// root 도 직접 받기 전에는 바꿀 수 없다. 보는 것은 된다.
	if s.Can("root", WorkloadRestart, web) || s.Can("root", ClusterRestart, ClusterScope("shop")) || !s.Can("root", ResourceView, web) {
		t.Error("root 가 받지 않은 변경 권한을 쓴다")
	}
	for life, expect := range map[time.Duration]error{0: ErrInvalid, MaxChange + time.Second: ErrInvalid, MaxChange: nil, time.Hour: nil} {
		_, err := s.Issue("root", grant(WorkloadRestart, web, life))
		want(t, "재시작 "+life.String(), err, expect)
		_, err = s.Issue("root", grant(ClusterRestart, ClusterScope(Any), life))
		want(t, "쿠버네티스 재시작 "+life.String(), err, expect)
	}
	_, err := s.Issue("root", grant(ResourceView, web, 0))
	want(t, "보기는 만료 없이", err, nil)

	g := grant(WorkloadRestart, web, time.Hour)
	g.ID = "g"
	s = state(nil, g)
	other := web
	other.Name = "api"
	if !s.Can("root", WorkloadRestart, web) || s.Can("root", WorkloadRestart, other) || s.Can("root", WorkloadScale, web) {
		t.Error("받은 것만 할 수 있어야 한다")
	}
	g.Expires = now.Add(-time.Second)
	if state(nil, g).Can("root", WorkloadRestart, web) {
		t.Error("만료된 권한을 쓴다")
	}
}

// 바꾸는 동작은 빠짐없이 Change 여야 하고, 보는 권한이 바꾸는 권한을 포함하면 안 된다.
func TestChangeCatalog(t *testing.T) {
	for p, info := range Catalog {
		changes := strings.HasSuffix(string(p), ".create") || strings.HasSuffix(string(p), ".patch") || strings.HasSuffix(string(p), ".delete") ||
			strings.HasSuffix(string(p), ".edit") || strings.HasSuffix(string(p), ".exec") || strings.HasSuffix(string(p), ".scale") || strings.HasSuffix(string(p), ".restart")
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
		for p, info := range Catalog {
			if info.Role != "" && !strings.Contains(string(raw), info.Role) {
				t.Errorf("%s 에 %s 의 역할 %s 가 없다", path, p, info.Role)
			}
		}
	}
	raw, err := os.ReadFile("../../../deploy/kubescope-live/changes-policy.yaml")
	if err != nil || !strings.Contains(string(raw), "['"+strings.Join(Protected, "', '")+"']") {
		t.Errorf("변경 정책이 막는 네임스페이스가 다르다: %v", err)
	}
}
