package api

import (
	"encoding/json"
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
	Restarts *int64   `json:"restarts,omitempty"`
	Node     string   `json:"node,omitempty"`
	IP       string   `json:"ip,omitempty"`
	Images   []string `json:"images,omitempty"`

	// Job, CronJob
	Succeeded    *int64     `json:"succeeded,omitempty"`
	Failed       *int64     `json:"failed,omitempty"`
	CompletedAt  *time.Time `json:"completedAt,omitempty"`
	LastSchedule *time.Time `json:"lastSchedule,omitempty"`

	// Service
	Type      string `json:"type,omitempty"`
	ClusterIP string `json:"clusterIP,omitempty"`

	// 저장소
	Phase        string `json:"phase,omitempty"`
	StorageClass string `json:"storageClass,omitempty"`
	Volume       string `json:"volume,omitempty"` // PVC → PV 이름
	Claim        string `json:"claim,omitempty"`  // PV → "네임스페이스/PVC 이름"

	// Node
	CPU    string `json:"cpu,omitempty"`
	Memory string `json:"memory,omitempty"`

	// ConfigMap
	Keys *int64 `json:"keys,omitempty"`

	// HorizontalPodAutoscaler (Ready = 지금 개수, Desired = 원하는 개수)
	Min    *int64 `json:"min,omitempty"`
	Max    *int64 `json:"max,omitempty"`
	Target string `json:"target,omitempty"` // "종류/이름"

	// Gateway (Type = GatewayClass, IP = 주소), HTTPRoute
	Routes   *int64   `json:"routes,omitempty"`
	Hosts    []string `json:"hosts,omitempty"`
	Gateways []string `json:"gateways,omitempty"` // "네임스페이스/이름"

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
		Type             string `json:"type"`
		ClusterIP        string `json:"clusterIP"`
		VolumeName       string `json:"volumeName"`
		StorageClassName string `json:"storageClassName"`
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
