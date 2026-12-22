package store

import "github.com/world-to-code/kube-scope/internal/lens"

// KindResource 는 자세히 수집하는 종류의 API 이름이다.
type KindResource struct {
	Group, Name string
	Cluster     bool // 네임스페이스가 없는 종류
}

// KindResources 에 없는 종류는 아무도 볼 수 없다 (로그인을 켰을 때).
var KindResources = map[string]KindResource{
	"Pod": {"", "pods", false}, "Service": {"", "services", false}, "Endpoints": {"", "endpoints", false}, "ConfigMap": {"", "configmaps", false},
	"PersistentVolumeClaim": {"", "persistentvolumeclaims", false}, "PersistentVolume": {"", "persistentvolumes", true},
	"Node": {"", "nodes", true}, "Namespace": {"", "namespaces", true}, "ServiceAccount": {"", "serviceaccounts", false},
	"ResourceQuota": {"", "resourcequotas", false}, "LimitRange": {"", "limitranges", false},
	"Deployment": {"apps", "deployments", false}, "ReplicaSet": {"apps", "replicasets", false},
	"StatefulSet": {"apps", "statefulsets", false}, "DaemonSet": {"apps", "daemonsets", false},
	"Job": {"batch", "jobs", false}, "CronJob": {"batch", "cronjobs", false},
	"EndpointSlice":           {"discovery.k8s.io", "endpointslices", false},
	"Ingress":                 {"networking.k8s.io", "ingresses", false},
	"IngressClass":            {"networking.k8s.io", "ingressclasses", true},
	"NetworkPolicy":           {"networking.k8s.io", "networkpolicies", false},
	"HorizontalPodAutoscaler": {"autoscaling", "horizontalpodautoscalers", false},
	"PodDisruptionBudget":     {"policy", "poddisruptionbudgets", false},
	"PriorityClass":           {"scheduling.k8s.io", "priorityclasses", true},
	"StorageClass":            {"storage.k8s.io", "storageclasses", true},
	"VolumeAttachment":        {"storage.k8s.io", "volumeattachments", true},
	"Gateway":                 {"gateway.networking.k8s.io", "gateways", false},
	"GatewayClass":            {"gateway.networking.k8s.io", "gatewayclasses", true},
	"HTTPRoute":               {"gateway.networking.k8s.io", "httproutes", false},
	"GRPCRoute":               {"gateway.networking.k8s.io", "grpcroutes", false},
	"Application":             {"argoproj.io", "applications", false},
	"Workflow":                {"argoproj.io", "workflows", false},
	"Cluster":                 {"postgresql.cnpg.io", "clusters", false},
	"InferenceService":        {"serving.kserve.io", "inferenceservices", false},
	"Certificate":             {"cert-manager.io", "certificates", false},

	"CiliumNetworkPolicy":                       {"cilium.io", "ciliumnetworkpolicies", false},
	"CiliumClusterwideNetworkPolicy":            {"cilium.io", "ciliumclusterwidenetworkpolicies", true},
	"AdminNetworkPolicy":                        {"policy.networking.k8s.io", "adminnetworkpolicies", true},
	"BaselineAdminNetworkPolicy":                {"policy.networking.k8s.io", "baselineadminnetworkpolicies", true},
	"NetworkPolicy.crd.projectcalico.org":       {"crd.projectcalico.org", "networkpolicies", false},
	"GlobalNetworkPolicy.crd.projectcalico.org": {"crd.projectcalico.org", "globalnetworkpolicies", true},
	"Tier.crd.projectcalico.org":                {"crd.projectcalico.org", "tiers", true},
	"ClusterNetworkPolicy.crd.antrea.io":        {"crd.antrea.io", "clusternetworkpolicies", true},
	"NetworkPolicy.crd.antrea.io":               {"crd.antrea.io", "networkpolicies", false},
	"Tier.crd.antrea.io":                        {"crd.antrea.io", "tiers", true},
	"ValidatingPolicy":                          {"policies.kyverno.io", "validatingpolicies", true},
	"ImageValidatingPolicy":                     {"policies.kyverno.io", "imagevalidatingpolicies", true},
	"NamespacedValidatingPolicy":                {"policies.kyverno.io", "namespacedvalidatingpolicies", false},
	"NamespacedImageValidatingPolicy":           {"policies.kyverno.io", "namespacedimagevalidatingpolicies", false},
	"ClusterPolicy":                             {"kyverno.io", "clusterpolicies", true},
	"Policy":                                    {"kyverno.io", "policies", false},
	"PolicyReport":                              {"wgpolicyk8s.io", "policyreports", false},

	// 최고 관리자만 본다 (rbac.go)
	"Role":               {rbacGroup, "roles", false},
	"ClusterRole":        {rbacGroup, "clusterroles", true},
	"RoleBinding":        {rbacGroup, "rolebindings", false},
	"ClusterRoleBinding": {rbacGroup, "clusterrolebindings", true},
}

// 생태계 프로젝트(렌즈 표)의 종류도 같은 권한 확인을 거친다.
func init() {
	for _, l := range lens.All() {
		KindResources[l.Stored()] = KindResource{l.Group, l.Resource, l.Cluster}
	}
}
