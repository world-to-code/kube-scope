package api

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/selection"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 배정 설명: 고른 시각의 상태로 노드마다 조건을 다시 계산한다. 스케줄러의 실제 판단 기록이 아니다.
// 확실할 때만 excluded 다. 모르는 값이 있으면 unknown 이고, passed 도 "확인한 조건을 통과했다" 는 뜻일 뿐이다.
const (
	schedExcluded = "excluded"
	schedUnknown  = "unknown"
	schedPassed   = "passed"

	// 에이전트가 싣는 상한. 이만큼이면 잘렸을 수 있다.
	maxPodTolerations = 24
	maxNodeTaints     = 24
)

type schedCheck struct {
	Code   string `json:"code"` // cordon | taint | nodeSelector | nodeAffinity | resources | data
	Result string `json:"result"`
	Detail string `json:"detail"`
}

type schedNode struct {
	Node    ResourceRef  `json:"node"`
	Current bool         `json:"current"` // Pod 가 지금 이 노드에 있다
	Result  string       `json:"result"`
	Checks  []schedCheck `json:"checks"` // 제외하거나 알 수 없는 이유
}

type schedResponse struct {
	At         time.Time   `json:"at"`
	Nodes      []schedNode `json:"nodes"`
	Partial    bool        `json:"partial"`    // 볼 수 없는 노드가 있을 수 있다
	NotChecked []string    `json:"notChecked"` // 이 Pod 에 있지만 계산하지 않은 조건
}

type schedSpec struct {
	Meta struct {
		Labels map[string]string `json:"labels"`
	} `json:"meta"`
	Spec struct {
		NodeName        string              `json:"nodeName"`
		SchedulerName   string              `json:"schedulerName"`
		NodeSelector    map[string]string   `json:"nodeSelector"`
		Tolerations     []corev1.Toleration `json:"tolerations"`
		Affinity        *corev1.Affinity    `json:"affinity"`
		AffinityOmitted bool                `json:"affinityOmitted"`
		Uses            struct {
			PVCs []string `json:"persistentVolumeClaims"`
		} `json:"uses"`
		Scheduling struct {
			Requests       *map[corev1.ResourceName]resource.Quantity `json:"requests"`
			HostPorts      bool                                       `json:"hostPorts"`
			TopologySpread bool                                       `json:"topologySpread"`
			ResourceClaims bool                                       `json:"resourceClaims"`
			Gates          bool                                       `json:"schedulingGates"`
		} `json:"scheduling"`
		// Node
		Taints        []corev1.Taint `json:"taints"`
		Unschedulable bool           `json:"unschedulable"`
	} `json:"spec"`
	Status struct {
		Phase       string                                    `json:"phase"`
		Allocatable map[corev1.ResourceName]resource.Quantity `json:"allocatable"`
	} `json:"status"`
}

func readSched(r store.ResourceRow) (schedSpec, bool) {
	var v schedSpec
	ok := !r.Truncated && len(r.StatusJSON) > 0 && json.Unmarshal(r.StatusJSON, &v) == nil
	return v, ok
}

func (s *Server) scheduling(r *http.Request) (any, error) {
	at, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	row, ok := st.Get(r.PathValue("uid"))
	if !ok {
		return nil, store.ErrNotFound
	}
	if row.Kind != "Pod" {
		return nil, badRequest("Pod 만 배정을 설명할 수 있다")
	}
	scope, action := store.ScopeFrom(r.Context()), store.StateAction(at)
	out := explainScheduling(st, row, scope.SeesAll(action, "Pod"))
	out.Partial = !scope.SeesAll(action, "Node")
	return out, nil
}

// nodeLoad 는 노드에 이미 배정된 Pod 의 합이다. 볼 수 있는 Pod 만 더하므로 실제보다 작을 수 있다.
type nodeLoad struct {
	used    map[corev1.ResourceName]resource.Quantity
	pods    int64
	unknown bool // 요청량을 모르는 Pod 가 있다
}

func explainScheduling(st *State, row store.ResourceRow, allPods bool) schedResponse {
	out := schedResponse{At: st.At.UTC(), Nodes: []schedNode{}, NotChecked: []string{}}
	pod, readable := readSched(row)
	if readable {
		out.NotChecked = notChecked(pod)
	}
	load, unplaced := nodeLoads(st, row.UID) // 자기 자신은 빼고 계산한다
	for _, r := range st.Rows {
		if r.Kind != "Node" {
			continue
		}
		n := schedNode{Node: refOf(r), Current: readable && pod.Spec.NodeName == r.Name, Checks: []schedCheck{}}
		node, ok := readSched(r)
		if !ok || !readable {
			n.Checks = append(n.Checks, schedCheck{"data", schedUnknown, "수집한 내용이 없거나 잘려서 확인할 수 없습니다"})
		} else {
			n.Checks = append(n.Checks, checkTaints(pod, node)...)
			n.Checks = append(n.Checks, checkLabels(pod, node, r.Name)...)
			l := load[r.Name]
			if l == nil {
				l = &nodeLoad{}
			}
			n.Checks = append(n.Checks, checkResources(pod, node, l, allPods && !unplaced && !l.unknown)...)
		}
		n.Result = schedPassed
		for _, c := range n.Checks {
			if c.Result == schedExcluded {
				n.Result = schedExcluded
				break
			}
			n.Result = schedUnknown
		}
		out.Nodes = append(out.Nodes, n)
	}
	slices.SortFunc(out.Nodes, func(a, b schedNode) int { return strings.Compare(a.Node.Name, b.Node.Name) })
	return out
}

// nodeLoads 는 노드마다 배정된 Pod 의 요청 합이다 (skip 인 Pod 는 뺀다). 끝난 Pod 는 세지 않는다.
// unplaced 는 내용을 읽지 못해 어느 노드에 있는지 모르는 Pod 가 있다는 뜻이다.
func nodeLoads(st *State, skip string) (load map[string]*nodeLoad, unplaced bool) {
	load = map[string]*nodeLoad{}
	for _, r := range st.Rows {
		if r.Kind != "Pod" || r.UID == skip {
			continue
		}
		p, ok := readSched(r)
		if !ok {
			unplaced = true
			continue
		}
		if p.Spec.NodeName == "" || p.Status.Phase == "Succeeded" || p.Status.Phase == "Failed" {
			continue
		}
		l := load[p.Spec.NodeName]
		if l == nil {
			l = &nodeLoad{used: map[corev1.ResourceName]resource.Quantity{}}
			load[p.Spec.NodeName] = l
		}
		l.pods++
		if p.Spec.Scheduling.Requests == nil {
			l.unknown = true
			continue
		}
		for name, q := range *p.Spec.Scheduling.Requests {
			sum := l.used[name]
			sum.Add(q)
			l.used[name] = sum
		}
	}
	return load, unplaced
}

func notChecked(p schedSpec) []string {
	out := []string{}
	add := func(on bool, text string) {
		if on {
			out = append(out, text)
		}
	}
	aff := p.Spec.Affinity
	add(p.Spec.Scheduling.Gates, "스케줄링 게이트 (모두 풀릴 때까지 배정하지 않음)")
	add(aff != nil && aff.PodAffinity != nil && len(aff.PodAffinity.RequiredDuringSchedulingIgnoredDuringExecution) > 0, "다른 Pod 와 함께 두는 조건 (podAffinity)")
	add(aff != nil && aff.PodAntiAffinity != nil && len(aff.PodAntiAffinity.RequiredDuringSchedulingIgnoredDuringExecution) > 0, "다른 Pod 와 떨어뜨리는 조건 (podAntiAffinity)")
	add(p.Spec.Scheduling.TopologySpread, "고르게 나누는 조건 (topologySpread)")
	add(len(p.Spec.Uses.PVCs) > 0, "볼륨을 쓸 수 있는 노드인지 (PVC)")
	add(p.Spec.Scheduling.HostPorts, "노드 포트가 비어 있는지 (hostPort)")
	add(p.Spec.Scheduling.ResourceClaims, "장치 할당 (resourceClaims)")
	add(p.Spec.SchedulerName != "" && p.Spec.SchedulerName != corev1.DefaultSchedulerName, "다른 스케줄러의 규칙 ("+p.Spec.SchedulerName+")")
	return out
}

func checkTaints(pod, node schedSpec) []schedCheck {
	var out []schedCheck
	taints := node.Spec.Taints
	cordon := corev1.Taint{Key: corev1.TaintNodeUnschedulable, Effect: corev1.TaintEffectNoSchedule}
	if node.Spec.Unschedulable {
		taints = append(slices.DeleteFunc(slices.Clone(taints), func(t corev1.Taint) bool { return t.MatchTaint(&cordon) }), cordon)
	}
	for _, t := range taints {
		if t.Effect != corev1.TaintEffectNoSchedule && t.Effect != corev1.TaintEffectNoExecute {
			continue // PreferNoSchedule 은 점수에만 쓰인다
		}
		tolerated, odd := false, false
		for _, v := range pod.Spec.Tolerations {
			if v.Operator != "" && v.Operator != corev1.TolerationOpEqual && v.Operator != corev1.TolerationOpExists {
				odd = odd || v.Key == t.Key
				continue
			}
			tolerated = tolerated || v.ToleratesTaint(&t)
		}
		if tolerated {
			continue
		}
		c := schedCheck{"taint", schedExcluded, "허용하지 않은 테인트 " + t.ToString()}
		if node.Spec.Unschedulable && t.MatchTaint(&cordon) {
			c = schedCheck{"cordon", schedExcluded, "새 Pod 를 받지 않게 막아 둔 노드입니다 (cordon)"}
		}
		if odd || len(pod.Spec.Tolerations) >= maxPodTolerations {
			c.Result, c.Detail = schedUnknown, c.Detail+" (허용 설정을 모두 해석하지 못했습니다)"
		}
		out = append(out, c)
	}
	if len(node.Spec.Taints) >= maxNodeTaints {
		out = append(out, schedCheck{"taint", schedUnknown, "테인트가 많아 일부를 확인하지 못했습니다"})
	}
	return out
}

func checkLabels(pod, node schedSpec, name string) []schedCheck {
	var out []schedCheck
	for _, k := range slices.Sorted(maps.Keys(pod.Spec.NodeSelector)) {
		want := pod.Spec.NodeSelector[k]
		res := matchLabel(node.Meta.Labels, corev1.NodeSelectorRequirement{Key: k, Operator: corev1.NodeSelectorOpIn, Values: []string{want}})
		if res != schedPassed {
			out = append(out, schedCheck{"nodeSelector", res, "필요한 라벨 " + k + "=" + want})
		}
	}
	if pod.Spec.AffinityOmitted {
		return append(out, schedCheck{"nodeAffinity", schedUnknown, "affinity 가 너무 커서 수집하지 않았습니다"})
	}
	aff := pod.Spec.Affinity
	if aff == nil || aff.NodeAffinity == nil || aff.NodeAffinity.RequiredDuringSchedulingIgnoredDuringExecution == nil {
		return out
	}
	// 묶음(term) 하나만 맞으면 되고, 묶음 안의 조건은 모두 맞아야 한다. 빈 묶음은 어느 노드와도 맞지 않는다.
	result := schedExcluded
	var texts []string
	for _, term := range aff.NodeAffinity.RequiredDuringSchedulingIgnoredDuringExecution.NodeSelectorTerms {
		if len(term.MatchExpressions)+len(term.MatchFields) == 0 {
			continue
		}
		one := schedPassed
		var parts []string
		check := func(q corev1.NodeSelectorRequirement, res string) {
			parts = append(parts, strings.TrimSpace(fmt.Sprintf("%s %s %s", q.Key, q.Operator, strings.Join(q.Values, ","))))
			if res == schedExcluded || res == schedUnknown && one == schedPassed {
				one = res
			}
		}
		for _, q := range term.MatchExpressions {
			check(q, matchLabel(node.Meta.Labels, q))
		}
		for _, q := range term.MatchFields {
			res := schedUnknown
			if q.Key == "metadata.name" {
				res = matchValues(map[string]string{q.Key: name}, q)
			}
			check(q, res)
		}
		texts = append(texts, strings.Join(parts, ", "))
		if one == schedPassed || one == schedUnknown && result == schedExcluded {
			result = one
		}
	}
	if result != schedPassed {
		out = append(out, schedCheck{"nodeAffinity", result, "필요한 노드 조건: " + strings.Join(texts, " 또는 ")})
	}
	return out
}

// matchLabel 은 라벨이 잘렸을 수 있으면 없는 라벨을 "모름" 으로 본다.
func matchLabel(have map[string]string, q corev1.NodeSelectorRequirement) string {
	if _, ok := have[q.Key]; !ok && len(have) >= maxLabels {
		return schedUnknown
	}
	return matchValues(have, q)
}

func matchValues(have map[string]string, q corev1.NodeSelectorRequirement) string {
	op, ok := map[corev1.NodeSelectorOperator]selection.Operator{
		corev1.NodeSelectorOpIn: selection.In, corev1.NodeSelectorOpNotIn: selection.NotIn,
		corev1.NodeSelectorOpExists: selection.Exists, corev1.NodeSelectorOpDoesNotExist: selection.DoesNotExist,
		corev1.NodeSelectorOpGt: selection.GreaterThan, corev1.NodeSelectorOpLt: selection.LessThan,
	}[q.Operator]
	if !ok {
		return schedUnknown
	}
	req, err := labels.NewRequirement(q.Key, op, q.Values)
	if err != nil {
		return schedUnknown
	}
	if req.Matches(labels.Set(have)) {
		return schedPassed
	}
	return schedExcluded
}

// checkResources: 더한 양은 실제보다 작을 수 있으므로 "부족" 은 확실하다. complete 가 아니면 "충분" 은 확실하지 않다.
func checkResources(pod, node schedSpec, l *nodeLoad, complete bool) []schedCheck {
	var out []schedCheck
	if len(node.Status.Allocatable) == 0 {
		return []schedCheck{{"resources", schedUnknown, "노드의 할당 가능량을 모릅니다"}}
	}
	if limit, ok := node.Status.Allocatable[corev1.ResourcePods]; ok && l.pods+1 > limit.Value() {
		out = append(out, schedCheck{"resources", schedExcluded, fmt.Sprintf("Pod 수가 가득 찼습니다 (최대 %d개)", limit.Value())})
	}
	if pod.Spec.Scheduling.Requests == nil {
		return append(out, schedCheck{"resources", schedUnknown, "이 시점에는 Pod 의 전체 요청량이 수집되지 않았습니다"})
	}
	req := *pod.Spec.Scheduling.Requests
	for _, name := range slices.Sorted(maps.Keys(req)) {
		want := req[name]
		if want.IsZero() {
			continue
		}
		total := node.Status.Allocatable[name] // 없으면 0: 이 노드에는 그 자원이 없다
		free := total.DeepCopy()
		free.Sub(l.used[name])
		if want.Cmp(free) > 0 {
			if free.Sign() < 0 {
				free = resource.Quantity{Format: total.Format}
			}
			out = append(out, schedCheck{"resources", schedExcluded, fmt.Sprintf("%s 부족: 요청 %s, 남은 양은 많아야 %s", name, want.String(), free.String())})
		}
	}
	if len(out) == 0 && !complete {
		out = append(out, schedCheck{"resources", schedUnknown, "요청량을 모르거나 볼 수 없는 Pod 가 있어 자리가 충분한지 알 수 없습니다"})
	}
	return out
}
