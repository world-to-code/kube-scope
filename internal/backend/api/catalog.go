package api

import (
	"encoding/json"
	"fmt"
	"maps"
	"slices"

	"k8s.io/apimachinery/pkg/api/resource"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 안정성·할당량, 클래스, 오퍼레이터 리소스의 관계와 요약.

// protectEdges 는 PodDisruptionBudget 이 보호하는 Pod 를 잇는다. policy/v1 에서 빈 선택자는 네임스페이스의
// 모든 Pod, 선택자가 없으면 아무것도 고르지 않는다. 끝난 Pod 는 세지 않고, 라벨이 잘려 확실하지 않으면 잇지 않는다.
func protectEdges(rows []store.ResourceRow) []Edge {
	type budget struct {
		uid      string
		selector labelSelector
	}
	budgets := map[string][]budget{}
	for _, r := range rows {
		if r.Kind != "PodDisruptionBudget" {
			continue
		}
		var d struct {
			Spec struct {
				Selector *labelSelector `json:"selector"`
			} `json:"spec"`
		}
		if json.Unmarshal(r.StatusJSON, &d) == nil && d.Spec.Selector != nil {
			budgets[r.Namespace] = append(budgets[r.Namespace], budget{r.UID, *d.Spec.Selector})
		}
	}
	var out []Edge
	for _, r := range rows {
		if r.Kind != "Pod" || len(budgets[r.Namespace]) == 0 {
			continue
		}
		var p podFacts
		if json.Unmarshal(r.StatusJSON, &p) != nil || p.Status.Phase == "Succeeded" || p.Status.Phase == "Failed" {
			continue
		}
		for _, b := range budgets[r.Namespace] {
			if selectorMatch(b.selector, p.label) == matchYes {
				out = append(out, Edge{Source: b.uid, Target: r.UID, Type: "protects"})
			}
		}
	}
	return out
}

// configRefs 는 리소스가 이름으로 가리키는 클러스터 공통 설정이다: (종류, 이름).
func configRefs(r store.ResourceRow) [][2]string {
	var d struct {
		Spec struct {
			StorageClass  string `json:"storageClassName"`
			PriorityClass string `json:"priorityClassName"`
			IngressClass  string `json:"ingressClassName"`
			GatewayClass  string `json:"gatewayClassName"`
			Volume        string `json:"persistentVolumeName"`
			Node          string `json:"nodeName"`
		} `json:"spec"`
	}
	switch r.Kind {
	case "Pod", "PersistentVolumeClaim", "PersistentVolume", "Ingress", "Gateway", "VolumeAttachment":
	default:
		return nil
	}
	if json.Unmarshal(r.StatusJSON, &d) != nil {
		return nil
	}
	switch r.Kind {
	case "Pod":
		return [][2]string{{"PriorityClass", d.Spec.PriorityClass}}
	case "Ingress":
		return [][2]string{{"IngressClass", d.Spec.IngressClass}}
	case "Gateway":
		return [][2]string{{"GatewayClass", d.Spec.GatewayClass}}
	case "VolumeAttachment":
		return [][2]string{{"PersistentVolume", d.Spec.Volume}, {"Node", d.Spec.Node}}
	}
	return [][2]string{{"StorageClass", d.Spec.StorageClass}}
}

type catalogDetail struct {
	Spec struct {
		MinAvailable   any    `json:"minAvailable"` // 수 또는 "50%"
		MaxUnavailable any    `json:"maxUnavailable"`
		Value          *int64 `json:"value"`
		Default        bool   `json:"default"`
		GlobalDefault  bool   `json:"globalDefault"`
		Preemption     string `json:"preemptionPolicy"`
		Provisioner    string `json:"provisioner"`
		Reclaim        string `json:"reclaimPolicy"`
		Binding        string `json:"volumeBindingMode"`
		Controller     string `json:"controller"`
		ControllerName string `json:"controllerName"`
		IngressClass   string `json:"ingressClassName"`
		Node           string `json:"nodeName"`
		Volume         string `json:"persistentVolumeName"`
		Rules          []struct {
			Host string `json:"host"`
		} `json:"rules"`
	} `json:"spec"`
	Status struct {
		Current      *int64            `json:"currentHealthy"`
		Wanted       *int64            `json:"desiredHealthy"`
		Allowed      *int64            `json:"disruptionsAllowed"`
		Hard         map[string]string `json:"hard"`
		Used         map[string]string `json:"used"`
		Phase        string            `json:"phase"`
		Instances    *int64            `json:"instances"`
		ReadyInst    *int64            `json:"readyInstances"`
		Primary      string            `json:"currentPrimary"`
		NotAfter     string            `json:"notAfter"`
		Progress     string            `json:"progress"`
		LoadBalancer struct {
			Ingress []struct {
				IP       string `json:"ip"`
				Hostname string `json:"hostname"`
			} `json:"ingress"`
		} `json:"loadBalancer"`
	} `json:"status"`
}

// summarizeCatalog 은 나머지 종류의 요약을 채운다. 모르는 종류면 그대로 둔다.
func summarizeCatalog(s *Summary, r store.ResourceRow) {
	if !slices.Contains([]string{"PodDisruptionBudget", "ResourceQuota", "PriorityClass", "StorageClass", "VolumeAttachment",
		"IngressClass", "GatewayClass", "Ingress", "Cluster", "Certificate", "Workflow"}, r.Kind) {
		return
	}
	var d catalogDetail
	if json.Unmarshal(r.StatusJSON, &d) != nil {
		return
	}
	set := func(key, value string) {
		if value == "" {
			return
		}
		if s.Extra == nil {
			s.Extra = map[string]string{}
		}
		s.Extra[key] = value
	}
	number := func(key string, v *int64) {
		if v != nil {
			set(key, fmt.Sprint(*v))
		}
	}
	isDefault := func(yes bool) {
		if yes {
			set("default", "true")
		}
	}
	switch r.Kind {
	case "PodDisruptionBudget":
		s.Ready, s.Desired = d.Status.Current, d.Status.Wanted
		number("allowed", d.Status.Allowed)
		if d.Spec.MinAvailable != nil {
			set("minAvailable", fmt.Sprint(d.Spec.MinAvailable))
		}
		if d.Spec.MaxUnavailable != nil {
			set("maxUnavailable", fmt.Sprint(d.Spec.MaxUnavailable))
		}
	case "ResourceQuota":
		name, percent := tightestQuota(d.Status.Hard, d.Status.Used)
		set("tightest", name)
		if name != "" {
			set("percent", fmt.Sprint(percent))
		}
	case "PriorityClass":
		number("value", d.Spec.Value)
		set("preemption", d.Spec.Preemption)
		isDefault(d.Spec.GlobalDefault)
	case "StorageClass":
		s.Type = d.Spec.Provisioner
		set("reclaim", d.Spec.Reclaim)
		set("binding", d.Spec.Binding)
		isDefault(d.Spec.Default)
	case "VolumeAttachment":
		s.Node, s.Volume = d.Spec.Node, d.Spec.Volume
	case "IngressClass":
		s.Type = d.Spec.Controller
		isDefault(d.Spec.Default)
	case "GatewayClass":
		s.Type = d.Spec.ControllerName
	case "Ingress":
		s.Type = d.Spec.IngressClass
		for _, rule := range d.Spec.Rules {
			if rule.Host != "" && !slices.Contains(s.Hosts, rule.Host) {
				s.Hosts = append(s.Hosts, rule.Host)
			}
		}
		if lb := d.Status.LoadBalancer.Ingress; len(lb) > 0 {
			if s.IP = lb[0].IP; s.IP == "" {
				s.IP = lb[0].Hostname
			}
		}
	case "Cluster":
		s.Ready, s.Desired = d.Status.ReadyInst, d.Status.Instances
		set("primary", d.Status.Primary)
	case "Certificate":
		set("notAfter", d.Status.NotAfter)
	case "Workflow":
		s.Phase = d.Status.Phase
		set("progress", d.Status.Progress)
	}
}

// tightestQuota 는 한도에 가장 가까운 항목과 그 사용률(%)이다. 한도가 0 인 것은 일부러 막아 둔 것이라 뺀다.
func tightestQuota(hard, used map[string]string) (string, int64) {
	best, percent := "", int64(-1)
	for _, name := range slices.Sorted(maps.Keys(hard)) {
		limit, err := resource.ParseQuantity(hard[name])
		if err != nil || limit.Sign() <= 0 {
			continue
		}
		now, err := resource.ParseQuantity(used[name])
		if err != nil {
			continue
		}
		if p := int64(now.AsApproximateFloat64() / limit.AsApproximateFloat64() * 100); p > percent {
			best, percent = name, p
		}
	}
	return best, percent
}
