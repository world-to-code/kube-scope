package api

import (
	"encoding/json"
	"strconv"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Summary 는 표의 열로 쓰는 종류별 요약이다. 해당하지 않는 필드는 빠진다.
type Summary struct {
	CreatedAt *time.Time `json:"createdAt,omitempty"` // 쿠버네티스가 만든 시각

	// 워크로드: 준비된 수 / 원하는 수
	Ready     *int64 `json:"ready,omitempty"`
	Desired   *int64 `json:"desired,omitempty"`
	UpToDate  *int64 `json:"upToDate,omitempty"`
	Available *int64 `json:"available,omitempty"`

	// Pod
	Restarts *int64 `json:"restarts,omitempty"`
	// Deployment: 마지막 배포 (가장 늦게 만든 ReplicaSet). 이미지는 파드 틀의 것
	RolledAt *time.Time `json:"rolledAt,omitempty"`
	Node     string     `json:"node,omitempty"`
	IP       string     `json:"ip,omitempty"`
	Images   []string   `json:"images,omitempty"`

	// Job, CronJob
	Succeeded    *int64     `json:"succeeded,omitempty"`
	Failed       *int64     `json:"failed,omitempty"`
	CompletedAt  *time.Time `json:"completedAt,omitempty"`
	LastSchedule *time.Time `json:"lastSchedule,omitempty"`

	// Service (Ready / Desired = 준비된 엔드포인트 / 전체, 선택자가 있는 Service 만)
	Type      string   `json:"type,omitempty"`
	ClusterIP string   `json:"clusterIP,omitempty"`
	Ports     []string `json:"ports,omitempty"` // "80→8080", "53/UDP", "80:30080"
	selects   bool     // 선택자로 Pod 를 고르는 Service. 엔드포인트를 셀지 정한다

	// 저장소
	Phase        string `json:"phase,omitempty"`
	StorageClass string `json:"storageClass,omitempty"`
	Volume       string `json:"volume,omitempty"` // PVC → PV 이름
	Claim        string `json:"claim,omitempty"`  // PV → "네임스페이스/PVC 이름"
	Pods         *int64 `json:"pods,omitempty"`   // PVC 를 쓰는 Pod 수 (0 이면 아무도 쓰지 않음)

	// Node
	CPU           string `json:"cpu,omitempty"`
	Memory        string `json:"memory,omitempty"`
	Unschedulable bool   `json:"unschedulable,omitempty"` // 배치 멈춤 (cordon)

	// ConfigMap
	Keys *int64 `json:"keys,omitempty"`

	// HorizontalPodAutoscaler (Ready = 지금 개수, Desired = 원하는 개수)
	Min    *int64 `json:"min,omitempty"`
	Max    *int64 `json:"max,omitempty"`
	Target string `json:"target,omitempty"` // "종류/이름"
	Metric string `json:"metric,omitempty"` // 첫 목표: "cpu 80%", "queue 10" (지금 측정값은 자주 바뀌어 저장하지 않는다)

	// Gateway (Type = GatewayClass, IP = 주소), HTTPRoute
	Routes   *int64   `json:"routes,omitempty"`
	Hosts    []string `json:"hosts,omitempty"`
	Gateways []string `json:"gateways,omitempty"` // "네임스페이스/이름"
	Backends []string `json:"backends,omitempty"` // HTTPRoute 가 보내는 Service: "이름:포트 비율%"

	// Extra 는 한 종류에만 쓰는 값이다 (키는 docs/api.md).
	Extra map[string]string `json:"extra,omitempty"`
}

// detail 은 에이전트가 싣는 status_json 중 요약에 쓰는 부분이다.
type detail struct {
	CreatedAt  *time.Time `json:"createdAt"`
	DataKeys   []string   `json:"dataKeys"`
	KeysHidden bool       `json:"keysHidden"`
	// EndpointSlice
	ReadyEndpoints    *int64 `json:"readyEndpointCount"`
	NotReadyEndpoints *int64 `json:"notReadyEndpointCount"`
	Spec              struct {
		Replicas   *int64 `json:"replicas"`
		NodeName   string `json:"nodeName"`
		Containers []struct {
			Image string `json:"image"`
		} `json:"containers"`
		Template struct {
			Containers []struct {
				Image string `json:"image"`
			} `json:"containers"`
		} `json:"template"`
		Type             string `json:"type"`
		ClusterIP        string `json:"clusterIP"`
		VolumeName       string `json:"volumeName"`
		StorageClassName string `json:"storageClassName"`
		Unschedulable    bool   `json:"unschedulable"`
		ClaimRef         *struct {
			Namespace string `json:"namespace"`
			Name      string `json:"name"`
		} `json:"claimRef"`
	} `json:"spec"`
	Status struct {
		Phase             string `json:"phase"`
		PodIP             string `json:"podIP"`
		ContainerStatuses []struct {
			Ready        bool  `json:"ready"`
			RestartCount int64 `json:"restartCount"`
		} `json:"containerStatuses"`
		ReadyReplicas          *int64            `json:"readyReplicas"`
		UpdatedReplicas        *int64            `json:"updatedReplicas"`
		AvailableReplicas      *int64            `json:"availableReplicas"`
		NumberReady            *int64            `json:"numberReady"`
		DesiredNumberScheduled *int64            `json:"desiredNumberScheduled"`
		UpdatedNumberScheduled *int64            `json:"updatedNumberScheduled"`
		NumberAvailable        *int64            `json:"numberAvailable"`
		Succeeded              *int64            `json:"succeeded"`
		Failed                 *int64            `json:"failed"`
		CompletionTime         *time.Time        `json:"completionTime"`
		LastScheduleTime       *time.Time        `json:"lastScheduleTime"`
		Allocatable            map[string]string `json:"allocatable"`
	} `json:"status"`
}

type servicePort struct {
	Port       int64  `json:"port"`
	TargetPort any    `json:"targetPort"` // 숫자나 이름
	Protocol   string `json:"protocol"`
	NodePort   int64  `json:"nodePort"`
}

// text 는 "80→8080", "80:30080", "53/UDP" 처럼 짧게 쓴다.
func (p servicePort) text() string {
	out := strconv.FormatInt(p.Port, 10)
	if p.NodePort > 0 {
		out += ":" + strconv.FormatInt(p.NodePort, 10)
	}
	switch t := p.TargetPort.(type) {
	case float64:
		if int64(t) != p.Port && t > 0 {
			out += "→" + strconv.FormatInt(int64(t), 10)
		}
	case string:
		if t != "" && t != strconv.FormatInt(p.Port, 10) {
			out += "→" + t
		}
	}
	if p.Protocol != "" && p.Protocol != "TCP" {
		out += "/" + p.Protocol
	}
	return out
}

func orZero(v *int64) *int64 {
	if v == nil {
		var z int64
		return &z
	}
	return v
}

// summarize 는 행의 status_json 에서 요약을 만든다. 읽을 수 없으면 nil.
func summarize(r store.ResourceRow) *Summary {
	if len(r.StatusJSON) == 0 {
		return nil
	}
	var d detail
	if err := json.Unmarshal(r.StatusJSON, &d); err != nil {
		return nil // 잘린 JSON 등. 요약이 없을 뿐 리소스는 그대로 보인다.
	}
	s := &Summary{CreatedAt: utcPtr(d.CreatedAt)}
	summarizeLens(r, s)
	switch r.Kind {
	case "Pod":
		n, ready, restarts := int64(len(d.Status.ContainerStatuses)), int64(0), int64(0)
		for _, c := range d.Status.ContainerStatuses {
			if c.Ready {
				ready++
			}
			restarts += c.RestartCount
		}
		if cs := int64(len(d.Spec.Containers)); cs > n {
			n = cs
		}
		s.Ready, s.Desired, s.Restarts = &ready, &n, &restarts
		s.Node, s.IP, s.Phase = d.Spec.NodeName, d.Status.PodIP, d.Status.Phase
		for _, c := range d.Spec.Containers {
			s.Images = append(s.Images, c.Image)
		}
	case "Deployment":
		s.Desired, s.Ready = orZero(d.Spec.Replicas), orZero(d.Status.ReadyReplicas)
		s.UpToDate, s.Available = orZero(d.Status.UpdatedReplicas), orZero(d.Status.AvailableReplicas)
		for _, c := range d.Spec.Template.Containers {
			s.Images = append(s.Images, c.Image)
		}
	case "ReplicaSet", "StatefulSet":
		s.Desired, s.Ready = orZero(d.Spec.Replicas), orZero(d.Status.ReadyReplicas)
	case "DaemonSet":
		s.Desired, s.Ready = orZero(d.Status.DesiredNumberScheduled), orZero(d.Status.NumberReady)
		s.UpToDate, s.Available = orZero(d.Status.UpdatedNumberScheduled), orZero(d.Status.NumberAvailable)
	case "Job":
		s.Succeeded, s.Failed, s.CompletedAt = orZero(d.Status.Succeeded), orZero(d.Status.Failed), utcPtr(d.Status.CompletionTime)
	case "CronJob":
		s.LastSchedule = utcPtr(d.Status.LastScheduleTime)
	case "Service":
		s.Type, s.ClusterIP = d.Spec.Type, d.Spec.ClusterIP
		// 선택자·포트는 다른 종류와 모양이 달라 따로 읽는다 (공용 detail 에 두면 PDB 등의 요약을 읽지 못한다)
		var sv struct {
			Spec struct {
				Selector map[string]string `json:"selector"`
				Ports    []servicePort     `json:"ports"`
			} `json:"spec"`
		}
		if json.Unmarshal(r.StatusJSON, &sv) == nil {
			s.selects = len(sv.Spec.Selector) > 0 && d.Spec.Type != "ExternalName"
			for _, p := range sv.Spec.Ports {
				s.Ports = append(s.Ports, p.text())
			}
		}
	case "EndpointSlice":
		s.Ready = orZero(d.ReadyEndpoints)
		total := *s.Ready + *orZero(d.NotReadyEndpoints)
		s.Desired = &total
	case "PersistentVolumeClaim":
		s.Phase, s.StorageClass, s.Volume = d.Status.Phase, d.Spec.StorageClassName, d.Spec.VolumeName
	case "PersistentVolume":
		s.Phase, s.StorageClass = d.Status.Phase, d.Spec.StorageClassName
		if c := d.Spec.ClaimRef; c != nil {
			s.Claim = c.Namespace + "/" + c.Name
		}
	case "Node":
		s.CPU, s.Memory = d.Status.Allocatable["cpu"], d.Status.Allocatable["memory"]
		s.Unschedulable = d.Spec.Unschedulable
	case "ConfigMap":
		if !d.KeysHidden { // 보이는 것만 세면 실제 개수로 잘못 읽힌다
			n := int64(len(d.DataKeys))
			s.Keys = &n
		}
	case "Namespace":
		s.Phase = d.Status.Phase
	case "HorizontalPodAutoscaler", "Gateway", "HTTPRoute", "GRPCRoute":
		summarizePlatform(s, r)
	default:
		summarizeCatalog(s, r)
	}
	return s
}
