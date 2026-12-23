package api

import (
	"encoding/json"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// RBAC 보기: 누가 어떤 역할을 받았고, 그 가운데 강한 권한이 무엇인지. 최고 관리자만 본다 (store 의 hideRBAC).

// RBACRule 은 역할의 규칙 하나다. 이름은 Secret 과 관계없는 리소스의 것만 있고, 개수는 항상 있다.
type RBACRule struct {
	APIGroups       []string `json:"apiGroups,omitempty"`
	Resources       []string `json:"resources,omitempty"`
	Verbs           []string `json:"verbs,omitempty"`
	NonResourceURLs []string `json:"nonResourceURLs,omitempty"`
	ResourceNames   []string `json:"resourceNames,omitempty"`
	NameCount       int      `json:"nameCount,omitempty"`
}

// RBACRisk 는 강한 권한이다. Named 면 정해 둔 이름에만 쓸 수 있다.
type RBACRisk struct {
	Code  string `json:"code"`
	Named bool   `json:"named"`
}

// RBACRole 은 Role 이나 ClusterRole 이다.
type RBACRole struct {
	ResourceRef
	Aggregated bool       `json:"aggregated"`
	Rules      []RBACRule `json:"rules"`
	Risks      []RBACRisk `json:"risks"`
}

// RBACSubject 는 권한을 받은 대상이다.
type RBACSubject struct {
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
}

// RBACBinding 은 바인딩 하나다. Role 은 역할의 uid 이고, 역할이 없으면 빈 문자열이다 (아무 권한도 주지 않는다).
type RBACBinding struct {
	ResourceRef
	RoleKind string        `json:"roleKind"`
	RoleName string        `json:"roleName"`
	Role     string        `json:"role"`
	Subjects []RBACSubject `json:"subjects"`
}

// RBAC 은 RBAC 보기의 응답이다.
type RBAC struct {
	At        time.Time     `json:"at"`
	Collected bool          `json:"collected"` // 하나도 없으면 아직 수집하지 않은 것이다: 모든 클러스터에 기본 역할이 있다
	Roles     []RBACRole    `json:"roles"`
	Bindings  []RBACBinding `json:"bindings"`
}

// riskRule 은 강한 권한 하나다. 그룹, 리소스, 동사가 모두 맞는 규칙이 있으면 그 권한이 있다.
type riskRule struct {
	code                     string
	groups, resources, verbs []string
}

var changeVerbs = []string{"create", "update", "patch"}

const rbacAPI = "rbac.authorization.k8s.io"

var riskRules = []riskRule{
	{"rbac", []string{rbacAPI}, []string{"roles", "clusterroles"}, []string{"escalate", "bind"}},
	{"impersonate", []string{""}, []string{"users", "groups", "serviceaccounts"}, []string{"impersonate"}},
	{"tokens", []string{""}, []string{"serviceaccounts/token"}, []string{"create"}},
	{"secrets", []string{""}, []string{"secrets"}, []string{"get", "list", "watch"}},
	{"exec", []string{""}, []string{"pods/exec", "pods/attach"}, []string{"create", "get"}},
	{"nodes", []string{""}, []string{"nodes/proxy"}, []string{"get", "create"}},
	{"workloads", []string{""}, []string{"pods", "replicationcontrollers"}, changeVerbs},
	{"workloads", []string{"apps"}, []string{"deployments", "statefulsets", "daemonsets", "replicasets"}, changeVerbs},
	{"workloads", []string{"batch"}, []string{"jobs", "cronjobs"}, changeVerbs},
}

func overlaps(have, want []string) bool {
	return slices.Contains(have, "*") || slices.ContainsFunc(want, func(v string) bool { return slices.Contains(have, v) })
}

// hasResource 는 하위 리소스의 "*/exec" 도 맞춘다. "*" 는 하위 리소스까지 모두다.
func hasResource(have, want []string) bool {
	return overlaps(have, want) || slices.ContainsFunc(want, func(v string) bool {
		_, sub, ok := strings.Cut(v, "/")
		return ok && slices.Contains(have, "*/"+sub)
	})
}

// risksOf 는 규칙에 든 강한 권한을 정해진 순서로 준다. 모든 것을 할 수 있으면 그것만 준다.
func risksOf(rules []RBACRule) []RBACRisk {
	out := []RBACRisk{}
	for _, r := range rules {
		if slices.Contains(r.APIGroups, "*") && slices.Contains(r.Resources, "*") && slices.Contains(r.Verbs, "*") && r.NameCount == 0 {
			return []RBACRisk{{Code: "all"}}
		}
	}
	for _, k := range riskRules {
		for _, r := range rules {
			if !overlaps(r.APIGroups, k.groups) || !hasResource(r.Resources, k.resources) || !overlaps(r.Verbs, k.verbs) {
				continue
			}
			named := r.NameCount > 0
			if i := slices.IndexFunc(out, func(v RBACRisk) bool { return v.Code == k.code }); i < 0 {
				out = append(out, RBACRisk{Code: k.code, Named: named})
			} else {
				out[i].Named = out[i].Named && named // 하나라도 이름으로 좁히지 않았으면 좁힌 것이 아니다
			}
		}
	}
	return out
}

// RBAC 은 namespace 의 바인딩과 클러스터 전체의 바인딩이다. nil 이면 모두다.
func (s *State) RBAC(namespace *string) RBAC {
	out := RBAC{At: s.At, Collected: len(s.rbac) > 0, Roles: []RBACRole{}, Bindings: []RBACBinding{}}
	roles := map[[3]string]string{}
	for _, r := range s.rbac {
		if r.Kind != "Role" && r.Kind != "ClusterRole" || len(r.StatusJSON) == 0 {
			continue
		}
		var d struct {
			Spec struct {
				Rules      []RBACRule `json:"rules"`
				Aggregated bool       `json:"aggregated"`
			} `json:"spec"`
		}
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			continue
		}
		roles[[3]string{r.Kind, r.Namespace, r.Name}] = r.UID
		if d.Spec.Rules == nil {
			d.Spec.Rules = []RBACRule{}
		}
		out.Roles = append(out.Roles, RBACRole{ResourceRef: ResourceRef{r.UID, r.Kind, r.Namespace, r.Name},
			Aggregated: d.Spec.Aggregated, Rules: d.Spec.Rules, Risks: risksOf(d.Spec.Rules)})
	}
	used := map[string]bool{}
	for _, r := range s.rbac {
		if r.Kind != "RoleBinding" && r.Kind != "ClusterRoleBinding" || namespace != nil && r.Namespace != "" && r.Namespace != *namespace {
			continue
		}
		var d struct {
			Spec struct {
				RoleRef  struct{ Kind, Name string } `json:"roleRef"`
				Subjects []RBACSubject               `json:"subjects"`
			} `json:"spec"`
		}
		if len(r.StatusJSON) == 0 || json.Unmarshal(r.StatusJSON, &d) != nil {
			continue
		}
		if d.Spec.Subjects == nil {
			d.Spec.Subjects = []RBACSubject{}
		}
		ns := r.Namespace
		if d.Spec.RoleRef.Kind == "ClusterRole" {
			ns = ""
		}
		role := roles[[3]string{d.Spec.RoleRef.Kind, ns, d.Spec.RoleRef.Name}]
		used[role] = true
		out.Bindings = append(out.Bindings, RBACBinding{ResourceRef: ResourceRef{r.UID, r.Kind, r.Namespace, r.Name},
			RoleKind: d.Spec.RoleRef.Kind, RoleName: d.Spec.RoleRef.Name, Role: role, Subjects: d.Spec.Subjects})
	}
	// 아무도 받지 않은 역할은 권한을 주지 않으므로 뺀다.
	out.Roles = slices.DeleteFunc(out.Roles, func(v RBACRole) bool { return !used[v.UID] })
	sort.Slice(out.Roles, func(i, j int) bool { return refLess(out.Roles[i].ResourceRef, out.Roles[j].ResourceRef) })
	sort.Slice(out.Bindings, func(i, j int) bool { return refLess(out.Bindings[i].ResourceRef, out.Bindings[j].ResourceRef) })
	return out
}

func (s *Server) rbac(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	// 일부만 보이면 "권한이 없다" 고 잘못 읽는다. 최고 관리자가 아니면 여기서 거절된다.
	if !store.ScopeFrom(r.Context()).SeesAll(store.StateAction(at), store.RBACKinds...) {
		return nil, &apiError{http.StatusForbidden, "forbidden", "RBAC은 최고 관리자만 볼 수 있습니다"}
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	return st.RBAC(parseNamespace(r)), nil
}

// rbacUsageDays 는 "쓰지 않은 강한 권한" 을 볼 최대 기간이다. 감사 기록이 그보다 짧게 남으면 남은 만큼만 본다.
const rbacUsageDays = 30

// RBACUsage 는 강한 권한을 받은 사용자·ServiceAccount 가 마지막으로 바꾼(또는 Secret 을 읽은) 때다.
// API 서버 감사 기록은 바꾸는 요청과 Secret 읽기만 남으므로 다른 읽기는 세지 않는다.
type RBACUsage struct {
	// Collected 가 false 면 API 서버 감사 기록이 없다 (감사 웹훅이 꺼져 있다).
	Collected bool      `json:"collected"`
	Since     time.Time `json:"since"`
	Days      int       `json:"days"`
	// Last 는 "User:kim", "ServiceAccount:ns/name" 마다 마지막 기록. 없는 대상은 그 기간에 쓴 기록이 없다.
	Last map[string]time.Time `json:"last"`
}

func (s *Server) rbacUsage(r *http.Request) (any, error) {
	ctx := r.Context()
	now := s.now().UTC()
	if !store.ScopeFrom(ctx).SeesAll(store.View, store.RBACKinds...) {
		return nil, &apiError{http.StatusForbidden, "forbidden", "RBAC은 최고 관리자만 볼 수 있습니다"}
	}
	st, err := s.state(ctx, now)
	if err != nil {
		return nil, err
	}
	view := st.RBAC(nil)
	risky := map[string]bool{}
	for _, role := range view.Roles {
		if len(role.Risks) > 0 {
			risky[role.UID] = true
		}
	}
	keys := map[string]string{} // 감사 기록의 username → 화면 열쇠
	for _, b := range view.Bindings {
		if !risky[b.Role] {
			continue
		}
		for _, sub := range b.Subjects {
			switch sub.Kind {
			case "User":
				keys[sub.Name] = "User:" + sub.Name
			case "ServiceAccount":
				ns := sub.Namespace
				if ns == "" {
					ns = b.Namespace
				}
				keys["system:serviceaccount:"+ns+":"+sub.Name] = "ServiceAccount:" + ns + "/" + sub.Name
			}
		}
	}
	users := make([]string, 0, len(keys))
	for u := range keys {
		users = append(users, u)
	}
	since := now.Add(-rbacUsageDays * 24 * time.Hour)
	use, err := s.store.K8sAuditLastUse(ctx, s.cl(ctx), users, since)
	if err != nil {
		return nil, err
	}
	out := RBACUsage{Collected: use.Oldest != nil, Last: map[string]time.Time{}}
	if use.Oldest != nil && use.Oldest.After(since) {
		since = *use.Oldest
	}
	out.Since, out.Days = since, int(now.Sub(since).Hours()/24)
	for u, t := range use.Last {
		out.Last[keys[u]] = t
	}
	return out, nil
}
