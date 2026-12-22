package access

import (
	"cmp"
	"regexp"
	"slices"
	"strings"

	"github.com/world-to-code/kube-scope/internal/lens"
)

// 쿠버네티스 권한. 사용자의 쿠버네티스 신원에 정해 둔 ClusterRole 을 네임스페이스 하나에서 연결한다 (internal/backend/binder).
// KubeScope 권한을 하나도 포함하지 않는다: 실시간 조회는 둘 다 있어야 한다. 최고 관리자에게는 받지 않아도 모두 연결한다.
const (
	ClusterConfigMaps     Permission = "cluster.configmaps.get"
	ClusterConfigEdit     Permission = "cluster.configmaps.patch"
	ClusterLogs           Permission = "cluster.pods.logs"
	ClusterYAML           Permission = "cluster.yaml.get"
	ClusterRestart        Permission = "cluster.workloads.restart"
	ClusterPodDelete      Permission = "cluster.pods.delete"
	ClusterDelete         Permission = "cluster.resources.delete"
	ClusterWorkloadEdit   Permission = "cluster.workloads.patch"
	ClusterResourceEdit   Permission = "cluster.resources.patch"
	ClusterWorkloadCreate Permission = "cluster.workloads.create"
	ClusterExec           Permission = "cluster.pods.exec"
	ClusterResourceCreate Permission = "cluster.resources.create"
	ClusterScale          Permission = "cluster.workloads.scale"
)

var (
	namespaceName    = regexp.MustCompile(`^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`)
	namespacePattern = regexp.MustCompile(`^[-a-z0-9*]{1,63}$`)
)

// Protected 는 쿠버네티스 권한을 줄 수 없는 네임스페이스다: 클러스터의 핵심과, 권한을 판정하고 연결하는 KubeScope 자신이다.
// 최고 관리자는 여기서도 볼 수 있지만 바꿀 수는 없다.
// 관리기의 정책(deploy/kubescope-access/policy.yaml)과 화면(web/src/lib/policy.ts)의 목록과 같다.
var Protected = []string{"kube-system", "kube-public", "kube-node-lease", "kubescope", "kubescope-users", Breakglass, Workspace}

// Breakglass 는 긴급 노드 셸의 Pod 를 두는 곳이다. 최고 관리자에게도 역할을 연결하지 않는다:
// 셸은 live 가 승인을 확인하고 명령을 기록하며 여는 것만 있어야 한다.
const Breakglass = "kubescope-breakglass"

// Workspace 는 kubectl 터미널의 작업 Pod 를 두는 곳이다. 누구에게도 역할을 연결하지 않는다: 작업 Pod 는 live 만 다룬다.
const Workspace = "kubescope-terminal"

// clusterNamespace 는 쿠버네티스 권한에 쓸 수 있는 네임스페이스나 패턴(team-*, *)인지 본다.
func clusterNamespace(ns string) bool {
	if strings.Contains(ns, Any) {
		return namespacePattern.MatchString(ns) && !strings.Contains(ns, "**") && strings.Count(ns, Any) <= maxStars
	}
	return namespaceName.MatchString(ns) && !slices.Contains(Protected, ns)
}

// ClusterScope 는 쿠버네티스 권한의 범위다. 네임스페이스 전체이고 더 좁힐 수 없다: 넓은 바인딩을 만들고 좁은 척하지 않으려는 것이다.
// 패턴이면 맞는 네임스페이스마다 바인딩을 만든다. 보호하는 네임스페이스는 빠지고, 나중에 생긴 것은 들어간다.
func ClusterScope(namespace string) Scope {
	return Scope{Namespace: namespace, Group: Any, Resource: Any, Name: Any}
}

// RoleView 는 저장된 기록을 보는 권한에 함께 연결하는 역할이다. 목록(list)만 있고 Secret 은 없다.
// 백엔드가 RBAC 을 상한으로 쓸 때(AUTHZ_KUBERNETES) 묻는 것과 같다.
const RoleView = "kubescope-user-view"

// RoleRoot 는 최고 관리자에게만, 보호하는 네임스페이스에만 연결하는 표시다. 리소스 권한은 없고 kubescope-root 동사 하나만 있다.
// 사용자 변경 정책(changes-policy.yaml)이 이 동사를 확인해야 보호하는 네임스페이스의 변경과 터미널을 허용한다.
const RoleRoot = "kubescope-user-root"

// Secret 을 읽는 역할. 최고 관리자에게도 저절로 연결하지 않는다: 받은 권한으로만, 보호하는 네임스페이스에는 받아도 연결하지 않는다.
const (
	RoleSecretList = "kubescope-user-secret-list"
	RoleSecretRead = "kubescope-user-secret-read"
)

// RoleNodeCordon 은 노드의 배치를 멈추고 다시 여는 역할이다. 노드는 네임스페이스가 없어 클러스터 전체로 연결한다.
const RoleNodeCordon = "kubescope-user-node-cordon"

// RoleNodeDrain 은 Pod 를 쫓아내는(eviction) 역할이다. 어느 Pod 인지는 live 가 노드의 Pod 로 좁힌다.
const RoleNodeDrain = "kubescope-user-node-drain"

// RoleNodeLogs 는 노드 로그 조회(nodes/proxy 의 /logs/)를 쓰는 역할이다.
const RoleNodeLogs = "kubescope-user-node-logs"

// ClusterWide 는 ClusterRoleBinding 으로 연결하는 역할이다: 네임스페이스가 없는 리소스(노드)만 다룬다.
// 그 밖의 역할은 클러스터 전체로 연결하지 않는다. 관리기의 정책(deploy/kubescope-access)도 이것만 허용한다.
func ClusterWide(role string) bool {
	return role == RoleNodeCordon || role == RoleNodeDrain || role == RoleNodeLogs
}

// RoleResources 는 역할이 다루는 "그룹/리소스" 다 (하위 리소스 제외). deploy/kubescope-live/rbac.yaml 과 같아야 한다 (시험이 확인한다).
// 권한의 종류가 이 중 하나와 맞을 때만 그 역할을 연결한다. 이름과 소유자는 RBAC 으로 좁힐 수 없어 네임스페이스 단위다.
var RoleResources = map[string][]string{
	RoleView: {"/pods", "/services", "/endpoints", "/configmaps", "/persistentvolumeclaims", "/serviceaccounts", "/resourcequotas", "/limitranges", "/events",
		"apps/deployments", "apps/replicasets", "apps/statefulsets", "apps/daemonsets", "batch/jobs", "batch/cronjobs",
		"discovery.k8s.io/endpointslices", "networking.k8s.io/ingresses", "networking.k8s.io/networkpolicies",
		"autoscaling/horizontalpodautoscalers", "policy/poddisruptionbudgets", "events.k8s.io/events", "metrics.k8s.io/pods",
		"gateway.networking.k8s.io/gateways", "gateway.networking.k8s.io/httproutes", "gateway.networking.k8s.io/grpcroutes",
		"argoproj.io/applications", "argoproj.io/workflows", "postgresql.cnpg.io/clusters", "serving.kserve.io/inferenceservices",
		"cert-manager.io/certificates", "cilium.io/ciliumnetworkpolicies", "crd.projectcalico.org/networkpolicies", "crd.antrea.io/networkpolicies", "wgpolicyk8s.io/policyreports",
		"kyverno.io/policies", "policies.kyverno.io/namespacedvalidatingpolicies", "policies.kyverno.io/namespacedimagevalidatingpolicies"},
	"kubescope-user-configmap-read":   {"/configmaps"},
	RoleRoot:                          {"kubescope.io/namespaces"},
	RoleSecretList:                    {"/secrets"},
	RoleSecretRead:                    {"/secrets"},
	"kubescope-user-configmap-edit":   {"/configmaps"},
	"kubescope-user-pod-logs":         {"/pods"},
	"kubescope-user-pod-exec":         {"/pods"},
	"kubescope-user-pod-delete":       {"/pods"},
	"kubescope-user-yaml-read":        {"/pods", "/services", "/persistentvolumeclaims", "apps/deployments", "apps/replicasets", "apps/statefulsets", "apps/daemonsets", "batch/jobs", "batch/cronjobs", "networking.k8s.io/networkpolicies", "policy/poddisruptionbudgets"},
	"kubescope-user-workload-restart": {"apps/deployments", "apps/statefulsets", "apps/daemonsets"},
	"kubescope-user-workload-scale":   {"apps/deployments", "apps/statefulsets"},
	"kubescope-user-resource-delete":  {"/services", "apps/deployments", "apps/replicasets", "apps/statefulsets", "apps/daemonsets", "batch/jobs", "batch/cronjobs", "networking.k8s.io/networkpolicies", "policy/poddisruptionbudgets"},
	"kubescope-user-workload-edit":    {"apps/deployments", "apps/statefulsets", "apps/daemonsets", "batch/cronjobs"},
	"kubescope-user-resource-edit":    {"/services", "networking.k8s.io/networkpolicies", "policy/poddisruptionbudgets"},
	"kubescope-user-workload-create":  {"/pods", "apps/deployments", "apps/statefulsets", "apps/daemonsets", "batch/jobs", "batch/cronjobs"},
	"kubescope-user-resource-create":  {"/services", "networking.k8s.io/networkpolicies", "policy/poddisruptionbudgets"},
	RoleNodeCordon:                    {"/nodes"},
	RoleNodeDrain:                     {"/nodes"},
	RoleNodeLogs:                      {"/nodes"},
}

// 생태계 프로젝트(렌즈 표)의 네임스페이스 종류도 보는 역할에 든다. deploy/kubescope-live/rbac.yaml 에도 같은 줄이 있다.
func init() {
	for _, l := range lens.All() {
		if !l.Cluster {
			RoleResources[RoleView] = append(RoleResources[RoleView], l.Group+"/"+l.Resource)
		}
	}
}

// RolesFor 는 이 권한을 이 종류에 받았을 때 연결할 역할이다. 포함하는 권한의 역할도 들어간다.
func RolesFor(p Permission, group, resource string) []string {
	var out []string
	var walk func(Permission)
	walk = func(p Permission) {
		for _, role := range Catalog[p].Roles {
			for _, r := range RoleResources[role] {
				g, res, _ := strings.Cut(r, "/")
				if (group == Any || group == g) && (resource == Any || resource == res) {
					out = append(out, role)
					break
				}
			}
		}
		for _, q := range Catalog[p].Implies {
			walk(q)
		}
	}
	walk(p)
	slices.Sort(out)
	return slices.Compact(out)
}

// Binding 은 사용자 한 명에게 네임스페이스 하나에서 연결할 ClusterRole 이다. Namespace 가 비면 클러스터 전체(ClusterWide 역할만)다.
type Binding struct{ User, Namespace, Role string }

func compareBinding(a, b Binding) int {
	return cmp.Or(cmp.Compare(a.User, b.User), cmp.Compare(a.Namespace, b.Namespace), cmp.Compare(a.Role, b.Role))
}

// Bindings 는 지금 있어야 하는 모든 바인딩이다. namespaces 는 지금 있는 네임스페이스이고 패턴을 푸는 데 쓴다.
// 사용 중지, 만료, 그룹, 근거가 끊긴 권한은 다른 권한과 똑같이 따진다.
func (s *State) Bindings(namespaces []string) []Binding {
	var out []Binding
	for id := range s.users {
		if s.root(id) {
			out = append(out, rootBindings(id, namespaces)...)
		}
		for _, g := range s.held(id) {
			out = append(out, s.grantBindings(g, []string{id}, namespaces)...)
		}
	}
	slices.SortFunc(out, compareBinding)
	return slices.Compact(out)
}

// rootBindings 는 최고 관리자의 바인딩이다: 모든 네임스페이스의 모든 역할이고(받아야 하는 권한의 역할은 빼고), 표시 역할은 보호하는 네임스페이스에만 더한다.
// 보호하는 네임스페이스의 다른 역할은 정책이 표시를 먼저 확인한다 (binder 가 표시를 먼저 만든다).
// 사용자 신원으로 확인하는 것은 최고 관리자도 같으므로, 확인을 건너뛰지 않고 실제 권한을 연결한다.
func rootBindings(user string, namespaces []string) []Binding {
	var out []Binding
	for role := range RoleResources {
		if explicitRole(role) {
			continue
		}
		if ClusterWide(role) {
			out = append(out, Binding{User: user, Role: role})
			continue
		}
		for _, ns := range namespaces {
			if ns == Breakglass || ns == Workspace {
				continue
			}
			if role != RoleRoot || slices.Contains(Protected, ns) {
				out = append(out, Binding{User: user, Namespace: ns, Role: role})
			}
		}
	}
	return out
}

// explicitRole 은 최고 관리자도 권한을 받아야 연결하는 역할이다.
func explicitRole(role string) bool {
	for _, info := range Catalog {
		if info.Explicit && slices.Contains(info.Roles, role) {
			return true
		}
	}
	return false
}

// ProtectedRole 은 보호하는 네임스페이스에 연결하지 않는 역할이다: 클러스터를 바꾸거나 Secret 을 읽는다.
func ProtectedRole(role string) bool {
	return ChangeRole(role) || role == RoleSecretList || role == RoleSecretRead
}

// ChangeRole 은 클러스터를 바꾸는 권한에 연결하는 역할인지다. 보호하는 네임스페이스에는 연결하지 않는다.
func ChangeRole(role string) bool {
	for _, info := range Catalog {
		if info.Change && slices.Contains(info.Roles, role) {
			return true
		}
	}
	return false
}

// GrantBindings 는 이 권한 때문에 있어야 하는 바인딩이다. 쿠버네티스 권한이 아니면 없다.
func (s *State) GrantBindings(g Grant, namespaces []string) []Binding {
	out := s.grantBindings(g, s.Recipients(g), namespaces)
	slices.SortFunc(out, compareBinding)
	return out
}

// Recipients 는 이 권한이 지금 적용되는, 사용 중지되지 않은 사용자다.
func (s *State) Recipients(g Grant) []string {
	if !s.active(g) {
		return nil
	}
	users := []string{g.User}
	if g.Group != "" {
		users = s.people[g.Group]
	}
	var out []string
	for _, id := range users {
		if u, ok := s.users[id]; ok && !u.Disabled {
			out = append(out, id)
		}
	}
	return out
}

func (s *State) grantBindings(g Grant, users, namespaces []string) []Binding {
	roles := RolesFor(g.Permission, g.Scope.Group, g.Scope.Resource)
	if len(roles) == 0 || s.Validate(g.Permission, g.Scope) != nil { // 저장된 값이 잘못됐으면 연결하지 않는다
		return nil
	}
	// 클러스터 범위 리소스(네임스페이스 없음)는 ClusterWide 역할만 클러스터 전체로 연결한다.
	// 그 밖의 역할은 RoleBinding 으로만 준다. 보호하는 네임스페이스에는 연결하지 않는다.
	if g.Scope.Namespace == "" {
		var out []Binding
		for _, id := range users {
			for _, role := range roles {
				if ClusterWide(role) {
					out = append(out, Binding{User: id, Role: role})
				}
			}
		}
		return out
	}
	roles = slices.DeleteFunc(roles, ClusterWide)
	if !strings.Contains(g.Scope.Namespace, Any) && !clusterNamespace(g.Scope.Namespace) {
		return nil
	}
	in := []string{g.Scope.Namespace} // 이름 하나면 지금 없어도 넣는다: 없다고 알려야 한다
	if strings.Contains(g.Scope.Namespace, Any) {
		in = nil
		for _, ns := range namespaces {
			if clusterNamespace(ns) && MatchNamespace(g.Scope.Namespace, ns) {
				in = append(in, ns)
			}
		}
	}
	var out []Binding
	for _, id := range users {
		for _, ns := range in {
			for _, role := range roles {
				out = append(out, Binding{User: id, Namespace: ns, Role: role})
			}
		}
	}
	return out
}
