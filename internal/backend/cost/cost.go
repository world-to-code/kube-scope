// Package cost 는 수집한 요청량, 사용량, 저장소, 노드로 비용을 추정한다.
// 숫자는 모두 입력에서 계산한다. 단가는 클러스터마다 최고 관리자가 정하고, 정하지 않았으면 기본 단가를 쓴다.
package cost

import (
	"math"
	"slices"
	"strings"
	"time"
)

// HoursPerMonth 는 한 달의 시간이다.
const HoursPerMonth = 730

const gib = 1 << 30

// Price 는 클러스터의 단가다.
type Price struct {
	// Mode 는 rate(자원 단가를 직접 넣음)나 node(노드 한 대의 월 비용을 넣음)다.
	Mode           string     `json:"mode"`
	Currency       string     `json:"currency"`
	CPUHour        float64    `json:"cpuHour"`
	MemoryGBHour   float64    `json:"memoryGbHour"`
	StorageGBMonth float64    `json:"storageGbMonth"`
	NodeMonth      float64    `json:"nodeMonth"`
	Default        bool       `json:"default"`
	UpdatedBy      string     `json:"updatedBy,omitempty"`
	UpdatedAt      *time.Time `json:"updatedAt,omitempty"`
}

// DefaultPrice 는 단가를 정하지 않았을 때 쓰는 AWS 일반 단가다 (vCPU·시간, GiB·시간, 저장소 GiB·월).
func DefaultPrice() Price {
	return Price{Mode: "rate", Currency: "USD", CPUHour: 0.04048, MemoryGBHour: 0.00543, StorageGBMonth: 0.08, Default: true}
}

// Valid 는 단가가 쓸 만한지 본다.
func (p Price) Valid() bool {
	ok := func(v float64) bool { return v >= 0 && v < 1e9 && !math.IsNaN(v) }
	if (p.Mode != "rate" && p.Mode != "node") || (p.Currency != "USD" && p.Currency != "KRW") {
		return false
	}
	if !ok(p.CPUHour) || !ok(p.MemoryGBHour) || !ok(p.StorageGBMonth) || !ok(p.NodeMonth) {
		return false
	}
	if p.Mode == "node" {
		return p.NodeMonth > 0
	}
	return p.CPUHour > 0 || p.MemoryGBHour > 0
}

// Ref 는 워크로드다.
type Ref struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
}

// Usage 는 최근 사용량의 p95 다.
type Usage struct {
	CPU    float64 // 코어
	Memory float64 // 바이트
}

// Pod 는 지금 있는 Pod 하나다.
type Pod struct {
	UID       string // 사용량을 잇는 데만 쓴다
	Namespace string
	Name      string
	Node      string
	Workload  Ref
	CPU       float64 // 요청 코어
	Memory    float64 // 요청 바이트
	Claims    []string
	// Usage 는 사용량을 모르면(기록이 짧거나 권한이 없음) nil 이다.
	Usage *Usage
}

// Claim 은 PVC 다. Bytes 가 0 이면 크기를 모른다.
type Claim struct {
	Namespace string
	Name      string
	Phase     string
	Bytes     float64
}

// Volume 은 PV 다.
type Volume struct {
	Name  string
	Phase string
	Bytes float64
}

// Node 는 노드의 할당 가능량이다.
type Node struct {
	Name   string
	CPU    float64
	Memory float64
}

// Input 은 계산의 재료다. Full 이면 노드와 PV 도 내준다 (범위가 없는 사람).
// Namespace 가 있으면 그 네임스페이스의 Pod·PVC 만 센다 (남는 노드는 노드 위의 모든 Pod 로 판단한다).
type Input struct {
	Namespace string
	Price     Price
	Pods      []Pod
	Claims    []Claim
	Volumes   []Volume
	Nodes     []Node
	Full      bool
	// Peaks 는 워크로드마다("네임스페이스/종류/이름") Pod 하나의 가장 큰 사용량이다 (Prometheus 에 남은 기간, 14일까지).
	// 있으면 추천을 이 값에서 낸다. 없으면 Pod 마다의 24시간 p95 를 쓴다.
	Peaks map[string]Usage
	// PeakSince 는 Peaks 가 본 가장 이른 시각이다.
	PeakSince time.Time
}

// Basis 는 추천이 무엇에서 나왔는지다. peak 는 Since 부터의 가장 큰 사용량, p95 는 24시간 p95 다.
type Basis struct {
	Kind  string     `json:"kind"`
	Since *time.Time `json:"since,omitempty"`
}

// Rates 는 실제로 쓴 시간당·월 단가다 (node 방식이면 노드 비용에서 나눈 값).
type Rates struct {
	CPUHour        float64 `json:"cpuHour"`
	MemoryGBHour   float64 `json:"memoryGbHour"`
	StorageGBMonth float64 `json:"storageGbMonth"`
}

// Summary 는 첫 줄의 숫자다. 금액은 모두 한 달 기준이다.
type Summary struct {
	Monthly float64 `json:"monthly"`
	Compute float64 `json:"compute"`
	Storage float64 `json:"storage"`
	Savings float64 `json:"savings"`
	Idle    float64 `json:"idle"`
	// Efficiency 는 사용 ÷ 요청 (0~1). 사용량을 아는 Pod 가 없으면 nil.
	Efficiency *float64 `json:"efficiency"`
	Measured   int      `json:"measured"`
	Unmeasured int      `json:"unmeasured"`
	// UnknownSize 는 크기를 몰라 금액에서 뺀 PVC 수다.
	UnknownSize int `json:"unknownSize"`
}

// Workload 는 줄일 곳의 한 줄이다. 요청·사용·추천은 Pod 하나 기준이다.
type Workload struct {
	Namespace  string  `json:"namespace"`
	Kind       string  `json:"kind"`
	Name       string  `json:"name"`
	Pods       int     `json:"pods"`
	CPU        float64 `json:"cpu"`
	Memory     float64 `json:"memory"`
	CPUUsed    float64 `json:"cpuUsed"`
	MemoryUsed float64 `json:"memoryUsed"`
	CPUWant    float64 `json:"cpuWant"`
	MemoryWant float64 `json:"memoryWant"`
	Monthly    float64 `json:"monthly"`
	Savings    float64 `json:"savings"`
	// Under 면 요청이 사용보다 작다. 절감액은 내지 않는다.
	Under bool `json:"under"`
}

// Namespace 는 네임스페이스별 비용이다.
type Namespace struct {
	Namespace  string   `json:"namespace"`
	CPU        float64  `json:"cpu"`
	Memory     float64  `json:"memory"`
	Storage    float64  `json:"storage"`
	Total      float64  `json:"total"`
	Efficiency *float64 `json:"efficiency"`
}

// Orphan 은 아무도 쓰지 않는 저장소다. Monthly 는 크기를 모르면 nil.
type Orphan struct {
	Kind      string   `json:"kind"`
	Namespace string   `json:"namespace,omitempty"`
	Name      string   `json:"name"`
	Phase     string   `json:"phase"`
	Bytes     float64  `json:"bytes"`
	Monthly   *float64 `json:"monthly"`
}

// NodeCost 는 요청이 할당 가능량의 20% 아래인 노드다.
type NodeCost struct {
	Name     string  `json:"name"`
	CPUShare float64 `json:"cpuShare"`
	MemShare float64 `json:"memoryShare"`
	Pods     int     `json:"pods"`
	Monthly  float64 `json:"monthly"`
}

// Report 는 비용 화면 전체다.
type Report struct {
	Price      Price       `json:"price"`
	Rates      Rates       `json:"rates"`
	Summary    Summary     `json:"summary"`
	Workloads  []Workload  `json:"workloads"`
	Basis      Basis       `json:"basis"`
	Namespaces []Namespace `json:"namespaces"`
	Orphans    []Orphan    `json:"orphans"`
	// Nodes 는 범위가 없는 사람에게만 준다 (그 밖에는 null).
	Nodes []NodeCost `json:"nodes"`
	// Partial 이면 사용량을 읽지 않고 만든 것이다. 줄일 곳, 놀고 있는 몫, 효율은 아직 모른다.
	Partial bool `json:"partial,omitempty"`
	// Refining 이면 최대 사용량을 아직 읽는 중이라 24시간 p95 로 먼저 추천했다. 잠시 뒤 다시 물으면 바뀐다.
	Refining bool `json:"refining,omitempty"`
}

// 남는 노드의 기준: 요청 합이 할당 가능량의 이 비율 아래 (CPU·메모리 둘 다)
const idleNodeShare = 0.2

// 줄일 곳의 기준: 지금 요청이 추천의 이 배수를 넘는다
const overFactor = 1.5

// RatesOf 는 실제로 쓸 단가다. node 방식이면 노드 비용의 반을 CPU, 반을 메모리 몫으로 보고 할당 가능량으로 나눈다.
func RatesOf(p Price, nodes []Node) Rates {
	r := Rates{CPUHour: p.CPUHour, MemoryGBHour: p.MemoryGBHour, StorageGBMonth: p.StorageGBMonth}
	if p.Mode != "node" {
		return r
	}
	var cpu, mem float64
	for _, n := range nodes {
		cpu += n.CPU
		mem += n.Memory
	}
	r.CPUHour, r.MemoryGBHour = 0, 0
	total := p.NodeMonth * float64(len(nodes))
	if cpu > 0 {
		r.CPUHour = total / 2 / (cpu * HoursPerMonth)
	}
	if mem > 0 {
		r.MemoryGBHour = total / 2 / (mem / gib * HoursPerMonth)
	}
	return r
}

func (r Rates) cpu(cores float64) float64  { return cores * r.CPUHour * HoursPerMonth }
func (r Rates) mem(bytes float64) float64  { return bytes / gib * r.MemoryGBHour * HoursPerMonth }
func (r Rates) disk(bytes float64) float64 { return bytes / gib * r.StorageGBMonth }

// WantCPU 와 WantMemory 는 추천 요청량이다: 사용량(최대 또는 p95)에 20% 여유, CPU 는 10m, 메모리는 16Mi 단위로 올림 (YAML 편집의 추천과 같다).
func WantCPU(p95 float64) float64 {
	return math.Max(10, math.Ceil(p95*1000*1.2/10)*10) / 1000
}

func WantMemory(p95 float64) float64 {
	const unit = 16 << 20
	return math.Max(unit, math.Ceil(p95*1.2/unit)*unit)
}

func minSavings(currency string) float64 {
	if currency == "KRW" {
		return 1000
	}
	return 1
}

// Compute 는 입력으로 보고서를 만든다.
func Compute(in Input) Report {
	rates := RatesOf(in.Price, in.Nodes)
	rep := Report{Price: in.Price, Rates: rates, Workloads: []Workload{}, Namespaces: []Namespace{}, Orphans: []Orphan{}}

	type nsAcc struct {
		Namespace
		used, req float64
	}
	nss := map[string]*nsAcc{}
	ns := func(name string) *nsAcc {
		if nss[name] == nil {
			nss[name] = &nsAcc{Namespace: Namespace{Namespace: name}}
		}
		return nss[name]
	}
	type wlAcc struct {
		Workload
		used, req float64
		measured  int
		cpuReq    float64
		memReq    float64
	}
	wls := map[string]*wlAcc{}
	var used, req float64
	inUse := map[string]bool{}
	for _, p := range in.Pods {
		if in.Namespace != "" && p.Namespace != in.Namespace {
			continue
		}
		c, m := rates.cpu(p.CPU), rates.mem(p.Memory)
		rep.Summary.Compute += c + m
		a := ns(p.Namespace)
		a.CPU += c
		a.Memory += m
		for _, cl := range p.Claims {
			inUse[p.Namespace+"/"+cl] = true
		}
		key := p.Namespace + "/" + p.Workload.Kind + "/" + p.Workload.Name
		w := wls[key]
		if w == nil {
			w = &wlAcc{Workload: Workload{Namespace: p.Namespace, Kind: p.Workload.Kind, Name: p.Workload.Name}}
			wls[key] = w
		}
		w.Pods++
		w.Monthly += c + m
		w.cpuReq += p.CPU
		w.memReq += p.Memory
		if p.Usage == nil {
			rep.Summary.Unmeasured++
			continue
		}
		rep.Summary.Measured++
		u := rates.cpu(math.Min(p.Usage.CPU, p.CPU)) + rates.mem(math.Min(p.Usage.Memory, p.Memory))
		used += u
		req += c + m
		a.used += u
		a.req += c + m
		rep.Summary.Idle += rates.cpu(math.Max(0, p.CPU-p.Usage.CPU)) + rates.mem(math.Max(0, p.Memory-p.Usage.Memory))
		w.measured++
		w.CPUUsed = math.Max(w.CPUUsed, p.Usage.CPU)
		w.MemoryUsed = math.Max(w.MemoryUsed, p.Usage.Memory)
	}
	if req > 0 {
		e := used / req
		rep.Summary.Efficiency = &e
	}

	rep.Basis = Basis{Kind: "p95"}
	if in.Peaks != nil {
		since := in.PeakSince.UTC()
		rep.Basis = Basis{Kind: "peak", Since: &since}
	}
	for key, w := range wls {
		w.CPU, w.Memory = w.cpuReq/float64(w.Pods), w.memReq/float64(w.Pods)
		if pk, ok := in.Peaks[key]; ok && (pk.CPU > 0 || pk.Memory > 0) {
			// 최대는 지난 24시간도 품지만, 수집 간격이 달라 p95 가 더 클 수도 있어 둘 중 큰 값
			w.CPUUsed, w.MemoryUsed = math.Max(w.CPUUsed, pk.CPU), math.Max(w.MemoryUsed, pk.Memory)
			w.measured = max(w.measured, 1)
		}
		if w.measured == 0 {
			continue
		}
		w.CPUWant, w.MemoryWant = WantCPU(w.CPUUsed), WantMemory(w.MemoryUsed)
		if (w.CPU > 0 && w.CPU < w.CPUUsed) || (w.Memory > 0 && w.Memory < w.MemoryUsed) {
			w.Under = true
			rep.Workloads = append(rep.Workloads, w.Workload)
			continue
		}
		var save float64
		if w.CPU > w.CPUWant*overFactor {
			save += rates.cpu(w.CPU - w.CPUWant)
		}
		if w.Memory > w.MemoryWant*overFactor {
			save += rates.mem(w.Memory - w.MemoryWant)
		}
		save *= float64(w.Pods)
		if save >= minSavings(in.Price.Currency) {
			w.Savings = save
			rep.Summary.Savings += save
			rep.Workloads = append(rep.Workloads, w.Workload)
		}
	}
	slices.SortFunc(rep.Workloads, func(a, b Workload) int {
		if a.Under != b.Under {
			if a.Under {
				return 1
			}
			return -1
		}
		if d := cmpDesc(a.Savings, b.Savings); d != 0 {
			return d
		}
		return strings.Compare(a.Namespace+"/"+a.Name, b.Namespace+"/"+b.Name)
	})

	for _, c := range in.Claims {
		if in.Namespace != "" && c.Namespace != in.Namespace {
			continue
		}
		var monthly *float64
		if c.Bytes > 0 {
			v := rates.disk(c.Bytes)
			monthly = &v
			rep.Summary.Storage += v
			ns(c.Namespace).Storage += v
		} else {
			rep.Summary.UnknownSize++
		}
		if c.Phase == "Bound" && !inUse[c.Namespace+"/"+c.Name] {
			rep.Orphans = append(rep.Orphans, Orphan{Kind: "PersistentVolumeClaim", Namespace: c.Namespace, Name: c.Name, Phase: c.Phase, Bytes: c.Bytes, Monthly: monthly})
		}
	}
	if in.Full && in.Namespace == "" {
		for _, v := range in.Volumes {
			if v.Phase != "Released" && v.Phase != "Available" {
				continue
			}
			var monthly *float64
			if v.Bytes > 0 {
				m := rates.disk(v.Bytes)
				monthly = &m
			}
			rep.Orphans = append(rep.Orphans, Orphan{Kind: "PersistentVolume", Name: v.Name, Phase: v.Phase, Bytes: v.Bytes, Monthly: monthly})
		}
	}
	slices.SortFunc(rep.Orphans, func(a, b Orphan) int {
		if d := cmpDesc(deref(a.Monthly), deref(b.Monthly)); d != 0 {
			return d
		}
		return strings.Compare(a.Namespace+"/"+a.Name, b.Namespace+"/"+b.Name)
	})

	rep.Summary.Monthly = rep.Summary.Compute + rep.Summary.Storage
	for _, a := range nss {
		a.Total = a.CPU + a.Memory + a.Storage
		if a.req > 0 {
			e := a.used / a.req
			a.Efficiency = &e
		}
		rep.Namespaces = append(rep.Namespaces, a.Namespace)
	}
	slices.SortFunc(rep.Namespaces, func(a, b Namespace) int {
		if d := cmpDesc(a.Total, b.Total); d != 0 {
			return d
		}
		return strings.Compare(a.Namespace, b.Namespace)
	})

	if in.Full {
		rep.Nodes = idleNodes(in, rates)
	}
	return rep
}

func idleNodes(in Input, rates Rates) []NodeCost {
	type sum struct {
		cpu, mem float64
		pods     int
	}
	on := map[string]*sum{}
	for _, p := range in.Pods {
		if p.Node == "" {
			continue
		}
		if on[p.Node] == nil {
			on[p.Node] = &sum{}
		}
		on[p.Node].cpu += p.CPU
		on[p.Node].mem += p.Memory
		on[p.Node].pods++
	}
	out := []NodeCost{}
	for _, n := range in.Nodes {
		if n.CPU <= 0 || n.Memory <= 0 {
			continue
		}
		s := on[n.Name]
		if s == nil {
			s = &sum{}
		}
		c := NodeCost{Name: n.Name, CPUShare: s.cpu / n.CPU, MemShare: s.mem / n.Memory, Pods: s.pods}
		if c.CPUShare >= idleNodeShare || c.MemShare >= idleNodeShare {
			continue
		}
		if in.Price.Mode == "node" {
			c.Monthly = in.Price.NodeMonth
		} else {
			c.Monthly = rates.cpu(n.CPU) + rates.mem(n.Memory)
		}
		out = append(out, c)
	}
	slices.SortFunc(out, func(a, b NodeCost) int { return strings.Compare(a.Name, b.Name) })
	return out
}

func cmpDesc(a, b float64) int {
	switch {
	case a > b:
		return -1
	case a < b:
		return 1
	}
	return 0
}

func deref(v *float64) float64 {
	if v == nil {
		return 0
	}
	return *v
}
