package authz

import (
	"slices"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 보는 권한에 함께 연결하는 역할이, RBAC 을 상한으로 쓸 때 네임스페이스마다 묻는 것을 모두 허용해야 한다.
// 그렇지 않으면 KubeScope 에서 보기 권한을 줘도 RBAC 확인을 켜는 순간 보이지 않는다.
func TestViewRoleCoversQuestions(t *testing.T) {
	view := access.RoleResources[access.RoleView]
	want := []string{"/events", "metrics.k8s.io/pods"}
	for kind, r := range store.KindResources {
		if !r.Cluster && !slices.Contains(store.RBACKinds, kind) {
			want = append(want, r.Group+"/"+r.Name)
		}
	}
	for _, w := range want {
		if !slices.Contains(view, w) {
			t.Errorf("보는 역할에 %s 가 없다", w)
		}
	}
	if slices.Contains(view, "/secrets") {
		t.Error("보는 역할이 Secret 을 준다")
	}
}
