package api

import (
	"cmp"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/api/resource"

	"github.com/world-to-code/kube-scope/internal/backend/prom"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 장애 하나의 근거: 재시작과 종료 코드, 컨테이너 한도와 그때의 사용량, 장애 앞의 변경(누가 어떤 도구로 무엇을),
// 볼륨·스케줄링·노드·보안의 경고. 규칙으로 판정할 수 있는 것은 판정(findings)하고, 원자료도 함께 준다.

const (
	evidenceLookback = 2 * time.Hour    // 이만큼 앞의 변경까지 본다
	evidenceRecent   = 30 * time.Minute // 이 안의 변경은 원인일 수 있다
	evidenceAfter    = 5 * time.Minute
	evidenceMaxSpan  = 24 * time.Hour
	usageBefore      = 30 * time.Minute
)

// Finding 의 수준: cause = 그 자체가 원인으로 기록됨, likely = 원인일 가능성이 큼, context = 참고.
type finding struct {
	Code      string         `json:"code"`
	Level     string         `json:"level"`
	At        *time.Time     `json:"at,omitempty"`
	Resource  *ResourceRef   `json:"resource,omitempty"`
	Container string         `json:"container,omitempty"`
	Data      map[string]any `json:"data"`
}

type restartItem struct {
	At        time.Time   `json:"at"`
	Pod       ResourceRef `json:"pod"`
	Container string      `json:"container"`
	Reason    string      `json:"reason"`
	ExitCode  *int64      `json:"exitCode"`
	Count     int64       `json:"count"`
}

// exitItem 은 다시 시작하지 않고 끝난 컨테이너의 비정상 종료다 (Job·Workflow 처럼 restartPolicy 가 Never 인 Pod).
type exitItem struct {
	At        time.Time   `json:"at"`
	Pod       ResourceRef `json:"pod"`
	Container string      `json:"container"`
	Reason    string      `json:"reason"`
	ExitCode  int64       `json:"exitCode"`
}

type containerLimits struct {
	Pod       *ResourceRef      `json:"pod,omitempty"` // 없으면 워크로드의 템플릿
	Name      string            `json:"name"`
	Image     string            `json:"image"`
	Requests  map[string]string `json:"requests,omitempty"`
	Limits    map[string]string `json:"limits,omitempty"`
	MemoryMax int64             `json:"memoryLimitBytes,omitempty"`
	CPUMax    int64             `json:"cpuLimitMicro,omitempty"`
}

type specDiff struct {
	At        time.Time   `json:"at"`
	Resource  ResourceRef `json:"resource"`
	What      string      `json:"what"` // image | requests.memory | limits.cpu | replicas ...
	Container string      `json:"container,omitempty"`
	From      string      `json:"from"`
	To        string      `json:"to"`
}

type editItem struct {
	edit
	Tool string `json:"tool"` // kubectl | argocd | helm | kubescope | controller | other
}

type rolloutAt struct {
	At         time.Time   `json:"at"`
	ReplicaSet ResourceRef `json:"replicaSet"`
}

type evidence struct {
	From       time.Time           `json:"from"`
	To         time.Time           `json:"to"`
	Findings   []finding           `json:"findings"`
	Restarts   []restartItem       `json:"restarts"`
	Exits      []exitItem          `json:"exits"`
	Containers []containerLimits   `json:"containers"`
	Diffs      []specDiff          `json:"diffs"`
	Edits      []editItem          `json:"edits"`
	Rollouts   []rolloutAt         `json:"rollouts"`
	Deploys    []deploy            `json:"deploys"`
	Configs    []configChangeItem  `json:"configs"`
	Actors     []store.ChangeActor `json:"actors"`   // KubeScope 에서 이 리소스들을 바꾼 사람
	K8sAudit   []store.K8sAudit    `json:"k8sAudit"` // API 서버 감사 로그의 사람의 변경 (감사 웹훅을 연결했을 때)
	Usage      *usageResponse      `json:"usage"`
	Throttle   []throttleItem      `json:"throttle"` // Prometheus 가 있을 때: 장애 앞뒤로 CPU 한도에 막힌 비율
	Warnings   []incidentWarning   `json:"warnings"`
	Nodes      []incidentMember    `json:"nodes"`
	Truncated  bool                `json:"truncated"`
	Stretches  []incidentMember    `json:"members"`
}

type throttleItem struct {
	Pod   ResourceRef `json:"pod"`
	Ratio float64     `json:"ratio"` // 0~1, 막힌 주기 / 전체 주기 의 가장 큰 값
}

// throttleWorth 는 스로틀링을 원인 후보로 볼 비율이다 (CPU 주기의 4분의 1 이상이 막힘).
const throttleWorth = 0.25

type configChangeItem struct {
	At        time.Time   `json:"at"`
	ConfigMap ResourceRef `json:"configMap"`
	Keys      []string    `json:"keys"`
	More      bool        `json:"more"`
	Hidden    bool        `json:"hidden"`
}

// 저장된 Pod·워크로드의 모습 가운데 근거에 쓰는 것.
type containerSpec struct {
	Name      string `json:"name"`
	Image     string `json:"image"`
	Resources struct {
		Requests map[string]string `json:"requests"`
		Limits   map[string]string `json:"limits"`
	} `json:"resources"`
}

type terminated struct {
	Reason   string `json:"reason"`
	ExitCode *int64 `json:"exitCode"`
}

type objectJSON struct {
	Spec struct {
		Replicas   *int64          `json:"replicas"`
		NodeName   string          `json:"nodeName"`
		Containers []containerSpec `json:"containers"`
		Template   struct {
			Containers []containerSpec `json:"containers"`
		} `json:"template"`
	} `json:"spec"`
	Status struct {
		ContainerStatuses []struct {
			Name         string `json:"name"`
			RestartCount int64  `json:"restartCount"`
			State        struct {
				Waiting struct {
					Reason string `json:"reason"`
				} `json:"waiting"`
				Terminated terminated `json:"terminated"`
			} `json:"state"`
			LastState struct {
				Terminated terminated `json:"terminated"`
			} `json:"lastState"`
		} `json:"containerStatuses"`
	} `json:"status"`
	Managers []edit `json:"managers"`
}

func parseObject(raw json.RawMessage) objectJSON {
	var o objectJSON
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &o) // 모르는 모양이면 빈 값
	}
	return o
}

func quantity(v string, milli bool) int64 {
	q, err := resource.ParseQuantity(v)
	if err != nil {
		return 0
	}
	if milli {
		return q.MilliValue() * 1000 // 100만분의 1 코어
	}
	return q.Value()
}

func limitsOf(c containerSpec, pod *ResourceRef) containerLimits {
	l := containerLimits{Pod: pod, Name: c.Name, Image: c.Image, Requests: c.Resources.Requests, Limits: c.Resources.Limits}
	if v := c.Resources.Limits["memory"]; v != "" {
		l.MemoryMax = quantity(v, false)
	}
	if v := c.Resources.Limits["cpu"]; v != "" {
		l.CPUMax = quantity(v, true)
	}
	return l
}

// toolOf 는 managedFields 의 manager 이름으로 바꾼 도구를 가른다.
func toolOf(manager string) string {
	m := strings.ToLower(manager)
	switch {
	case strings.HasPrefix(m, "kubectl"):
		return "kubectl"
	case strings.HasPrefix(m, "argocd"):
		return "argocd"
	case strings.HasPrefix(m, "helm"):
		return "helm"
	case m == "kubescope":
		return "kubescope"
	case strings.HasPrefix(m, "kube-controller-manager"), strings.HasSuffix(m, "-controller"), strings.HasSuffix(m, "-operator"):
		return "controller"
	}
	return "other"
}

// templateDiffs 는 워크로드 관측 둘 사이에 바뀐 이미지·요청·제한·복제본 수다.
func templateDiffs(at time.Time, ref ResourceRef, a, b objectJSON) []specDiff {
	var out []specDiff
	add := func(what, container, from, to string) {
		if from != to {
			out = append(out, specDiff{At: at, Resource: ref, What: what, Container: container, From: from, To: to})
		}
	}
	if a.Spec.Replicas != nil && b.Spec.Replicas != nil && *a.Spec.Replicas != *b.Spec.Replicas {
		add("replicas", "", itoa(*a.Spec.Replicas), itoa(*b.Spec.Replicas))
	}
	before := map[string]containerSpec{}
	for _, c := range a.Spec.Template.Containers {
		before[c.Name] = c
	}
	if len(before) == 0 {
		return out // 앞의 관측에 템플릿이 없으면(예전 수집기) 비교하지 않는다
	}
	for _, c := range b.Spec.Template.Containers {
		p, ok := before[c.Name]
		if !ok {
			add("container", c.Name, "", c.Image)
			continue
		}
		add("image", c.Name, p.Image, c.Image)
		for _, k := range []string{"cpu", "memory"} {
			add("requests."+k, c.Name, p.Resources.Requests[k], c.Resources.Requests[k])
			add("limits."+k, c.Name, p.Resources.Limits[k], c.Resources.Limits[k])
		}
	}
	return out
}

func itoa(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}

var insufficient = regexp.MustCompile(`Insufficient ([a-zA-Z0-9./-]+)`)

// 할당량을 넘어 Pod 를 만들지 못한 FailedCreate 의 메시지:
// pods "web-1" is forbidden: exceeded quota: compute, requested: requests.memory=512Mi, used: requests.memory=1Gi, limited: requests.memory=1Gi
var (
	exceededQuota = regexp.MustCompile(`exceeded quota: ([a-z0-9.-]+)(?:, requested: (.*?), used: (.*?), limited: (.*))?$`)
	// LimitRange 의 최소·최대·비율에 걸림: "maximum memory usage per Container is 1Gi, but limit is 2Gi"
	limitRangeHit = regexp.MustCompile(`(?:maximum|minimum) [a-z.-]+ usage per (?:Container|Pod)|limit to request ratio per (?:Container|Pod)`)
)

// quotaFinding 은 FailedCreate 경고에서 할당량이나 LimitRange 때문에 만들지 못한 것을 근거로 바꾼다. 아니면 빈 코드다.
func quotaFinding(message string, d map[string]any) string {
	if m := exceededQuota.FindStringSubmatch(message); m != nil {
		d["quota"] = m[1]
		if m[2] != "" {
			d["requested"], d["used"], d["limited"] = m[2], m[3], m[4]
		}
		return "quota"
	}
	if limitRangeHit.MatchString(message) {
		return "limitrange"
	}
	return ""
}

// incidentEvidence 는 ?root&start&end(진행 중이면 비움) 의 근거를 준다.
func (s *Server) incidentEvidence(r *http.Request) (any, error) {
	ctx := r.Context()
	now := s.now().UTC()
	root := r.URL.Query().Get("root")
	if root == "" {
		return nil, badRequest("root 가 필요하다")
	}
	start, err := parseTime(r, "start")
	if err != nil {
		return nil, err
	}
	if start.IsZero() {
		return nil, badRequest("start 가 필요하다")
	}
	end, err := parseTime(r, "end")
	if err != nil {
		return nil, err
	}
	open := end.IsZero()
	to := now
	if !open {
		if to = end.Add(evidenceAfter); to.After(now) {
			to = now
		}
	}
	if to.Before(start) {
		return nil, badRequest("end 는 start 보다 앞설 수 없다")
	}
	if to.Sub(start) > evidenceMaxSpan { // 길게 이어진 장애는 시작 쪽을 본다 (원인은 시작에 있다)
		to = start.Add(evidenceMaxSpan)
	}
	from := start.Add(-evidenceLookback)
	rootRow, err := s.store.ResourceAt(ctx, s.cl(ctx), root, to)
	if errors.Is(err, store.ErrNotFound) {
		// 장애 뒤에야 처음 본 위쪽 리소스 (그 종류를 나중에 모으기 시작한 경우 등): 지금 기록으로 이름을 잡는다.
		rootRow, err = s.store.ResourceAt(ctx, s.cl(ctx), root, now)
	}
	if err != nil {
		return nil, err
	}
	rows, truncated, err := s.store.Subtree(ctx, s.cl(ctx), root, from, to)
	if err != nil {
		return nil, err
	}
	ev := evidence{From: from, To: to, Truncated: truncated, Findings: []finding{}, Restarts: []restartItem{}, Exits: []exitItem{}, Containers: []containerLimits{},
		Diffs: []specDiff{}, Edits: []editItem{}, Rollouts: []rolloutAt{}, Deploys: []deploy{}, Configs: []configChangeItem{}, Actors: []store.ChangeActor{}, K8sAudit: []store.K8sAudit{}, Throttle: []throttleItem{}, Warnings: []incidentWarning{}, Nodes: []incidentMember{}}
	rootRef := refOf(rootRow)

	// 리소스마다 관측을 나눈다 (이미 uid, 시각 순이다).
	type series struct {
		ref  ResourceRef
		rows []store.ResourceRow
	}
	var all []*series
	for _, row := range rows {
		if n := len(all); n == 0 || all[n-1].ref.UID != row.UID {
			all = append(all, &series{ref: refOf(row)})
		}
		all[len(all)-1].rows = append(all[len(all)-1].rows, row)
	}
	var rootRows []store.ResourceRow
	podLimits := map[string]map[string]containerLimits{} // pod uid → 컨테이너 이름 → 한도
	podNode := map[string]string{}
	var podUIDs, uids []string
	for _, sr := range all {
		uids = append(uids, sr.ref.UID)
		switch {
		case sr.ref.UID == root:
			rootRows = sr.rows
		case sr.ref.Kind == "ReplicaSet":
			if first := sr.rows[0]; first.FirstSeenAt.After(from) && !first.FirstSeenAt.After(to) {
				ev.Rollouts = append(ev.Rollouts, rolloutAt{At: first.FirstSeenAt.UTC(), ReplicaSet: sr.ref})
			}
		case sr.ref.Kind == "Pod":
			podUIDs = append(podUIDs, sr.ref.UID)
			ref := sr.ref
			prev := map[string]int64{}
			exited := map[string]bool{}
			for _, row := range sr.rows {
				o := parseObject(row.StatusJSON)
				if o.Spec.NodeName != "" {
					podNode[ref.UID] = o.Spec.NodeName
				}
				if len(o.Spec.Containers) > 0 && (podLimits[ref.UID] == nil || !row.ObservedAt.After(start)) {
					m := map[string]containerLimits{}
					for _, c := range o.Spec.Containers {
						m[c.Name] = limitsOf(c, &ref)
					}
					podLimits[ref.UID] = m
				}
				for _, cs := range o.Status.ContainerStatuses {
					if p, ok := prev[cs.Name]; ok && cs.RestartCount > p && !row.ObservedAt.Before(start.Add(-time.Minute)) {
						t := cs.LastState.Terminated
						ev.Restarts = append(ev.Restarts, restartItem{At: row.ObservedAt, Pod: ref, Container: cs.Name, Reason: t.Reason, ExitCode: t.ExitCode, Count: cs.RestartCount - p})
					}
					// 다시 시작하지 않고 0 이 아닌 코드로 끝남: 처음 본 때 한 번.
					if t := cs.State.Terminated; t.ExitCode != nil && *t.ExitCode != 0 && !exited[cs.Name] &&
						!row.ObservedAt.Before(start.Add(-time.Minute)) && !row.ObservedAt.After(to) {
						exited[cs.Name] = true
						ev.Exits = append(ev.Exits, exitItem{At: row.ObservedAt, Pod: ref, Container: cs.Name, Reason: t.Reason, ExitCode: *t.ExitCode})
					}
					if !row.Deleted {
						prev[cs.Name] = cs.RestartCount
					}
				}
			}
		}
	}
	if len(rootRows) == 0 {
		rootRows = []store.ResourceRow{rootRow}
	}
	// 워크로드 템플릿의 한도 (장애 시작 때의 것)와, 장애 앞의 템플릿 변경.
	var tmpl objectJSON
	for i, row := range rootRows {
		o := parseObject(row.StatusJSON)
		if !row.ObservedAt.After(start) || i == 0 {
			tmpl = o
		}
		if i > 0 {
			ev.Diffs = append(ev.Diffs, templateDiffs(row.ObservedAt, rootRef, parseObject(rootRows[i-1].StatusJSON), o)...)
		}
	}
	for _, c := range tmpl.Spec.Template.Containers {
		ev.Containers = append(ev.Containers, limitsOf(c, nil))
	}
	for _, e := range editsOf(rootRows, from, to) {
		ev.Edits = append(ev.Edits, editItem{edit: e, Tool: toolOf(e.Manager)})
	}
	if len(ev.Containers) == 0 { // 템플릿이 없는 종류(Pod 하나 등)는 첫 Pod 의 것을 쓴다
		for _, uid := range podUIDs {
			for _, l := range podLimits[uid] {
				ev.Containers = append(ev.Containers, l)
			}
			break
		}
	}
	slices.SortFunc(ev.Restarts, func(a, b restartItem) int { return a.At.Compare(b.At) })

	// 그때의 관계: Argo CD 배포, 쓰는 ConfigMap 의 변경, 노드.
	st, err := s.state(ctx, start)
	if err != nil {
		return nil, err
	}
	ev.Deploys = deploysOf(st, rootRow, from, to)
	cmSet := map[string]bool{}
	nodeSet := map[string]bool{}
	for _, uid := range podUIDs {
		for _, cm := range st.configMapsOf(uid) {
			cmSet[cm] = true
		}
		for _, e := range st.out[uid] {
			if e.Type == "runsOn" {
				nodeSet[e.Target] = true
			}
		}
	}
	if len(cmSet) > 0 {
		changes, err := s.store.ConfigChanges(ctx, s.cl(ctx), slices.Sorted(mapsKeys(cmSet)), from, to)
		if err != nil {
			return nil, err
		}
		for _, c := range changes {
			ref := ResourceRef{UID: c.UID, Kind: "ConfigMap"}
			if row, ok := st.Get(c.UID); ok {
				ref = refOf(row)
			}
			ev.Configs = append(ev.Configs, configChangeItem{At: c.At.UTC(), ConfigMap: ref, Keys: c.Keys, More: c.More, Hidden: c.Hidden})
		}
	}
	// 배포의 커밋(제목, 작성자, PR)과, KubeScope 에서 바꾼 사람.
	s.describeDeploys(ctx, ev.Deploys)
	var cmNames []string
	for uid := range cmSet {
		if row, ok := st.Get(uid); ok {
			cmNames = append(cmNames, row.Namespace+"/"+row.Name)
		}
	}
	slices.Sort(cmNames)
	actors, err := s.store.ChangeActors(ctx, uids, cmNames, from, to)
	if err != nil {
		return nil, err
	}
	ev.Actors = append(ev.Actors, actors...)
	targets := []store.K8sTarget{}
	for _, sr := range all {
		targets = append(targets, store.K8sTarget{Namespace: sr.ref.Namespace, Name: sr.ref.Name})
	}
	for _, n := range cmNames {
		ns, name, _ := strings.Cut(n, "/")
		targets = append(targets, store.K8sTarget{Namespace: ns, Name: name})
	}
	kaudit, err := s.store.K8sAuditFor(ctx, s.cl(ctx), targets, from, to)
	if err != nil {
		return nil, err
	}
	ev.K8sAudit = append(ev.K8sAudit, kaudit...)
	if len(nodeSet) > 0 {
		ss, _, err := s.stretches(ctx, store.ProblemFilter{UIDs: slices.Sorted(mapsKeys(nodeSet)), From: start.Add(-usageBefore), To: to})
		if err != nil {
			return nil, err
		}
		for _, st := range ss {
			if st.Significant() {
				m := incidentMember{Resource: incRef(st.Ref), Start: st.Start, Reasons: st.Reasons}
				if !st.Open {
					e := st.End
					m.End = &e
				}
				ev.Nodes = append(ev.Nodes, m)
			}
		}
	}
	// 장애에 든 구간 (이 워크로드 아래).
	if ss, _, err := s.stretches(ctx, store.ProblemFilter{UIDs: uids, From: start.Add(-time.Minute), To: to}); err != nil {
		return nil, err
	} else {
		for _, st := range ss {
			if st.Significant() {
				m := incidentMember{Resource: incRef(st.Ref), Start: st.Start, Reasons: st.Reasons, Restarts: st.Restarts, OOMKills: st.OOMKills}
				if !st.Open {
					e := st.End
					m.End = &e
				}
				ev.Stretches = append(ev.Stretches, m)
			}
		}
	}
	// 경고.
	warns, err := s.store.Warnings(ctx, s.cl(ctx), uids, start.Add(-2*time.Minute), to)
	if err != nil {
		return nil, err
	}
	refs := map[string]ResourceRef{}
	for _, sr := range all {
		refs[sr.ref.UID] = sr.ref
	}
	for _, w := range warns {
		ev.Warnings = append(ev.Warnings, incidentWarning{Resource: refs[w.UID], Reason: w.Reason, Probe: w.Probe, Message: w.Message, Count: w.Count, Last: w.Last})
	}
	slices.SortFunc(ev.Warnings, func(a, b incidentWarning) int {
		return cmp.Or(int(b.Count-a.Count), strings.Compare(a.Reason, b.Reason))
	})
	// 사용량: 장애 30분 전부터. DB 에 남은 동안만 (Prometheus 는 3단계).
	uf := store.UsageFilter{Root: root, From: start.Add(-usageBefore), To: to, Pods: usageDetailPods}
	uf.UIDs = podUIDs // 근거가 찾은 Pod (구간 안에서 소유자를 잃은 격리 Pod 포함)
	uf.Step = max(usageSample, (to.Sub(uf.From) / usagePoints).Truncate(usageSample))
	if p := s.promFor(ctx); p != nil && s.usageKeep > 0 && uf.From.Before(now.Add(-s.usageKeep+usageSample)) {
		// DB 에 남은 기간보다 오래된 장애: Prometheus 에서 읽는다. 못 읽으면 사용량 없이 근거를 준다.
		if v, err := s.readPromUsage(r, uf); err == nil {
			u := v.(usageResponse)
			ev.Usage = &u
		}
	} else if !uf.From.Before(now.Add(-s.usageKeep+usageSample)) || s.usageKeep == 0 {
		pu, more, err := s.store.PodUsage(ctx, s.cl(ctx), uf)
		if err != nil {
			return nil, err
		}
		u := usageResponse{From: uf.From, To: uf.To, StepSeconds: int(uf.Step.Seconds()), Truncated: more, Source: "kubescope", Items: make([]podUsage, len(pu))}
		for i, p := range pu {
			points := make([][3]int64, len(p.Points))
			for j, v := range p.Points {
				points[j] = [3]int64{v.At.Unix(), v.CPUMicro, v.MemoryBytes}
			}
			u.Items[i] = podUsage{UID: p.UID, Namespace: p.Namespace, Name: p.Name, Deleted: p.Deleted, Points: points}
		}
		ev.Usage = &u
	}
	// CPU 스로틀링: 장애 30분 전부터 시작 10분 뒤까지. Prometheus 오류는 근거를 막지 않는다.
	if p := s.promFor(ctx); p != nil && len(podUIDs) > 0 {
		tf, tt := start.Add(-usageBefore), start.Add(10*time.Minute)
		if to.Before(tt) {
			tt = to
		}
		pods := make([]prom.Pod, 0, len(podUIDs))
		for _, uid := range podUIDs {
			if ref, ok := refs[uid]; ok {
				pods = append(pods, prom.Pod{UID: uid, Namespace: ref.Namespace, Name: ref.Name})
			}
		}
		if got, err := p.Throttled(ctx, pods, tf, tt, max(usageSample, (tt.Sub(tf)/usagePoints).Truncate(usageSample))); err != nil {
			s.log.Warn("스로틀링 조회 실패", "err", err)
		} else {
			for _, pod := range pods {
				if v, ok := got[pod.UID]; ok {
					ev.Throttle = append(ev.Throttle, throttleItem{Pod: refs[pod.UID], Ratio: v})
				}
			}
			slices.SortFunc(ev.Throttle, func(a, b throttleItem) int { return cmp.Compare(b.Ratio, a.Ratio) })
		}
	}
	ev.Findings = judge(&ev, start, podLimits)
	return ev, nil
}

func mapsKeys(m map[string]bool) func(func(string) bool) {
	return func(yield func(string) bool) {
		for k := range m {
			if !yield(k) {
				return
			}
		}
	}
}

// peakNear 는 Pod 의 at 앞 window 동안 가장 큰 메모리·CPU 와 그 시각이다.
func peakNear(u *usageResponse, pod string, at time.Time, window time.Duration) (mem, cpu int64, when time.Time) {
	if u == nil {
		return
	}
	for _, p := range u.Items {
		if p.UID != pod {
			continue
		}
		for _, pt := range p.Points {
			t := time.Unix(pt[0], 0).UTC()
			if t.Before(at.Add(-window)) || t.After(at.Add(usageSample)) {
				continue
			}
			if pt[2] > mem {
				mem, when = pt[2], t
			}
			cpu = max(cpu, pt[1])
		}
	}
	return
}

// judge 는 원자료에서 원인 후보를 고른다. 단정할 수 있는 것(kubelet 이 기록한 OOMKilled, 스케줄러의 Insufficient 등)은 cause,
// 시간이 맞는 변경·한도 근처의 사용은 likely, 나머지는 context.
func judge(ev *evidence, start time.Time, podLimits map[string]map[string]containerLimits) []finding {
	var out []finding
	at := func(t time.Time) *time.Time { return &t }
	// 재시작: 컨테이너마다 OOM 과 그 밖의 종료를 나눠 센다.
	type key struct{ pod, container string }
	type agg struct {
		pod         ResourceRef
		oom, other  int64
		first, last time.Time
		codes       map[string]int64
	}
	byKey := map[key]*agg{}
	var order []key
	for _, r := range ev.Restarts {
		k := key{r.Pod.UID, r.Container}
		a := byKey[k]
		if a == nil {
			a = &agg{pod: r.Pod, first: r.At, codes: map[string]int64{}}
			byKey[k] = a
			order = append(order, k)
		}
		a.last = r.At
		if r.Reason == "OOMKilled" {
			a.oom += r.Count
		} else {
			a.other += r.Count
			code := r.Reason
			if r.ExitCode != nil {
				code = itoa(*r.ExitCode)
			}
			a.codes[code] += r.Count
		}
	}
	// 다시 시작하지 않고 끝난 컨테이너 (재시작으로 이미 센 것은 뺀다).
	for _, x := range ev.Exits {
		if byKey[key{x.Pod.UID, x.Container}] != nil {
			continue
		}
		pod := x.Pod
		out = append(out, finding{Code: "exit", Level: "cause", At: at(x.At), Resource: &pod, Container: x.Container,
			Data: map[string]any{"exitCode": x.ExitCode, "reason": x.Reason}})
	}
	for _, k := range order {
		a := byKey[k]
		pod := a.pod
		lim := podLimits[k.pod][k.container]
		if a.oom > 0 {
			mem, _, when := peakNear(ev.Usage, k.pod, a.last, 5*time.Minute)
			d := map[string]any{"count": a.oom, "first": a.first, "last": a.last, "limit": lim.Limits["memory"], "limitBytes": lim.MemoryMax}
			if mem > 0 {
				d["peakBytes"], d["peakAt"] = mem, when
			}
			out = append(out, finding{Code: "oom", Level: "cause", At: at(a.first), Resource: &pod, Container: k.container, Data: d})
		}
		if a.other > 0 {
			out = append(out, finding{Code: "crash", Level: "cause", At: at(a.first), Resource: &pod, Container: k.container,
				Data: map[string]any{"count": a.other, "first": a.first, "last": a.last, "exitCodes": a.codes}})
		}
	}
	// 경고에서: 자원 부족, 볼륨, 이미지, 설정 오류, 쫓겨남, 상태 검사(liveness·readiness·startup).
	for _, w := range ev.Warnings {
		w := w
		d := map[string]any{"reason": w.Reason, "message": w.Message, "count": w.Count}
		switch w.Reason {
		case "FailedScheduling":
			var res []string
			for _, m := range insufficient.FindAllStringSubmatch(w.Message, -1) {
				if !slices.Contains(res, m[1]) {
					res = append(res, m[1])
				}
			}
			code := "scheduling"
			if len(res) > 0 {
				code, d["resources"] = "capacity", res
			}
			out = append(out, finding{Code: code, Level: "cause", At: at(w.Last), Resource: &w.Resource, Data: d})
		case "FailedCreate":
			if code := quotaFinding(w.Message, d); code != "" {
				out = append(out, finding{Code: code, Level: "cause", At: at(w.Last), Resource: &w.Resource, Data: d})
			}
		case "FailedAttachVolume", "FailedMount", "ProvisioningFailed":
			out = append(out, finding{Code: "volume", Level: "cause", At: at(w.Last), Resource: &w.Resource, Data: d})
		case "Evicted":
			out = append(out, finding{Code: "evicted", Level: "cause", At: at(w.Last), Resource: &w.Resource, Data: d})
		case "Failed":
			if strings.Contains(w.Message, "pull") || strings.Contains(w.Message, "image") {
				out = append(out, finding{Code: "image", Level: "cause", At: at(w.Last), Resource: &w.Resource, Data: d})
			} else if strings.Contains(w.Message, "not found") || strings.Contains(w.Message, "config") {
				out = append(out, finding{Code: "config", Level: "cause", At: at(w.Last), Resource: &w.Resource, Data: d})
			}
		case "Unhealthy":
			// liveness·startup 실패는 kubelet 이 컨테이너를 다시 시작하고, readiness 실패는 서비스 엔드포인트에서 뺀다 (재시작 없음).
			probe := w.Probe
			if probe == "" && strings.HasPrefix(w.Message, "Liveness") { // 옛 저장소 응답
				probe = "liveness"
			}
			if probe != "" {
				out = append(out, finding{Code: probe, Level: "likely", At: at(w.Last), Resource: &w.Resource, Data: d})
			}
		case "Quarantined":
			out = append(out, finding{Code: "security", Level: "cause", At: at(w.Last), Resource: &w.Resource, Data: d})
		}
	}
	// 노드.
	for _, n := range ev.Nodes {
		n := n
		out = append(out, finding{Code: "node", Level: "likely", At: at(n.Start), Resource: &n.Resource, Data: map[string]any{"reasons": n.Reasons, "end": n.End}})
	}
	// CPU 스로틀링 (Prometheus 로 잰 것).
	measured := map[string]bool{}
	for _, t := range ev.Throttle {
		measured[t.Pod.UID] = true
		if t.Ratio >= throttleWorth {
			pod := t.Pod
			out = append(out, finding{Code: "throttle", Level: "likely", Resource: &pod, Data: map[string]any{"ratio": t.Ratio}})
		}
	}
	// CPU 한도 근처 (스로틀링 의심): 장애 앞 30분에 한도의 90% 넘게 쓴 Pod. 스로틀링을 잰 Pod 는 잰 값으로 갈음한다.
	if ev.Usage != nil {
		for _, p := range ev.Usage.Items {
			if measured[p.UID] {
				continue
			}
			var cpuMax int64
			for _, l := range podLimits[p.UID] {
				if l.CPUMax == 0 {
					cpuMax = 0
					break
				}
				cpuMax += l.CPUMax
			}
			if cpuMax == 0 {
				continue
			}
			_, peak, _ := peakNear(ev.Usage, p.UID, start, usageBefore)
			if peak*10 >= cpuMax*9 {
				ref := ResourceRef{UID: p.UID, Kind: "Pod", Namespace: p.Namespace, Name: p.Name}
				out = append(out, finding{Code: "cpu", Level: "likely", Resource: &ref, Data: map[string]any{"peakMicro": peak, "limitMicro": cpuMax}})
			}
		}
	}
	// 장애 앞의 변경: 30분 안이면 likely, 그 앞(2시간까지)은 context.
	level := func(t time.Time) string {
		if t.After(start.Add(time.Minute)) {
			return ""
		}
		if t.After(start.Add(-evidenceRecent)) {
			return "likely"
		}
		return "context"
	}
	for _, d := range ev.Diffs {
		if lv := level(d.At); lv != "" {
			d := d
			out = append(out, finding{Code: "spec", Level: lv, At: at(d.At), Resource: &d.Resource, Container: d.Container,
				Data: map[string]any{"what": d.What, "from": d.From, "to": d.To, "tools": toolsNear(ev.Edits, d.At)}})
		}
	}
	explained := func(e editItem) bool { // 같은 때의 템플릿 변경 줄이 이미 이 도구를 말한다
		for _, d := range ev.Diffs {
			if d.At.Sub(e.Time).Abs() <= 2*time.Minute {
				return true
			}
		}
		return false
	}
	// 감사 로그가 같은 도구의 변경을 사람과 함께 말하면, 도구 이름만 있는 직접 수정 줄은 뺀다.
	audited := func(e editItem) bool {
		for _, a := range ev.K8sAudit {
			if a.At.Sub(e.Time).Abs() <= 2*time.Minute && (a.FieldManager == "" || a.FieldManager == e.Manager) {
				return true
			}
		}
		return false
	}
	seenManual := map[string]bool{}
	for _, e := range ev.Edits {
		// kubectl annotate 는 동작을 바꾸지 않는 표시(배포 새로고침 요청 등)라 원인 후보에서 뺀다. 같은 도구가 여러 번이면 처음 한 번만.
		if lv := level(e.Time); lv != "" && e.Tool == "kubectl" && e.Manager != "kubectl-annotate" && !explained(e) && !audited(e) && !seenManual[e.Manager] {
			seenManual[e.Manager] = true
			out = append(out, finding{Code: "manual", Level: lv, At: at(e.Time), Data: map[string]any{"manager": e.Manager, "operation": e.Operation}})
		}
	}
	for _, r := range ev.Rollouts {
		if lv := level(r.At); lv != "" {
			r := r
			out = append(out, finding{Code: "rollout", Level: lv, At: at(r.At), Resource: &r.ReplicaSet, Data: map[string]any{"tools": toolsNear(ev.Edits, r.At)}})
		}
	}
	for _, d := range ev.Deploys {
		if lv := level(d.DeployedAt); lv != "" {
			data := map[string]any{"revision": d.Revision, "username": d.Username}
			if d.Commit != nil {
				data["commit"] = d.Commit
			}
			if d.Change != nil {
				data["change"] = d.Change
			}
			out = append(out, finding{Code: "deploy", Level: lv, At: at(d.DeployedAt), Resource: &d.Application, Data: data})
		}
	}
	for _, a := range ev.K8sAudit {
		if lv := level(a.At); lv != "" {
			out = append(out, finding{Code: "k8saudit", Level: lv, At: at(a.At), Data: map[string]any{
				"user": a.User, "groups": a.Groups, "impersonated": a.Impersonated, "command": commandOf(a), "verb": a.Verb,
				"resource": a.Resource, "subresource": a.Subresource, "namespace": a.Namespace, "name": a.Name,
				"sourceIP": a.SourceIP, "changes": a.Changes}})
		}
	}
	for _, a := range ev.Actors {
		if lv := level(a.At); lv != "" {
			out = append(out, finding{Code: "kubescope", Level: lv, At: at(a.At), Data: map[string]any{"actor": a.Actor, "login": a.Login, "action": a.Action, "target": a.Target, "key": a.Key}})
		}
	}
	for _, c := range ev.Configs {
		if lv := level(c.At); lv != "" {
			c := c
			out = append(out, finding{Code: "configmap", Level: lv, At: at(c.At), Resource: &c.ConfigMap, Data: map[string]any{"keys": c.Keys, "more": c.More, "hidden": c.Hidden}})
		}
	}
	rank := map[string]int{"cause": 0, "likely": 1, "context": 2}
	slices.SortStableFunc(out, func(a, b finding) int {
		if c := rank[a.Level] - rank[b.Level]; c != 0 {
			return c
		}
		ta, tb := time.Time{}, time.Time{}
		if a.At != nil {
			ta = *a.At
		}
		if b.At != nil {
			tb = *b.At
		}
		return ta.Compare(tb)
	})
	if out == nil {
		out = []finding{}
	}
	return out
}

// toolsNear 는 t 앞뒤 2분 안에 내용을 바꾼 도구들이다.
func toolsNear(edits []editItem, t time.Time) []string {
	var out []string
	for _, e := range edits {
		if e.Time.Sub(t).Abs() <= 2*time.Minute && !slices.Contains(out, e.Manager) {
			out = append(out, e.Manager)
		}
	}
	return out
}

// commandOf 는 감사 이벤트를 사람이 친 명령 이름으로 적는다 (fieldManager, 하위 리소스, 동사, 도구).
func commandOf(a store.K8sAudit) string {
	tool, _, _ := strings.Cut(a.UserAgent, "/")
	if tool == "" {
		tool = "kubectl"
	}
	switch {
	case a.Subresource == "scale":
		return tool + " scale"
	case a.Verb == "delete":
		return tool + " delete"
	case a.Verb == "create":
		return tool + " create"
	}
	if c, ok := managerCommand[a.FieldManager]; ok {
		return c
	}
	return tool + " " + a.Verb
}

var managerCommand = map[string]string{
	"kubectl-patch": "kubectl patch", "kubectl-edit": "kubectl edit", "kubectl-set": "kubectl set", "kubectl-rollout": "kubectl rollout",
	"kubectl-scale": "kubectl scale", "kubectl-client-side-apply": "kubectl apply", "kubectl": "kubectl apply --server-side",
	"kubectl-label": "kubectl label", "kubectl-annotate": "kubectl annotate", "kubectl-replace": "kubectl replace",
}
