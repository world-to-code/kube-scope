package api

import (
	"cmp"
	"encoding/json"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 클러스터 정보: 노드와 기본 구성 요소의 버전, Helm 차트. 이미 수집한 것만 모은다.
// Helm 의 릴리스 기록은 Secret 에 있어 읽지 않는다. 차트는 워크로드의 라벨과 Argo CD 의 설정으로 안다.

// NodeVersion 은 노드 하나의 버전이다.
type NodeVersion struct {
	Node    ResourceRef `json:"node"`
	Kubelet string      `json:"kubelet"`
	Runtime string      `json:"runtime"` // CRI 런타임: containerd://2.2.2
	OS      string      `json:"os"`
	Kernel  string      `json:"kernel"`
	Arch    string      `json:"arch"`
	// Reserved 는 노드에 배정된 Pod 의 요청 합과 할당 가능량이다. 할당 가능량을 모르면 없다.
	Reserved *NodeReserved `json:"reserved,omitempty"`
}

// NodeReserved 는 노드의 예약(요청 합) 대 할당 가능량이다. CPU 는 코어, 메모리는 바이트.
// Partial 이면 볼 수 없거나 요청을 모르는 Pod 가 있어 실제보다 작을 수 있다.
type NodeReserved struct {
	CPU       float64 `json:"cpu"`
	CPUMax    float64 `json:"cpuMax"`
	Memory    int64   `json:"memory"`
	MemoryMax int64   `json:"memoryMax"`
	Pods      int64   `json:"pods"`
	PodsMax   int64   `json:"podsMax"`
	Partial   bool    `json:"partial"`
}

// reservedOf 는 노드 하나의 예약이다. allPods 는 보는 사람이 모든 Pod 를 볼 수 있는지다.
func reservedOf(r store.ResourceRow, load map[string]*nodeLoad, unplaced, allPods bool) *NodeReserved {
	node, ok := readSched(r)
	if !ok || len(node.Status.Allocatable) == 0 {
		return nil
	}
	a := node.Status.Allocatable
	cpu, mem, pods := a[corev1.ResourceCPU], a[corev1.ResourceMemory], a[corev1.ResourcePods]
	out := &NodeReserved{CPUMax: cpu.AsApproximateFloat64(), MemoryMax: mem.Value(), PodsMax: pods.Value(), Partial: unplaced || !allPods}
	if l := load[r.Name]; l != nil {
		c, m := l.used[corev1.ResourceCPU], l.used[corev1.ResourceMemory]
		out.CPU, out.Memory, out.Pods = c.AsApproximateFloat64(), m.Value(), l.pods
		out.Partial = out.Partial || l.unknown
	}
	return out
}

// Component 는 실행 중인 Pod 의 이미지로 알아낸 구성 요소다. 버전은 이미지의 태그다.
type Component struct {
	Role     string   `json:"role"` // control, network, storage, addon
	Name     string   `json:"name"`
	Versions []string `json:"versions"` // 둘 이상이면 섞여 있다
	Pods     int      `json:"pods"`
}

// ChartApp 은 차트를 배포하는 Argo CD 앱이다.
type ChartApp struct {
	ResourceRef
	Chart    string     `json:"chart"`   // 앱에 적은 차트. 하위 차트면 줄의 차트와 다르다
	Version  string     `json:"version"` // 앱에 적은 버전
	Sync     string     `json:"sync"`
	Health   string     `json:"health"`
	SyncedAt *time.Time `json:"syncedAt"` // 마지막으로 끝난 동기화
}

// Chart 는 설치된 Helm 차트 하나다.
type Chart struct {
	Chart      string `json:"chart"`
	Version    string `json:"version"`    // 워크로드의 라벨. 없으면 빈 문자열
	AppVersion string `json:"appVersion"` // 안에 든 프로그램의 버전
	Namespace  string `json:"namespace"`
	Release    string `json:"release"`
	Workloads  int    `json:"workloads"`
	// Oldest 는 가장 오래된 워크로드가 만들어진 때다. 다시 만들었으면 설치한 때보다 늦다.
	Oldest *time.Time `json:"oldest"`
	App    *ChartApp  `json:"app"`
	// Install 은 이 차트를 설치한 것이다 (Install.ID).
	Install string `json:"install"`
}

// Install 은 Argo CD 앱이나 Helm 릴리스 하나가 설치한 워크로드다.
type Install struct {
	// ID 는 argo:<앱> 또는 helm:<네임스페이스>/<릴리스>. CRD 의 installer 와 같은 값이다.
	ID        string            `json:"id"`
	App       *InstallApp       `json:"app"`
	Workloads []InstallWorkload `json:"workloads"`
}

// InstallApp 은 설치를 맡은 Argo CD 앱이다. 차트를 쓰지 않는 앱(Git 의 매니페스트)도 온다.
type InstallApp struct {
	ResourceRef
	Sync   string `json:"sync"`
	Health string `json:"health"`
}

// InstallWorkload 는 워크로드와 그 상태다.
type InstallWorkload struct {
	ResourceRef
	Status string `json:"status"`
	Reason string `json:"reason"`
}

// ClusterInfo 는 클러스터 정보의 응답이다.
type ClusterInfo struct {
	At         time.Time     `json:"at"`
	Nodes      []NodeVersion `json:"nodes"`
	Components []Component   `json:"components"`
	Charts     []Chart       `json:"charts"`
	Installs   []Install     `json:"installs"`
}

// components 는 이미지 경로의 끝으로 구성 요소를 찾는다.
var components = []struct{ image, role, name string }{
	{"kube-apiserver", "control", "API 서버"},
	{"kube-controller-manager", "control", "컨트롤러 매니저"},
	{"kube-scheduler", "control", "스케줄러"},
	{"etcd", "control", "etcd"},
	{"cilium/cilium", "network", "Cilium (CNI)"},
	{"calico/node", "network", "Calico (CNI)"},
	{"flannel/flannel", "network", "Flannel (CNI)"},
	{"kube-proxy", "network", "kube-proxy"},
	{"coredns/coredns", "network", "CoreDNS"},
	{"cilium/cilium-envoy", "network", "Cilium Envoy"},
	{"cilium/hubble-relay", "network", "Hubble Relay"},
	{"longhornio/longhorn-manager", "storage", "Longhorn (CSI)"},
	{"rook/ceph", "storage", "Rook Ceph (CSI)"},
	{"metrics-server/metrics-server", "addon", "Metrics Server"},
	{"cilium/tetragon", "addon", "Tetragon"},
}

// chartLabel 은 helm.sh/chart 의 "이름-버전" 이다. 이름에도 - 가 들어간다.
var chartLabel = regexp.MustCompile(`^(.+?)-(v?\d+\.\d+\.\d+.*)$`)

// splitImage 는 이미지를 저장소와 태그로 나눈다. 태그가 없으면(digest 만 있으면) 빈 문자열이다.
func splitImage(image string) (repo, tag string) {
	repo, _, _ = strings.Cut(image, "@")
	if i := strings.LastIndex(repo, ":"); i > strings.LastIndex(repo, "/") {
		return repo[:i], repo[i+1:]
	}
	return repo, ""
}

// installID 는 워크로드를 설치한 것이다. 둘 다 아니면 빈 문자열이다.
func installID(namespace string, labels, annotations map[string]string) string {
	if app, _, ok := strings.Cut(annotations["argocd.argoproj.io/tracking-id"], ":"); ok && app != "" {
		return "argo:" + app
	}
	if release := annotations["meta.helm.sh/release-name"]; release != "" {
		return "helm:" + cmp.Or(annotations["meta.helm.sh/release-namespace"], namespace) + "/" + release
	}
	if release := labels["app.kubernetes.io/instance"]; release != "" && (labels["app.kubernetes.io/managed-by"] == "Helm" || labels["helm.sh/chart"] != "") {
		return "helm:" + namespace + "/" + release
	}
	return ""
}

type infoFacts struct {
	CreatedAt *time.Time `json:"createdAt"`
	Meta      struct {
		Labels      map[string]string `json:"labels"`
		Annotations map[string]string `json:"annotations"`
	} `json:"meta"`
	Spec struct {
		Containers []struct {
			Image string `json:"image"`
		} `json:"containers"`
		Source struct {
			Chart          string `json:"chart"`
			TargetRevision string `json:"targetRevision"`
		} `json:"source"`
		DestinationNamespace string `json:"destinationNamespace"`
	} `json:"spec"`
	Status struct {
		Phase    string `json:"phase"`
		NodeInfo struct {
			Kubelet string `json:"kubeletVersion"`
			Runtime string `json:"containerRuntimeVersion"`
			OS      string `json:"osImage"`
			Kernel  string `json:"kernelVersion"`
			Arch    string `json:"architecture"`
		} `json:"nodeInfo"`
		Sync      string `json:"sync"`
		Health    string `json:"health"`
		Operation struct {
			FinishedAt *time.Time `json:"finishedAt"`
		} `json:"operation"`
	} `json:"status"`
}

// ClusterInfo 는 이 상태에서 보이는 것만으로 클러스터 정보를 만든다.
func (st *State) ClusterInfo(allPods bool) ClusterInfo {
	load, unplaced := nodeLoads(st, "")
	out := ClusterInfo{At: st.At, Nodes: []NodeVersion{}, Components: []Component{}, Charts: []Chart{}, Installs: []Install{}}
	pods := make([]int, len(components))
	versions := make([]map[string]bool, len(components))
	type key struct{ ns, release, chart, version, app, install string }
	charts := map[key]*Chart{}
	apps := map[string]*ChartApp{} // Argo CD 앱 이름 → 앱. 이름이 겹치면 어느 것인지 모르므로 nil
	appNS := map[string]string{}
	argo := map[string]*InstallApp{} // 모든 Argo CD 앱. 이름이 겹치면 nil
	installs := map[string][]InstallWorkload{}

	for _, r := range st.Rows {
		switch r.Kind {
		case "Node", "Pod", "Application", "Deployment", "StatefulSet", "DaemonSet":
		default:
			continue
		}
		var f infoFacts
		if len(r.StatusJSON) == 0 || json.Unmarshal(r.StatusJSON, &f) != nil {
			continue
		}
		ref := ResourceRef{UID: r.UID, Kind: r.Kind, Namespace: r.Namespace, Name: r.Name}
		switch r.Kind {
		case "Node":
			n := f.Status.NodeInfo
			out.Nodes = append(out.Nodes, NodeVersion{Node: ref, Kubelet: n.Kubelet, Runtime: n.Runtime, OS: n.OS, Kernel: n.Kernel, Arch: n.Arch, Reserved: reservedOf(r, load, unplaced, allPods)})
		case "Pod":
			if f.Status.Phase != "Running" {
				continue
			}
			seen := map[int]bool{} // 같은 이미지를 쓰는 컨테이너가 여럿이어도 Pod 는 하나다
			for _, c := range f.Spec.Containers {
				repo, tag := splitImage(c.Image)
				i := slices.IndexFunc(components, func(c struct{ image, role, name string }) bool { return strings.HasSuffix("/"+repo, "/"+c.image) })
				if i < 0 {
					continue
				}
				if !seen[i] {
					seen[i] = true
					pods[i]++
				}
				if tag != "" {
					if versions[i] == nil {
						versions[i] = map[string]bool{}
					}
					versions[i][tag] = true
				}
			}
		case "Application":
			if _, dup := argo[r.Name]; dup {
				argo[r.Name] = nil
			} else {
				argo[r.Name] = &InstallApp{ResourceRef: ref, Sync: f.Status.Sync, Health: f.Status.Health}
			}
			if f.Spec.Source.Chart == "" {
				continue
			}
			if _, dup := apps[r.Name]; dup {
				apps[r.Name] = nil
				continue
			}
			apps[r.Name] = &ChartApp{ResourceRef: ref, Chart: f.Spec.Source.Chart, Version: f.Spec.Source.TargetRevision, Sync: f.Status.Sync, Health: f.Status.Health, SyncedAt: f.Status.Operation.FinishedAt}
			appNS[r.Name] = f.Spec.DestinationNamespace
		default:
			install := installID(r.Namespace, f.Meta.Labels, f.Meta.Annotations)
			if install != "" {
				installs[install] = append(installs[install], InstallWorkload{ResourceRef: ref, Status: normStatus(r.Status), Reason: r.Reason})
			}
			m := chartLabel.FindStringSubmatch(f.Meta.Labels["helm.sh/chart"])
			if m == nil {
				continue
			}
			app, _, _ := strings.Cut(f.Meta.Annotations["argocd.argoproj.io/tracking-id"], ":")
			k := key{r.Namespace, f.Meta.Labels["app.kubernetes.io/instance"], m[1], m[2], app, install}
			c := charts[k]
			if c == nil {
				c = &Chart{Chart: k.chart, Version: k.version, Namespace: k.ns, Release: k.release, Install: k.install}
				charts[k] = c
			}
			c.Workloads++
			if v := f.Meta.Labels["app.kubernetes.io/version"]; v != "" && (c.AppVersion == "" || v < c.AppVersion) {
				c.AppVersion = v // 워크로드마다 다르면 늘 같은 것을 고른다
			}
			if f.CreatedAt != nil && (c.Oldest == nil || f.CreatedAt.Before(*c.Oldest)) {
				c.Oldest = f.CreatedAt
			}
		}
	}

	for i, c := range components {
		if pods[i] == 0 {
			continue
		}
		vs := make([]string, 0, len(versions[i]))
		for v := range versions[i] {
			vs = append(vs, v)
		}
		slices.Sort(vs)
		out.Components = append(out.Components, Component{Role: c.role, Name: c.name, Versions: vs, Pods: pods[i]})
	}
	covered := map[string]bool{}
	for k, c := range charts {
		if app := apps[k.app]; app != nil {
			c.App = app
			covered[k.app] = covered[k.app] || app.Chart == c.Chart
		}
		out.Charts = append(out.Charts, *c)
	}
	// 라벨로 찾지 못한 차트(CRD 만 있거나 하위 차트만 라벨이 있는 것)는 앱의 설정으로 보여 준다.
	for name, app := range apps {
		if app != nil && !covered[name] {
			out.Charts = append(out.Charts, Chart{Chart: app.Chart, Namespace: appNS[name], Release: name, App: app, Install: "argo:" + name})
		}
	}
	for name, app := range argo {
		if id := "argo:" + name; app != nil && installs[id] == nil {
			installs[id] = []InstallWorkload{}
		}
	}
	for id, ws := range installs {
		slices.SortFunc(ws, func(a, b InstallWorkload) int {
			return cmp.Or(severityRank[b.Status]-severityRank[a.Status], strings.Compare(a.Name, b.Name), strings.Compare(a.UID, b.UID))
		})
		name, _ := strings.CutPrefix(id, "argo:")
		out.Installs = append(out.Installs, Install{ID: id, App: argo[name], Workloads: ws})
	}
	slices.SortFunc(out.Installs, func(a, b Install) int { return strings.Compare(a.ID, b.ID) })
	sort.Slice(out.Nodes, func(i, j int) bool { return out.Nodes[i].Node.Name < out.Nodes[j].Node.Name })
	sort.Slice(out.Charts, func(i, j int) bool {
		a, b := out.Charts[i], out.Charts[j]
		return slices.Compare([]string{a.Chart, a.Namespace, a.Release, a.Version}, []string{b.Chart, b.Namespace, b.Release, b.Version}) < 0
	})
	return out
}

func (s *Server) clusterInfo(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	scope := store.ScopeFrom(r.Context())
	return st.ClusterInfo(scope.SeesAll(store.StateAction(at), "Pod")), nil
}
