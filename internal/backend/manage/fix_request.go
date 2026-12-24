package manage

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 화면에서 시작하는 수정안 (설계: docs/fix-proposal-loop-design.md "화면에서 시작하는 수정안").
// KubeScope 가 인계서를 만들고, 챗봇의 agent 가 같은 검사(handoff.build)로 다시 본다. 이름 규칙은 agent 와 같다.

var (
	handoffNS   = regexp.MustCompile(`^[a-z0-9-]{1,63}$`)
	handoffName = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$`)
)

const (
	evidenceMax = 5   // agent 의 MAX_EVIDENCE
	summaryMax  = 300 // agent 가 자르는 길이
)

// fixRequestIn 은 화면이 보내는 요청이다. 비용은 지금 요청과 추천, 정책·수정은 바뀌는 줄(정책은 규칙 수도), 만들기는 쓴 YAML.
type fixRequestIn struct {
	Kind   string `json:"kind"` // cost | policy | edit | create
	Target struct {
		Kind      string `json:"kind"`
		Namespace string `json:"namespace"`
		Name      string `json:"name"`
	} `json:"target"`
	Pods       int     `json:"pods"`
	CPU        float64 `json:"cpu"`
	CPUWant    float64 `json:"cpuWant"`
	Memory     float64 `json:"memory"`
	MemoryWant float64 `json:"memoryWant"`
	CPUUsed    float64 `json:"cpuUsed"`
	MemoryUsed float64 `json:"memoryUsed"`
	// PeakDays 는 사용량이 며칠 최대인지다 (0 이면 24시간 p95)
	PeakDays int `json:"peakDays"`

	Summary string   `json:"summary"`
	Lines   []string `json:"lines"`
	// 정책의 지금 규칙 수와 바꾼 뒤 규칙 수 (반영 확인에 쓴다)
	Ingress    [2]int `json:"ingress"`
	Egress     [2]int `json:"egress"`
	HasIngress bool   `json:"hasIngress"`
	HasEgress  bool   `json:"hasEgress"`
	// 만들기 화면에서 쓴 YAML (리소스 하나)
	Manifest string `json:"manifest"`
}

// handoffCreate 는 새 리소스 수정안의 내용이다. agent 가 이 YAML 을 그대로 새 파일로 넣는다 (모델이 쓰지 않는다).
type handoffCreate struct {
	Manifest string `json:"manifest"`
}

// createKind 는 새 리소스 수정안이 받는 종류의 권한 대상과, 생김을 볼 kube-state-metrics 지표·이름 라벨이다.
// agent 의 newfile.KINDS 와 같다. Secret 은 값이 저장소에 들어가 받지 않는다.
type createKind struct{ group, resource, metric, label string }

var createKinds = map[string]createKind{
	"Deployment":              {"apps", "deployments", "kube_deployment_created", "deployment"},
	"StatefulSet":             {"apps", "statefulsets", "kube_statefulset_created", "statefulset"},
	"DaemonSet":               {"apps", "daemonsets", "kube_daemonset_created", "daemonset"},
	"Job":                     {"batch", "jobs", "kube_job_created", "job_name"},
	"CronJob":                 {"batch", "cronjobs", "kube_cronjob_created", "cronjob"},
	"Service":                 {"", "services", "kube_service_created", "service"},
	"Ingress":                 {"networking.k8s.io", "ingresses", "kube_ingress_created", "ingress"},
	"ConfigMap":               {"", "configmaps", "kube_configmap_created", "configmap"},
	"NetworkPolicy":           {"networking.k8s.io", "networkpolicies", "kube_networkpolicy_created", "networkpolicy"},
	"HorizontalPodAutoscaler": {"autoscaling", "horizontalpodautoscalers", "kube_horizontalpodautoscaler_info", "horizontalpodautoscaler"},
	"PodDisruptionBudget":     {"policy", "poddisruptionbudgets", "kube_poddisruptionbudget_created", "poddisruptionbudget"},
	"PersistentVolumeClaim":   {"", "persistentvolumeclaims", "kube_persistentvolumeclaim_info", "persistentvolumeclaim"},
	"ServiceAccount":          {"", "serviceaccounts", "kube_serviceaccount_info", "serviceaccount"},
}

// createManifestMax 는 YAML 의 상한이다. 인계서 전체(JSON)가 8KB 버튼 값에 들어가야 한다.
const createManifestMax = 5000

// oneManifest 는 YAML 이 리소스 하나이고 종류·이름이 같으며 네임스페이스가 비었거나 같은지 본다.
func oneManifest(text string, t handoffTarget) bool {
	dec := yaml.NewDecoder(strings.NewReader(text))
	var docs []map[string]any
	for {
		var d map[string]any
		err := dec.Decode(&d)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return false
		}
		if d != nil {
			docs = append(docs, d)
		}
	}
	if len(docs) != 1 {
		return false
	}
	d := docs[0]
	md, _ := d["metadata"].(map[string]any)
	api, _ := d["apiVersion"].(string)
	kind, _ := d["kind"].(string)
	name, _ := md["name"].(string)
	ns, hasNS := md["namespace"]
	nsText, _ := ns.(string)
	return api != "" && kind == t.Kind && name == t.Name && (!hasNS || nsText == t.Namespace)
}

type handoffTarget struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
}

type handoffEvidence struct {
	Source  string `json:"source"`
	Summary string `json:"summary"`
	At      string `json:"at"`
}

type handoffDone struct {
	Language  string  `json:"language"`
	Query     string  `json:"query"`
	Op        string  `json:"op"`
	Threshold float64 `json:"threshold"`
	Window    string  `json:"window"`
}

type pageHandoff struct {
	Category   string            `json:"category"`
	Targets    []handoffTarget   `json:"targets"`
	Hypothesis string            `json:"hypothesis"`
	Evidence   []handoffEvidence `json:"evidence"`
	Frames     []any             `json:"frames"`
	DoneWhen   handoffDone       `json:"done_when"`
	Create     *handoffCreate    `json:"create,omitempty"`
}

// workloadResource 는 비용이 고치는 워크로드 종류와 그 Pod 이름 모양이다.
var workloadResource = map[string]struct{ resource, pod string }{
	"Deployment":  {"deployments", `-[a-z0-9]+-[a-z0-9]{5}`},
	"StatefulSet": {"statefulsets", `-[0-9]+`},
	"DaemonSet":   {"daemonsets", `-[a-z0-9]{5}`},
}

// buildPageHandoff 는 요청을 인계서와 권한을 볼 대상으로 바꾼다. 모양이 틀리면 access.ErrInvalid.
func buildPageHandoff(in fixRequestIn, now time.Time) (pageHandoff, access.Scope, error) {
	t := in.Target
	if !handoffNS.MatchString(t.Namespace) || !handoffName.MatchString(t.Name) {
		return pageHandoff{}, access.Scope{}, access.ErrInvalid
	}
	at := now.In(time.FixedZone("KST", 9*3600)).Format("15:04")
	h := pageHandoff{Category: "config", Targets: []handoffTarget{{t.Kind, t.Namespace, t.Name}}, Frames: []any{}}
	switch in.Kind {
	case "cost":
		w, ok := workloadResource[t.Kind]
		if !ok || in.Pods < 1 || in.Pods > 1000 || !positive(in.CPU, in.CPUWant, in.Memory, in.MemoryWant) || (in.CPU == in.CPUWant && in.Memory == in.MemoryWant) {
			return pageHandoff{}, access.Scope{}, access.ErrInvalid
		}
		if in.PeakDays < 0 || in.PeakDays > 14 {
			return pageHandoff{}, access.Scope{}, access.ErrInvalid
		}
		basis := "24시간 사용 p95"
		if in.PeakDays > 0 {
			basis = fmt.Sprintf("최근 %d일 최대 사용", in.PeakDays)
		}
		h.Hypothesis = fmt.Sprintf("%s %s/%s 의 컨테이너 요청을 CPU %s → %s, 메모리 %s → %s 로 (%s에 20%% 여유)",
			t.Kind, t.Namespace, t.Name, cores(in.CPU), cores(in.CPUWant), bytesQ(in.Memory), bytesQ(in.MemoryWant), basis)
		h.Evidence = []handoffEvidence{{Source: "kubescope-cost", At: at,
			Summary: fmt.Sprintf("Pod %d개, %s CPU %s · 메모리 %s (요청 CPU %s · 메모리 %s)", in.Pods, basis, cores(in.CPUUsed), bytesQ(in.MemoryUsed), cores(in.CPU), bytesQ(in.Memory))}}
		// 반영 확인: 더 크게 바뀌는 자원의 요청 합이 추천 × Pod 수 근처에 왔는지
		res, cur, want := "cpu", in.CPU, in.CPUWant
		if math.Abs(in.Memory-in.MemoryWant)/in.Memory > math.Abs(in.CPU-in.CPUWant)/in.CPU {
			res, cur, want = "memory", in.Memory, in.MemoryWant
		}
		q := fmt.Sprintf(`sum(kube_pod_container_resource_requests{namespace=%q,pod=~%q,resource=%q})`, t.Namespace, regexp.QuoteMeta(t.Name)+w.pod, res)
		op, th := "<=", want*float64(in.Pods)*1.05
		if want > cur {
			op, th = ">=", want*float64(in.Pods)*0.95
		}
		h.DoneWhen = handoffDone{"promql", q, op, round(th), "30m"}
		return h, access.Scope{Namespace: t.Namespace, Group: "apps", Resource: w.resource, Name: t.Name}, nil
	case "policy":
		if t.Kind != "NetworkPolicy" || len(in.Lines) == 0 {
			return pageHandoff{}, access.Scope{}, access.ErrInvalid
		}
		h.Hypothesis = clipText(fmt.Sprintf("NetworkPolicy %s/%s 를 KubeScope 에서 미리 본 대로 바꾼다: %s", t.Namespace, t.Name, strings.TrimSpace(in.Summary)), summaryMax)
		// 바뀌는 줄을 근거 몇 줄로 (원문 YAML 은 보내지 않는다. 수정 모드가 저장소의 파일을 보고 다시 쓴다)
		h.Evidence = lineEvidence(in.Lines, at)
		sel := fmt.Sprintf(`{namespace=%q,networkpolicy=%q}`, t.Namespace, t.Name)
		switch {
		case in.HasIngress && in.Ingress[0] != in.Ingress[1]:
			h.DoneWhen = countDone("kube_networkpolicy_spec_ingress_rules"+sel, in.Ingress)
		case in.HasEgress && in.Egress[0] != in.Egress[1]:
			h.DoneWhen = countDone("kube_networkpolicy_spec_egress_rules"+sel, in.Egress)
		default: // 규칙 수가 같으면 정책이 남아 있는지만 본다
			h.DoneWhen = handoffDone{"promql", "count(kube_networkpolicy_created" + sel + ")", ">=", 1, "30m"}
		}
		return h, access.Scope{Namespace: t.Namespace, Group: "networking.k8s.io", Resource: "networkpolicies", Name: t.Name}, nil
	case "edit":
		// YAML 수정에서 미리 본 바뀌는 곳 (경로: 전 → 후). Argo CD 가 관리해 클러스터를 바로 고치면 되돌아가는 리소스.
		k, ok := createKinds[t.Kind]
		if !ok || len(in.Lines) == 0 || len(in.Lines) > editLinesMax {
			return pageHandoff{}, access.Scope{}, access.ErrInvalid
		}
		h.Hypothesis = fmt.Sprintf("%s %s/%s 를 KubeScope YAML 수정에서 미리 본 대로 바꾼다", t.Kind, t.Namespace, t.Name)
		if why := strings.TrimSpace(in.Summary); why != "" {
			h.Hypothesis = clipText(h.Hypothesis+": "+why, summaryMax)
		}
		h.Evidence = lineEvidence(in.Lines, at)
		q := fmt.Sprintf("count(%s{namespace=%q,%s=%q})", k.metric, t.Namespace, k.label, t.Name)
		h.DoneWhen = handoffDone{"promql", q, ">=", 1, "30m"}
		return h, access.Scope{Namespace: t.Namespace, Group: k.group, Resource: k.resource, Name: t.Name}, nil
	case "create":
		k, ok := createKinds[t.Kind]
		if !ok || len(in.Manifest) == 0 || len(in.Manifest) > createManifestMax || !oneManifest(in.Manifest, h.Targets[0]) {
			return pageHandoff{}, access.Scope{}, access.ErrInvalid
		}
		h.Hypothesis = fmt.Sprintf("새 %s %s/%s 를 저장소에 더한다 (KubeScope 만들기 화면에서 쓴 YAML)", t.Kind, t.Namespace, t.Name)
		summary := fmt.Sprintf("YAML %d줄, 만들기 화면에서 권한·정책 확인(dry-run)을 지남", strings.Count(strings.TrimRight(in.Manifest, "\n"), "\n")+1)
		if why := strings.TrimSpace(in.Summary); why != "" {
			summary = clipText(why, summaryMax-len(summary)-3) + " · " + summary
		}
		h.Evidence = []handoffEvidence{{Source: "kubescope-create", Summary: summary, At: at}}
		h.Create = &handoffCreate{Manifest: in.Manifest}
		q := fmt.Sprintf("count(%s{namespace=%q,%s=%q})", k.metric, t.Namespace, k.label, t.Name)
		h.DoneWhen = handoffDone{"promql", q, ">=", 1, "30m"}
		return h, access.Scope{Namespace: t.Namespace, Group: k.group, Resource: k.resource, Name: t.Name}, nil
	}
	return pageHandoff{}, access.Scope{}, access.ErrInvalid
}

// editLinesMax 는 수정 요청이 받는 바뀌는 곳의 수다. 근거는 다섯 칸까지라 더 많으면 잘린다.
const editLinesMax = 60

// lineEvidence 는 바뀌는 줄을 근거 몇 칸으로 묶는다 (칸마다 summaryMax 까지, evidenceMax 칸까지).
func lineEvidence(lines []string, at string) []handoffEvidence {
	var out []handoffEvidence
	var chunk strings.Builder
	flush := func() {
		if chunk.Len() > 0 && len(out) < evidenceMax {
			out = append(out, handoffEvidence{Source: "kubescope-preview", Summary: chunk.String(), At: at})
		}
		chunk.Reset()
	}
	for _, l := range lines {
		l = clipText(strings.TrimRight(l, " "), summaryMax-10)
		if chunk.Len()+len(l)+3 > summaryMax {
			flush()
		}
		if chunk.Len() > 0 {
			chunk.WriteString(" ⏎ ")
		}
		chunk.WriteString(l)
	}
	flush()
	return out
}

func countDone(metric string, n [2]int) handoffDone {
	op := ">="
	if n[1] < n[0] {
		op = "<="
	}
	return handoffDone{"promql", "max(" + metric + ")", op, float64(n[1]), "30m"}
}

func positive(vs ...float64) bool {
	for _, v := range vs {
		if !(v > 0) || math.IsInf(v, 0) {
			return false
		}
	}
	return true
}

func round(v float64) float64 { return math.Round(v*1000) / 1000 }

// cores 는 800m, 2 처럼 쿠버네티스 수량으로 쓴다.
func cores(v float64) string {
	if v >= 1 && math.Abs(v-math.Round(v)) < 1e-9 {
		return strconv.Itoa(int(math.Round(v)))
	}
	return strconv.Itoa(int(math.Ceil(v*1000-1e-6))) + "m"
}

// bytesQ 는 4.5Gi, 240Mi 처럼 쓴다.
func bytesQ(v float64) string {
	const gi, mi = 1 << 30, 1 << 20
	if v >= gi {
		return strconv.FormatFloat(math.Round(v/gi*10)/10, 'f', -1, 64) + "Gi"
	}
	return strconv.Itoa(int(math.Ceil(v/mi-1e-9))) + "Mi"
}

func clipText(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n-1]) + "…"
}

// fixRequest 는 POST /api/v1/fixes/request 다. 인계서를 만들어 버튼 대기열에 넣고 요청 번호를 준다.
func (s *Server) fixRequest(c FixRequester) handler {
	return func(r *http.Request, who store.Actor) (any, error) {
		var in fixRequestIn
		if err := decode(r, &in); err != nil {
			return nil, err
		}
		h, target, err := buildPageHandoff(in, time.Now())
		if err != nil {
			return nil, err
		}
		body, err := json.Marshal(h)
		if err != nil {
			return nil, err
		}
		id, err := c.RequestFix(r.Context(), who, target, in.Kind, body)
		if err != nil {
			return nil, err
		}
		return map[string]any{"id": id, "hypothesis": h.Hypothesis}, nil
	}
}
