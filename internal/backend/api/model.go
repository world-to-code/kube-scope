// Package api 는 읽기 전용 HTTP API 다 (docs/api.md).
//
// 어느 시각의 상태를 묻는 엔드포인트는 모두 같은 길을 탄다: 저장소에서 그 시각에 살아 있던 리소스 전부를 읽어 (State)
// 메모리에서 거르고, 세고, 관계를 만든다. 리소스가 수천 개인 규모에서는 이쪽이 질의를 여러 벌 짜는 것보다 단순하고 빠르다.
package api

import (
	"encoding/json"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 상태 값. 에이전트가 건강 신호를 내지 않는 종류는 unknown 이고 문제로 세지 않는다.
const (
	StatusHealthy     = "healthy"
	StatusDegraded    = "degraded"
	StatusError       = "error"
	StatusPending     = "pending"
	StatusTerminating = "terminating"
	StatusUnknown     = "unknown"
)

// AllStatuses 는 응답의 byStatus 가 항상 갖는 키다.
var AllStatuses = []string{StatusHealthy, StatusDegraded, StatusError, StatusPending, StatusTerminating, StatusUnknown}

// severityRank: 클수록 나쁘다.
var severityRank = map[string]int{StatusUnknown: 0, StatusHealthy: 1, StatusTerminating: 2, StatusPending: 3, StatusDegraded: 4, StatusError: 5}

func normStatus(s string) string {
	if _, ok := severityRank[s]; ok {
		return s
	}
	return StatusUnknown
}

// Kinds 는 에이전트가 수집하는 종류다.
var Kinds = []string{"Pod", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob", "Service", "Endpoints",
	"EndpointSlice", "Ingress", "ConfigMap", "PersistentVolumeClaim", "PersistentVolume", "Node",
	// 아래는 에이전트에서 켰을 때만 온다 (KUBESCOPE_EXTRA_RESOURCES)
	"Application", "HorizontalPodAutoscaler", "Gateway", "HTTPRoute", "Namespace", "ServiceAccount",
	"PodDisruptionBudget", "ResourceQuota", "LimitRange", "PriorityClass", "StorageClass", "VolumeAttachment",
	"IngressClass", "GatewayClass", "GRPCRoute", "Cluster", "InferenceService", "Certificate", "Workflow"}

// ResourceRef 는 리소스를 가리키는 최소 정보다.
type ResourceRef struct {
	UID       string `json:"uid"`
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

// Resource 는 어느 시각의 리소스 상태다.
type Resource struct {
	ResourceRef
	Status      string       `json:"status"`
	Reason      string       `json:"reason"`
	ObservedAt  time.Time    `json:"observedAt"`
	FirstSeenAt time.Time    `json:"firstSeenAt"`
	Owner       *ResourceRef `json:"owner"`
	Summary     *Summary     `json:"summary"`
}

// Edge 는 리소스 사이의 관계다.
type Edge struct {
	Source string `json:"source"`
	Target string `json:"target"`
	Type   string `json:"type"`
}

// State 는 한 시각에 살아 있던 리소스 전부와 그 사이의 관계다. 만든 뒤에는 바꾸지 않는다 (여러 요청이 같이 읽는다).
type State struct {
	At        time.Time
	Rows      []store.ResourceRow
	byUID     map[string]int
	Edges     []Edge              // owns 포함 전부
	owner     map[string]string   // 자식 uid → 직속 소유자 uid (State 안에 있는 것만)
	children  map[string][]string // 소유자 uid → 자식 uid
	out, in   map[string][]Edge   // owns 가 아닌 관계
	summaries []*Summary          // Rows 와 같은 순서
	rbac      []store.ResourceRow // 역할과 바인딩. RBAC 보기에서만 쓴다
	security  []store.ResourceRow // 정책과 검사 결과. 목록·그래프·집계에는 넣지 않고 보안 보기에서만 쓴다

	appsOnce sync.Once
	apps     []parsedApp // Argo CD Application 의 상태를 한 번만 해석해 둔다 (배포 기록이 배포마다 다시 읽었다)
}

// parsedApp 은 해석한 Application 하나다. 이력은 배포 시각 순으로 정렬해 둔다. 여러 요청이 함께 읽으므로 바꾸지 않는다.
type parsedApp struct {
	row store.ResourceRow
	d   appStatus
}

// argoApps 는 해석할 수 있는 Application 들이다 (지워진 것 포함, 상태 JSON 이 있는 것만).
func (st *State) argoApps() []parsedApp {
	st.appsOnce.Do(func() {
		for _, r := range st.Rows {
			if r.Kind != "Application" || len(r.StatusJSON) == 0 {
				continue
			}
			var d appStatus
			if json.Unmarshal(r.StatusJSON, &d) != nil {
				continue
			}
			sort.SliceStable(d.Status.History, func(i, j int) bool { return d.Status.History[i].DeployedAt.Before(d.Status.History[j].DeployedAt) })
			st.apps = append(st.apps, parsedApp{row: r, d: d})
		}
	})
	return st.apps
}

// NewState 는 행들로 State 를 만든다: 색인과 관계를 한 번 계산해 둔다.
func NewState(at time.Time, all []store.ResourceRow) *State {
	rows := make([]store.ResourceRow, 0, len(all))
	var security, rbac []store.ResourceRow
	for _, r := range all {
		switch {
		case slices.Contains(store.SecurityKinds, r.Kind):
			security = append(security, r)
		case slices.Contains(store.RBACKinds, r.Kind):
			rbac = append(rbac, r)
		default:
			rows = append(rows, r)
		}
	}
	s := &State{At: at, Rows: rows, byUID: make(map[string]int, len(rows)), owner: map[string]string{},
		children: map[string][]string{}, out: map[string][]Edge{}, in: map[string][]Edge{}}
	s.security, s.rbac = security, rbac
	s.summaries = make([]*Summary, len(rows))
	nodeByName, pvByName := map[string]string{}, map[string]string{}
	named := map[[3]string]string{} // 종류, 네임스페이스, 이름 → uid (이름으로 가리키는 대상)
	for i, r := range rows {
		s.byUID[r.UID] = i
		s.summaries[i] = summarize(r)
		switch r.Kind {
		case "Node":
			nodeByName[r.Name] = r.UID
		case "PersistentVolume":
			pvByName[r.Name] = r.UID
		case "PersistentVolumeClaim", "ConfigMap", "ServiceAccount", "Service", "Gateway", "Deployment", "StatefulSet", "ReplicaSet",
			"StorageClass", "PriorityClass", "IngressClass", "GatewayClass":
			named[[3]string{r.Kind, r.Namespace, r.Name}] = r.UID
		}
	}
	add := func(e Edge) {
		s.Edges = append(s.Edges, e)
		s.out[e.Source] = append(s.out[e.Source], e)
		s.in[e.Target] = append(s.in[e.Target], e)
	}
	for _, r := range rows {
		// owns: 살아 있는 소유자만. controller 소유자를 직속으로 본다 (없으면 첫 번째).
		direct := ""
		for _, o := range r.OwnerRefs {
			if _, ok := s.byUID[o.UID]; !ok {
				continue
			}
			s.Edges = append(s.Edges, Edge{Source: o.UID, Target: r.UID, Type: "owns"})
			s.children[o.UID] = append(s.children[o.UID], r.UID)
			if direct == "" || o.Controller {
				direct = o.UID
			}
		}
		if direct != "" {
			s.owner[r.UID] = direct
		}
		if len(r.StatusJSON) == 0 {
			continue
		}
		switch r.Kind {
		case "Pod":
			var d struct {
				Spec struct {
					NodeName       string `json:"nodeName"`
					ServiceAccount string `json:"serviceAccountName"`
					Uses           struct {
						PVCs       []string `json:"persistentVolumeClaims"`
						ConfigMaps []string `json:"configMaps"`
					} `json:"uses"`
				} `json:"spec"`
			}
			if json.Unmarshal(r.StatusJSON, &d) == nil {
				if n, ok := nodeByName[d.Spec.NodeName]; ok {
					add(Edge{Source: r.UID, Target: n, Type: "runsOn"})
				}
				uses := func(kind string, names []string) {
					for _, name := range names {
						if t, ok := named[[3]string{kind, r.Namespace, name}]; ok {
							add(Edge{Source: r.UID, Target: t, Type: "uses"})
						}
					}
				}
				uses("PersistentVolumeClaim", d.Spec.Uses.PVCs)
				uses("ConfigMap", d.Spec.Uses.ConfigMaps)
				uses("ServiceAccount", []string{d.Spec.ServiceAccount})
			}
		case "PersistentVolumeClaim":
			var d struct {
				Spec struct {
					VolumeName string `json:"volumeName"`
				} `json:"spec"`
			}
			if json.Unmarshal(r.StatusJSON, &d) == nil {
				if pv, ok := pvByName[d.Spec.VolumeName]; ok {
					add(Edge{Source: r.UID, Target: pv, Type: "binds"})
				}
			}
		}
	}
	for _, e := range protectEdges(rows) {
		add(e)
	}
	for _, r := range rows {
		for _, ref := range configRefs(r) {
			var t string
			switch ref[0] {
			case "Node":
				t = nodeByName[ref[1]]
			case "PersistentVolume":
				t = pvByName[ref[1]]
			default:
				t = named[[3]string{ref[0], "", ref[1]}]
			}
			if t != "" {
				add(Edge{Source: r.UID, Target: t, Type: "refers"})
			}
		}
	}
	for _, e := range lensEdges(rows) {
		if !slices.Contains(s.out[e.Source], e) {
			add(e)
		}
	}
	for _, l := range platformLinks(rows) {
		if t, ok := named[l.target]; ok {
			e := Edge{Source: l.uid, Target: t, Type: l.edge}
			if l.incoming {
				e.Source, e.Target = t, l.uid
			}
			if !slices.Contains(s.out[e.Source], e) { // 규칙 여러 개가 같은 Service 를 가리킬 수 있다
				add(e)
			}
		}
	}
	// selects: EndpointSlice 가 가리키는 Pod 를 그 슬라이스의 주인(Service)과 잇는다. 같은 쌍은 한 번만.
	seen := map[[2]string]bool{}
	for _, r := range rows {
		if r.Kind != "EndpointSlice" || len(r.StatusJSON) == 0 {
			continue
		}
		svc, ok := s.owner[r.UID]
		if !ok || rows[s.byUID[svc]].Kind != "Service" {
			continue
		}
		var d struct {
			Targets []string `json:"targets"`
		}
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			continue
		}
		for _, pod := range d.Targets {
			if _, ok := s.byUID[pod]; !ok || seen[[2]string{svc, pod}] {
				continue
			}
			seen[[2]string{svc, pod}] = true
			add(Edge{Source: svc, Target: pod, Type: "selects"})
		}
	}
	s.countEndpoints()
	s.markRollouts()
	return s
}

// markRollouts 는 Deployment 요약에 마지막 배포 시각을 적는다: 거느린 ReplicaSet 가운데 가장 늦게 만들어진 것.
// 파드 틀이 바뀔 때마다 새 ReplicaSet 이 생기므로 "방금 배포한 것" 을 표에서 찾을 수 있다 (되돌리기는 옛 ReplicaSet 을 다시 써서 잡지 못한다).
func (s *State) markRollouts() {
	for i, r := range s.Rows {
		if r.Kind != "Deployment" || s.summaries[i] == nil {
			continue
		}
		var last *time.Time
		for _, c := range s.children[r.UID] {
			j, ok := s.byUID[c]
			if !ok || s.Rows[j].Kind != "ReplicaSet" || s.summaries[j] == nil || s.summaries[j].CreatedAt == nil {
				continue
			}
			if at := s.summaries[j].CreatedAt; last == nil || at.After(*last) {
				last = at
			}
		}
		s.summaries[i].RolledAt = last
	}
}

// countEndpoints 는 선택자가 있는 Service 마다 자기 EndpointSlice 의 엔드포인트를 더하고 (Ready / Desired),
// PVC 마다 쓰는 Pod 수를 센다.
func (s *State) countEndpoints() {
	for i, r := range s.Rows {
		sm := s.summaries[i]
		if r.Kind == "PersistentVolumeClaim" && sm != nil {
			var n int64
			for _, e := range s.in[r.UID] {
				if e.Type == "uses" {
					n++
				}
			}
			sm.Pods = &n
		}
		if r.Kind != "Service" || sm == nil || !sm.selects {
			continue
		}
		var ready, total int64
		for _, c := range s.children[r.UID] {
			j := s.byUID[c]
			if s.Rows[j].Kind != "EndpointSlice" || s.summaries[j] == nil {
				continue
			}
			if v := s.summaries[j].Ready; v != nil {
				ready += *v
			}
			if v := s.summaries[j].Desired; v != nil {
				total += *v
			}
		}
		sm.Ready, sm.Desired = &ready, &total
	}
}

// Get 은 uid 의 행을 돌려준다.
func (s *State) Get(uid string) (store.ResourceRow, bool) {
	i, ok := s.byUID[uid]
	if !ok {
		return store.ResourceRow{}, false
	}
	return s.Rows[i], true
}

func refOf(r store.ResourceRow) ResourceRef {
	return ResourceRef{UID: r.UID, Kind: r.Kind, Namespace: r.Namespace, Name: r.Name}
}

// Resource 는 행을 응답 형태로 바꾼다.
func (s *State) Resource(r store.ResourceRow) Resource {
	out := Resource{ResourceRef: refOf(r), Status: normStatus(r.Status), Reason: r.Reason, ObservedAt: r.ObservedAt.UTC(), FirstSeenAt: r.FirstSeenAt.UTC()}
	if o, ok := s.owner[r.UID]; ok {
		ref := refOf(s.Rows[s.byUID[o]])
		out.Owner = &ref
	}
	if i, ok := s.byUID[r.UID]; ok {
		out.Summary = s.summaries[i]
	} else {
		out.Summary = summarize(r) // 지워진 리소스: 상태에 없다
	}
	// 끝난 Job 의 Pod 는 문제가 아니지만 실행 중인 것도 아니다. 화면이 따로 보이도록 이유를 붙인다.
	if r.Kind == "Pod" && out.Status == StatusHealthy && out.Reason == "" && out.Summary != nil && out.Summary.Phase == "Succeeded" {
		out.Reason = ReasonCompleted
	}
	return out
}

// ReasonCompleted 는 모든 컨테이너가 성공하고 끝난 Pod 의 이유다.
const ReasonCompleted = "Completed"

// Owners 는 직속 소유자부터 최상위까지 돌려준다.
func (s *State) Owners(uid string) []Resource {
	var out []Resource
	seen := map[string]bool{uid: true}
	for {
		o, ok := s.owner[uid]
		if !ok || seen[o] {
			return out
		}
		seen[o] = true
		out = append(out, s.Resource(s.Rows[s.byUID[o]]))
		uid = o
	}
}

// Children 은 uid 가 소유한 리소스를 나쁜 순 → 이름순으로 돌려준다.
func (s *State) Children(uid string, limit int) []Resource {
	out := make([]Resource, 0, len(s.children[uid]))
	for _, c := range s.children[uid] {
		out = append(out, s.Resource(s.Rows[s.byUID[c]]))
	}
	sortResources(out)
	if len(out) > limit {
		out = out[:limit]
	}
	return out
}

// Related 는 소유 외의 관계를 돌려준다.
type Related struct {
	Type      string   `json:"type"`
	Direction string   `json:"direction"`
	Resource  Resource `json:"resource"`
}

// RelatedOf 는 uid 에서 나가고 들어오는 관계를 돌려준다.
func (s *State) RelatedOf(uid string, limit int) []Related {
	out := []Related{}
	for _, e := range s.out[uid] {
		out = append(out, Related{Type: e.Type, Direction: "out", Resource: s.Resource(s.Rows[s.byUID[e.Target]])})
	}
	for _, e := range s.in[uid] {
		out = append(out, Related{Type: e.Type, Direction: "in", Resource: s.Resource(s.Rows[s.byUID[e.Source]])})
	}
	if len(out) > limit {
		out = out[:limit]
	}
	return out
}

func sortResources(rs []Resource) {
	sort.SliceStable(rs, func(i, j int) bool {
		a, b := rs[i], rs[j]
		if ra, rb := severityRank[a.Status], severityRank[b.Status]; ra != rb {
			return ra > rb
		}
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.Namespace != b.Namespace {
			return a.Namespace < b.Namespace
		}
		return a.Name < b.Name
	})
}

// Filter 는 리소스 목록의 조건이다. nil 맵은 조건 없음.
type Filter struct {
	Namespace *string
	Kinds     map[string]bool
	Statuses  map[string]bool
	Query     string
	Match     Match // 라벨, 어노테이션, 이미지, 노드
}

func (f Filter) match(r store.ResourceRow) bool {
	if f.Namespace != nil && r.Namespace != *f.Namespace {
		return false
	}
	if f.Kinds != nil && !f.Kinds[r.Kind] {
		return false
	}
	if f.Statuses != nil && !f.Statuses[normStatus(r.Status)] {
		return false
	}
	if f.Query != "" && !strings.Contains(strings.ToLower(r.Name), strings.ToLower(f.Query)) {
		return false
	}
	return f.Match.match(r)
}

// List 는 조건에 맞는 리소스를 나쁜 순으로 돌려준다.
func (s *State) List(f Filter) []Resource {
	out := []Resource{}
	for _, r := range s.Rows {
		if f.match(r) {
			out = append(out, s.Resource(r))
		}
	}
	sortResources(out)
	return out
}

// NamespaceSummary 는 네임스페이스 하나의 집계다.
type NamespaceSummary struct {
	Namespace string         `json:"namespace"`
	Total     int            `json:"total"`
	ByStatus  map[string]int `json:"byStatus"`
	Worst     string         `json:"worst"`
	Warnings  int            `json:"warnings"`
}

// Namespaces 는 네임스페이스별 집계를 나쁜 순 → 이름순으로 돌려준다.
func (s *State) Namespaces(warnings map[string]int) []NamespaceSummary {
	by := map[string]*NamespaceSummary{}
	for _, r := range s.Rows {
		n := by[r.Namespace]
		if n == nil {
			n = &NamespaceSummary{Namespace: r.Namespace, ByStatus: map[string]int{}, Worst: StatusUnknown}
			for _, st := range AllStatuses {
				n.ByStatus[st] = 0
			}
			by[r.Namespace] = n
		}
		st := normStatus(r.Status)
		n.Total++
		n.ByStatus[st]++
		if severityRank[st] > severityRank[n.Worst] {
			n.Worst = st
		}
	}
	out := make([]NamespaceSummary, 0, len(by))
	for ns, n := range by {
		n.Warnings = warnings[ns]
		out = append(out, *n)
	}
	sort.Slice(out, func(i, j int) bool {
		if a, b := severityRank[out[i].Worst], severityRank[out[j].Worst]; a != b {
			return a > b
		}
		return out[i].Namespace < out[j].Namespace
	})
	return out
}

// GraphNode 는 그래프의 노드다.
type GraphNode struct {
	ResourceRef
	Status string      `json:"status"`
	Reason string      `json:"reason"`
	Quota  *GraphQuota `json:"quota,omitempty"` // ResourceQuota 만: 네임스페이스 상자에 보인다
}

// GraphQuota 는 할당량에서 가장 많이 찬 항목과 그 사용률(%)이다.
type GraphQuota struct {
	Item    string `json:"item"`
	Percent int    `json:"percent"`
}

func graphQuota(r Resource) *GraphQuota {
	if r.Kind != "ResourceQuota" || r.Summary == nil || r.Summary.Extra["tightest"] == "" {
		return nil
	}
	p, err := strconv.Atoi(r.Summary.Extra["percent"])
	if err != nil {
		return nil
	}
	return &GraphQuota{Item: r.Summary.Extra["tightest"], Percent: p}
}

// Graph 는 그래프 응답이다.
type Graph struct {
	At        time.Time   `json:"at"`
	Nodes     []GraphNode `json:"nodes"`
	Edges     []Edge      `json:"edges"`
	Truncated bool        `json:"truncated"`
}

// MaxGraphNodes 는 그래프 한 번에 돌려주는 노드 상한이다.
const MaxGraphNodes = 2000

// Graph 는 조건에 맞는 노드와 그 사이의 관계를 돌려준다.
//   - 네임스페이스를 주면 그 네임스페이스의 리소스와, 그것이 가리키는 클러스터 범위 리소스(Node, PV)가 함께 온다.
//   - 상태를 주면 그 상태인 노드와 그 소유 사슬(조상)만 온다.
func (s *State) Graph(f Filter) Graph {
	keep := map[string]bool{}
	base := Filter{Namespace: f.Namespace, Kinds: f.Kinds, Query: f.Query, Match: f.Match}
	for _, r := range s.Rows {
		if !base.match(r) {
			continue
		}
		if f.Statuses != nil && !f.Statuses[normStatus(r.Status)] {
			continue
		}
		keep[r.UID] = true
		if f.Statuses != nil {
			for uid, seen := r.UID, map[string]bool{}; ; {
				o, ok := s.owner[uid]
				if !ok || seen[o] {
					break
				}
				seen[o], keep[o], uid = true, true, o
			}
		}
	}
	if f.Namespace != nil {
		for _, e := range s.Edges {
			if e.Type != "owns" && e.Type != "refers" && keep[e.Source] && s.Rows[s.byUID[e.Target]].Namespace == "" {
				keep[e.Target] = true
			}
		}
		// 들어오는 경로는 네임스페이스를 넘는다 (Gateway 와 HTTPRoute 는 보통 따로 있다). 바로 이어진 상대까지만 함께 준다.
		if f.Statuses == nil && f.Kinds == nil && f.Query == "" && f.Match.empty() {
			var across []string
			for _, e := range s.Edges {
				if e.Type == "routes" && keep[e.Source] != keep[e.Target] {
					across = append(across, e.Source, e.Target)
				}
			}
			for _, uid := range across {
				keep[uid] = true
			}
		}
	}
	g := Graph{At: s.At.UTC(), Nodes: []GraphNode{}, Edges: []Edge{}}
	rs := make([]Resource, 0, len(keep))
	for uid := range keep {
		rs = append(rs, s.Resource(s.Rows[s.byUID[uid]]))
	}
	sortResources(rs)
	if len(rs) > MaxGraphNodes {
		for _, r := range rs[MaxGraphNodes:] {
			delete(keep, r.UID)
		}
		rs, g.Truncated = rs[:MaxGraphNodes], true
	}
	for _, r := range rs {
		g.Nodes = append(g.Nodes, GraphNode{ResourceRef: r.ResourceRef, Status: r.Status, Reason: r.Reason, Quota: graphQuota(r)})
	}
	for _, e := range s.Edges {
		if e.Type != "refers" && keep[e.Source] && keep[e.Target] { // 공용 설정으로 선이 몰린다. 상세에서만 보여 준다
			g.Edges = append(g.Edges, e)
		}
	}
	return g
}
