// Package informer implements cluster-wide SharedInformers for the 16 KubeScope
// resource types plus both Kubernetes Event APIs.
package informer

import (
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/lens"
)

// WatchedGVRs contains the 16 resource types that the KubeScope agent watches.
// The order follows the owner→dependent relationship (owners first) so that
// startup snapshot ordering can respect ownership chains.
//
// Cluster-scoped resources (Node, PV) bypass namespace exclusion filtering.
var WatchedGVRs = []schema.GroupVersionResource{
	// ── Workloads ──────────────────────────────────────────────────────────
	{Group: "apps", Version: "v1", Resource: "deployments"},
	{Group: "apps", Version: "v1", Resource: "replicasets"},
	{Group: "apps", Version: "v1", Resource: "statefulsets"},
	{Group: "apps", Version: "v1", Resource: "daemonsets"},
	{Group: "", Version: "v1", Resource: "pods"},
	{Group: "batch", Version: "v1", Resource: "jobs"},
	{Group: "batch", Version: "v1", Resource: "cronjobs"},

	// ── Networking ─────────────────────────────────────────────────────────
	{Group: "", Version: "v1", Resource: "services"},
	{Group: "", Version: "v1", Resource: "endpoints"},
	{Group: "discovery.k8s.io", Version: "v1", Resource: "endpointslices"},
	{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"},

	// ── Config (metadata only; .data/.stringData filtered in normalizer) ───
	{Group: "", Version: "v1", Resource: "configmaps"},
	{Group: "", Version: "v1", Resource: "secrets"},

	// ── Storage ────────────────────────────────────────────────────────────
	{Group: "", Version: "v1", Resource: "persistentvolumeclaims"},
	{Group: "", Version: "v1", Resource: "persistentvolumes"}, // cluster-scoped

	// ── Node (cluster-scoped) ──────────────────────────────────────────────
	{Group: "", Version: "v1", Resource: "nodes"},
}

// EventGVRs contains the two Kubernetes Event API GVRs watched in addition to
// the 16 resource types above.  Both schemas are normalised to a single
// RuntimeEvent shape by the normalizer.
var EventGVRs = []schema.GroupVersionResource{
	// events.k8s.io/v1 — structured, preferred in k8s ≥ 1.19
	{Group: "events.k8s.io", Version: "v1", Resource: "events"},
	// core v1 Event — legacy; still emitted by many controllers
	{Group: "", Version: "v1", Resource: "events"},
}

// OptionalGVRs 는 설정으로 켜야 보는 종류다 (KUBESCOPE_EXTRA_RESOURCES). 클러스터에 그 CRD 가 없으면
// informer 가 끝내 동기화되지 않으므로 기본으로는 보지 않는다. 키는 "<복수형>.<그룹>" (core 그룹은 복수형만).
var OptionalGVRs = map[string]schema.GroupVersionResource{
	"applications.argoproj.io":             {Group: "argoproj.io", Version: "v1alpha1", Resource: "applications"},
	"horizontalpodautoscalers.autoscaling": {Group: "autoscaling", Version: "v2", Resource: "horizontalpodautoscalers"},
	"gateways.gateway.networking.k8s.io":   {Group: "gateway.networking.k8s.io", Version: "v1", Resource: "gateways"},
	"httproutes.gateway.networking.k8s.io": {Group: "gateway.networking.k8s.io", Version: "v1", Resource: "httproutes"},
	"namespaces":                           {Group: "", Version: "v1", Resource: "namespaces"},
	"serviceaccounts":                      {Group: "", Version: "v1", Resource: "serviceaccounts"},
	// 안정성·할당량, 클래스, 오퍼레이터 리소스
	"poddisruptionbudgets.policy":              {Group: "policy", Version: "v1", Resource: "poddisruptionbudgets"},
	"resourcequotas":                           {Group: "", Version: "v1", Resource: "resourcequotas"},
	"limitranges":                              {Group: "", Version: "v1", Resource: "limitranges"},
	"priorityclasses.scheduling.k8s.io":        {Group: "scheduling.k8s.io", Version: "v1", Resource: "priorityclasses"},
	"storageclasses.storage.k8s.io":            {Group: "storage.k8s.io", Version: "v1", Resource: "storageclasses"},
	"volumeattachments.storage.k8s.io":         {Group: "storage.k8s.io", Version: "v1", Resource: "volumeattachments"},
	"ingressclasses.networking.k8s.io":         {Group: "networking.k8s.io", Version: "v1", Resource: "ingressclasses"},
	"gatewayclasses.gateway.networking.k8s.io": {Group: "gateway.networking.k8s.io", Version: "v1", Resource: "gatewayclasses"},
	"grpcroutes.gateway.networking.k8s.io":     {Group: "gateway.networking.k8s.io", Version: "v1", Resource: "grpcroutes"},
	"clusters.postgresql.cnpg.io":              {Group: "postgresql.cnpg.io", Version: "v1", Resource: "clusters"},
	"inferenceservices.serving.kserve.io":      {Group: "serving.kserve.io", Version: "v1beta1", Resource: "inferenceservices"},
	"certificates.cert-manager.io":             {Group: "cert-manager.io", Version: "v1", Resource: "certificates"},
	"workflows.argoproj.io":                    {Group: "argoproj.io", Version: "v1alpha1", Resource: "workflows"},
	// RBAC. 백엔드는 최고 관리자에게만 보여 준다
	"roles.rbac.authorization.k8s.io":               {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "roles"},
	"clusterroles.rbac.authorization.k8s.io":        {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterroles"},
	"rolebindings.rbac.authorization.k8s.io":        {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "rolebindings"},
	"clusterrolebindings.rbac.authorization.k8s.io": {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterrolebindings"},
	// 보안 보기: 네트워크 정책, 어드미션 정책, 정책 검사 결과
	"networkpolicies.networking.k8s.io":                     {Group: "networking.k8s.io", Version: "v1", Resource: "networkpolicies"},
	"ciliumnetworkpolicies.cilium.io":                       {Group: "cilium.io", Version: "v2", Resource: "ciliumnetworkpolicies"},
	"ciliumclusterwidenetworkpolicies.cilium.io":            {Group: "cilium.io", Version: "v2", Resource: "ciliumclusterwidenetworkpolicies"},
	"adminnetworkpolicies.policy.networking.k8s.io":         {Group: "policy.networking.k8s.io", Version: "v1alpha1", Resource: "adminnetworkpolicies"},
	"baselineadminnetworkpolicies.policy.networking.k8s.io": {Group: "policy.networking.k8s.io", Version: "v1alpha1", Resource: "baselineadminnetworkpolicies"},
	"networkpolicies.crd.projectcalico.org":                 {Group: "crd.projectcalico.org", Version: "v1", Resource: "networkpolicies"},
	"globalnetworkpolicies.crd.projectcalico.org":           {Group: "crd.projectcalico.org", Version: "v1", Resource: "globalnetworkpolicies"},
	"tiers.crd.projectcalico.org":                           {Group: "crd.projectcalico.org", Version: "v1", Resource: "tiers"},
	"clusternetworkpolicies.crd.antrea.io":                  {Group: "crd.antrea.io", Version: "v1beta1", Resource: "clusternetworkpolicies"},
	"networkpolicies.crd.antrea.io":                         {Group: "crd.antrea.io", Version: "v1beta1", Resource: "networkpolicies"},
	"tiers.crd.antrea.io":                                   {Group: "crd.antrea.io", Version: "v1beta1", Resource: "tiers"},
	"validatingpolicies.policies.kyverno.io":                {Group: "policies.kyverno.io", Version: "v1", Resource: "validatingpolicies"},
	"imagevalidatingpolicies.policies.kyverno.io":           {Group: "policies.kyverno.io", Version: "v1", Resource: "imagevalidatingpolicies"},
	"namespacedvalidatingpolicies.policies.kyverno.io":      {Group: "policies.kyverno.io", Version: "v1", Resource: "namespacedvalidatingpolicies"},
	"namespacedimagevalidatingpolicies.policies.kyverno.io": {Group: "policies.kyverno.io", Version: "v1", Resource: "namespacedimagevalidatingpolicies"},
	// Kyverno 가 폐기 예정으로 표시했지만 아직 널리 쓰는 정책 (kyverno.io/v1)
	"clusterpolicies.kyverno.io":   {Group: "kyverno.io", Version: "v1", Resource: "clusterpolicies"},
	"policies.kyverno.io":          {Group: "kyverno.io", Version: "v1", Resource: "policies"},
	"policyreports.wgpolicyk8s.io": {Group: "wgpolicyk8s.io", Version: "v1alpha2", Resource: "policyreports"},
}

// kindOf 는 복수형 리소스 이름의 Kind 다. 관측의 kind 와 같은 값이어야 한다 (살아 있는 목록 대조에 쓴다).
var kindOf = map[string]string{
	"deployments": "Deployment", "replicasets": "ReplicaSet", "statefulsets": "StatefulSet", "daemonsets": "DaemonSet",
	"pods": "Pod", "jobs": "Job", "cronjobs": "CronJob", "services": "Service", "endpoints": "Endpoints",
	"endpointslices": "EndpointSlice", "ingresses": "Ingress", "configmaps": "ConfigMap", "secrets": "Secret",
	"persistentvolumeclaims": "PersistentVolumeClaim", "persistentvolumes": "PersistentVolume", "nodes": "Node",
	"applications": "Application", "networkpolicies": "NetworkPolicy", "ciliumnetworkpolicies": "CiliumNetworkPolicy",
	"ciliumclusterwidenetworkpolicies": "CiliumClusterwideNetworkPolicy", "validatingpolicies": "ValidatingPolicy",
	"adminnetworkpolicies": "AdminNetworkPolicy", "baselineadminnetworkpolicies": "BaselineAdminNetworkPolicy",
	"imagevalidatingpolicies": "ImageValidatingPolicy", "policyreports": "PolicyReport",
	"namespacedvalidatingpolicies": "NamespacedValidatingPolicy", "namespacedimagevalidatingpolicies": "NamespacedImageValidatingPolicy",
	"clusterpolicies": "ClusterPolicy", "policies": "Policy",
	"horizontalpodautoscalers": "HorizontalPodAutoscaler", "gateways": "Gateway", "httproutes": "HTTPRoute",
	"namespaces": "Namespace", "serviceaccounts": "ServiceAccount",
	"poddisruptionbudgets": "PodDisruptionBudget",
	"resourcequotas":       "ResourceQuota",
	"limitranges":          "LimitRange",
	"priorityclasses":      "PriorityClass",
	"storageclasses":       "StorageClass",
	"volumeattachments":    "VolumeAttachment",
	"ingressclasses":       "IngressClass",
	"gatewayclasses":       "GatewayClass",
	"grpcroutes":           "GRPCRoute",
	"clusters":             "Cluster",
	"inferenceservices":    "InferenceService",
	"certificates":         "Certificate",
	"workflows":            "Workflow",
	"roles":                "Role",
	"clusterroles":         "ClusterRole",
	"rolebindings":         "RoleBinding",
	"clusterrolebindings":  "ClusterRoleBinding",
}

// GroupKinds 는 기본 종류와 이름이 겹쳐 그룹을 붙여 저장하는 종류다 (Calico 의 NetworkPolicy 가 Kubernetes 의 것과 섞이지 않게).
var GroupKinds = map[schema.GroupResource]string{
	{Group: "crd.projectcalico.org", Resource: "networkpolicies"}:       "NetworkPolicy.crd.projectcalico.org",
	{Group: "crd.projectcalico.org", Resource: "globalnetworkpolicies"}: "GlobalNetworkPolicy.crd.projectcalico.org",
	{Group: "crd.projectcalico.org", Resource: "tiers"}:                 "Tier.crd.projectcalico.org",
	{Group: "crd.antrea.io", Resource: "clusternetworkpolicies"}:        "ClusterNetworkPolicy.crd.antrea.io",
	{Group: "crd.antrea.io", Resource: "networkpolicies"}:               "NetworkPolicy.crd.antrea.io",
	{Group: "crd.antrea.io", Resource: "tiers"}:                         "Tier.crd.antrea.io",
}

// KindOf returns the Kind for gvr, or "" when unknown.
func KindOf(gvr schema.GroupVersionResource) string {
	// 렌즈는 그룹까지 보고 정한다 (Knative services 가 Service 로, Istio gateways 가 Gateway 로 섞이지 않게).
	if l, ok := lens.For(gvr.Group, gvr.Resource); ok {
		return l.Stored()
	}
	if k, ok := GroupKinds[gvr.GroupResource()]; ok {
		return k
	}
	return kindOf[gvr.Resource]
}

// clusterScopedResources maps GVRs that have no namespace to true.
// These resources always bypass namespace exclusion filtering.
var clusterScopedResources = map[schema.GroupVersionResource]bool{
	{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterroles"}:                      true,
	{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterrolebindings"}:               true,
	{Group: "scheduling.k8s.io", Version: "v1", Resource: "priorityclasses"}:                           true,
	{Group: "storage.k8s.io", Version: "v1", Resource: "storageclasses"}:                               true,
	{Group: "storage.k8s.io", Version: "v1", Resource: "volumeattachments"}:                            true,
	{Group: "networking.k8s.io", Version: "v1", Resource: "ingressclasses"}:                            true,
	{Group: "gateway.networking.k8s.io", Version: "v1", Resource: "gatewayclasses"}:                    true,
	{Group: "", Version: "v1", Resource: "nodes"}:                                                      true,
	{Group: "", Version: "v1", Resource: "persistentvolumes"}:                                          true,
	{Group: "", Version: "v1", Resource: "namespaces"}:                                                 true,
	{Group: "cilium.io", Version: "v2", Resource: "ciliumclusterwidenetworkpolicies"}:                  true,
	{Group: "policy.networking.k8s.io", Version: "v1alpha1", Resource: "adminnetworkpolicies"}:         true,
	{Group: "policy.networking.k8s.io", Version: "v1alpha1", Resource: "baselineadminnetworkpolicies"}: true,
	{Group: "crd.projectcalico.org", Version: "v1", Resource: "globalnetworkpolicies"}:                 true,
	{Group: "crd.projectcalico.org", Version: "v1", Resource: "tiers"}:                                 true,
	{Group: "crd.antrea.io", Version: "v1beta1", Resource: "clusternetworkpolicies"}:                   true,
	{Group: "crd.antrea.io", Version: "v1beta1", Resource: "tiers"}:                                    true,
	{Group: "policies.kyverno.io", Version: "v1", Resource: "validatingpolicies"}:                      true,
	{Group: "policies.kyverno.io", Version: "v1", Resource: "imagevalidatingpolicies"}:                 true,
}

// IsClusterScoped reports whether gvr is a cluster-scoped (non-namespaced) resource.
func IsClusterScoped(gvr schema.GroupVersionResource) bool {
	if l, ok := lens.For(gvr.Group, gvr.Resource); ok {
		return l.Cluster
	}
	return clusterScopedResources[gvr]
}

// AllWatchedGVRs returns WatchedGVRs concatenated with EventGVRs (18 total).
func AllWatchedGVRs() []schema.GroupVersionResource {
	all := make([]schema.GroupVersionResource, 0, len(WatchedGVRs)+len(EventGVRs))
	all = append(all, WatchedGVRs...)
	all = append(all, EventGVRs...)
	return all
}
