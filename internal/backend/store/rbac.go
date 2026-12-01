package store

import (
	"fmt"
	"slices"
	"strings"
)

const rbacGroup = "rbac.authorization.k8s.io"

// RBACKinds 는 최고 관리자만 볼 수 있다. 누가 무엇을 할 수 있는지 적혀 있어, 다른 관리자가 보면 상위 권한이 드러난다.
var RBACKinds = []string{"ClusterRole", "ClusterRoleBinding", "Role", "RoleBinding"}

// hideRBAC 는 최고 관리자가 아닌 사람의 범위에 더하는 조건이다. 모든 조건을 통과해야 보이므로, 어떤 권한을 받아도 보이지 않는다.
type hideRBAC struct{}

func (hideRBAC) not(column string, args *[]any) string {
	*args = append(*args, RBACKinds)
	return fmt.Sprintf("%s <> all($%d::text[])", column, len(*args))
}

func (h hideRBAC) kinds(_ Action, args *[]any) string { return h.not("kind", args) }
func (h hideRBAC) events(args *[]any) string          { return h.not("object_kind", args) }

func (hideRBAC) catalog(args *[]any) string {
	*args = append(*args, rbacGroup)
	return fmt.Sprintf("api_group <> $%d", len(*args))
}

func (hideRBAC) sees(_ Action, kind, _, _ string) bool { return !slices.Contains(RBACKinds, kind) }
func (hideRBAC) seesAll(_ Action, kind string) bool    { return !slices.Contains(RBACKinds, kind) }
func (hideRBAC) partial(resource string) bool          { return !strings.HasPrefix(resource, rbacGroup+"/") }
func (hideRBAC) configKey(_, _, _ string) bool         { return true }
