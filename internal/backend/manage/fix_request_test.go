package manage

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

func TestBuildPageHandoffCost(t *testing.T) {
	const gi = 1 << 30
	in := fixRequestIn{Kind: "cost", Pods: 2, CPU: 2, CPUWant: 0.8, Memory: 8 * gi, MemoryWant: 4.5 * gi, CPUUsed: 0.6, MemoryUsed: 3.9 * gi}
	in.Target.Kind, in.Target.Namespace, in.Target.Name = "StatefulSet", "monitoring", "prometheus"
	h, scope, err := buildPageHandoff(in, time.Date(2026, 12, 24, 5, 30, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if scope != (access.Scope{Namespace: "monitoring", Group: "apps", Resource: "statefulsets", Name: "prometheus"}) {
		t.Errorf("권한 대상 %+v", scope)
	}
	if !strings.Contains(h.Hypothesis, "CPU 2 → 800m, 메모리 8Gi → 4.5Gi") || h.Category != "config" || len(h.Frames) != 0 {
		t.Errorf("인계서 %+v", h)
	}
	if h.Evidence[0].At != "14:30" || !strings.Contains(h.Evidence[0].Summary, "p95 CPU 600m · 메모리 3.9Gi") {
		t.Errorf("근거 %+v", h.Evidence)
	}
	// 며칠 최대에서 낸 추천이면 그 기준을 적는다
	peak := in
	peak.PeakDays = 7
	if h, _, _ := buildPageHandoff(peak, time.Now()); !strings.Contains(h.Hypothesis, "최근 7일 최대 사용에 20% 여유") || !strings.Contains(h.Evidence[0].Summary, "최근 7일 최대 사용 CPU 600m") {
		t.Errorf("최대 기준 %+v", h)
	}
	peak.PeakDays = 30
	if _, _, err := buildPageHandoff(peak, time.Now()); err == nil {
		t.Error("14일보다 긴 기준은 받지 않는다")
	}
	// CPU 가 더 크게 줄어(60%) CPU 요청 합을 본다. StatefulSet 의 Pod 이름은 이름-번호
	want := handoffDone{"promql", `sum(kube_pod_container_resource_requests{namespace="monitoring",pod=~"prometheus-[0-9]+",resource="cpu"})`, "<=", 1.68, "30m"}
	if h.DoneWhen != want {
		t.Errorf("반영 확인 %+v", h.DoneWhen)
	}
	// agent 가 읽는 칸 이름 그대로
	b, _ := json.Marshal(h)
	for _, k := range []string{`"category"`, `"targets"`, `"hypothesis"`, `"evidence"`, `"frames"`, `"done_when"`, `"threshold"`, `"window"`} {
		if !strings.Contains(string(b), k) {
			t.Errorf("%s 없음: %s", k, b)
		}
	}
	// 요청을 올리는 경우: 기준은 아래에서
	up := in
	up.Memory, up.MemoryWant, up.CPUWant = 128<<20, 512<<20, 2
	if h, _, _ := buildPageHandoff(up, time.Now()); h.DoneWhen.Op != ">=" || !strings.Contains(h.DoneWhen.Query, `resource="memory"`) {
		t.Errorf("올리기 %+v", h.DoneWhen)
	}
	for name, bad := range map[string]func(*fixRequestIn){
		"종류":    func(r *fixRequestIn) { r.Target.Kind = "Pod" },
		"이름":    func(r *fixRequestIn) { r.Target.Name = "../x" },
		"Pod 수": func(r *fixRequestIn) { r.Pods = 0 },
		"0 요청":  func(r *fixRequestIn) { r.CPUWant = 0 },
		"같은 값":  func(r *fixRequestIn) { r.CPUWant, r.MemoryWant = r.CPU, r.Memory },
		"모르는 쪽": func(r *fixRequestIn) { r.Kind = "x" },
	} {
		r := in
		bad(&r)
		if _, _, err := buildPageHandoff(r, time.Now()); !errors.Is(err, access.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestBuildPageHandoffPolicy(t *testing.T) {
	in := fixRequestIn{Kind: "policy", Summary: "monitoring 에서 9090 들어옴 허용", HasIngress: true, Ingress: [2]int{1, 2},
		Lines: []string{"+  - from: [{ namespaceSelector: { name: monitoring } }]", "+    ports: [{ port: 9090 }]"}}
	in.Target.Kind, in.Target.Namespace, in.Target.Name = "NetworkPolicy", "shop", "web-allow"
	h, scope, err := buildPageHandoff(in, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if scope.Resource != "networkpolicies" || scope.Group != "networking.k8s.io" {
		t.Errorf("권한 대상 %+v", scope)
	}
	if len(h.Evidence) != 1 || !strings.Contains(h.Evidence[0].Summary, "⏎") || !strings.Contains(h.Hypothesis, "9090") {
		t.Errorf("인계서 %+v", h)
	}
	if h.DoneWhen.Query != `max(kube_networkpolicy_spec_ingress_rules{namespace="shop",networkpolicy="web-allow"})` || h.DoneWhen.Op != ">=" || h.DoneWhen.Threshold != 2 {
		t.Errorf("반영 확인 %+v", h.DoneWhen)
	}
	// 줄이 많으면 근거 5개까지 (한 개 300자)
	long := in
	long.Lines = nil
	for range 40 {
		long.Lines = append(long.Lines, "+ "+strings.Repeat("a", 60))
	}
	h, _, _ = buildPageHandoff(long, time.Now())
	if len(h.Evidence) != 5 {
		t.Errorf("근거 수 %d", len(h.Evidence))
	}
	for _, e := range h.Evidence {
		if len([]rune(e.Summary)) > summaryMax {
			t.Errorf("근거 길이 %d", len([]rune(e.Summary)))
		}
	}
	// 규칙 수가 같으면 정책이 있는지만
	same := in
	same.Ingress = [2]int{1, 1}
	if h, _, _ := buildPageHandoff(same, time.Now()); !strings.HasPrefix(h.DoneWhen.Query, "count(kube_networkpolicy_created") {
		t.Errorf("같은 규칙 수 %+v", h.DoneWhen)
	}
	empty := in
	empty.Lines = nil
	if _, _, err := buildPageHandoff(empty, time.Now()); !errors.Is(err, access.ErrInvalid) {
		t.Errorf("바뀌는 줄 없음: %v", err)
	}
}

func TestBuildPageHandoffCreate(t *testing.T) {
	svc := "apiVersion: v1\nkind: Service\nmetadata:\n  name: cart-api\nspec:\n  ports: [{port: 80}]\n"
	in := fixRequestIn{Kind: "create", Manifest: svc, Summary: "장바구니 API 를 밖에 연다"}
	in.Target.Kind, in.Target.Namespace, in.Target.Name = "Service", "shop", "cart-api"
	h, scope, err := buildPageHandoff(in, time.Date(2026, 12, 24, 5, 30, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if scope != (access.Scope{Namespace: "shop", Resource: "services", Name: "cart-api"}) {
		t.Errorf("권한 대상 %+v", scope)
	}
	if h.Create == nil || h.Create.Manifest != svc || !strings.Contains(h.Hypothesis, "새 Service shop/cart-api") {
		t.Errorf("인계서 %+v", h)
	}
	if !strings.HasPrefix(h.Evidence[0].Summary, "장바구니 API 를 밖에 연다 · YAML 6줄") {
		t.Errorf("근거 %+v", h.Evidence)
	}
	want := handoffDone{"promql", `count(kube_service_created{namespace="shop",service="cart-api"})`, ">=", 1, "30m"}
	if h.DoneWhen != want {
		t.Errorf("반영 확인 %+v", h.DoneWhen)
	}
	b, _ := json.Marshal(h)
	if !strings.Contains(string(b), `"create":{"manifest":`) {
		t.Errorf("create 칸 없음: %s", b)
	}
	// 다른 요청에는 create 칸이 없다
	if b, _ := json.Marshal(pageHandoff{}); strings.Contains(string(b), "create") {
		t.Errorf("빈 create: %s", b)
	}
	withNS := strings.Replace(svc, "name: cart-api", "name: cart-api\n  namespace: shop", 1)
	if _, _, err := buildPageHandoff(fixRequestIn{Kind: "create", Manifest: withNS, Target: in.Target}, time.Now()); err != nil {
		t.Errorf("같은 네임스페이스: %v", err)
	}
	for name, bad := range map[string]func(*fixRequestIn){
		"Secret": func(r *fixRequestIn) {
			r.Target.Kind = "Secret"
			r.Manifest = strings.Replace(svc, "Service", "Secret", 1)
		},
		"이름 다름":      func(r *fixRequestIn) { r.Target.Name = "other" },
		"네임스페이스 다름":  func(r *fixRequestIn) { r.Manifest = strings.Replace(withNS, "namespace: shop", "namespace: x", 1) },
		"둘":          func(r *fixRequestIn) { r.Manifest = svc + "---\n" + svc },
		"비었음":        func(r *fixRequestIn) { r.Manifest = "" },
		"너무 김":       func(r *fixRequestIn) { r.Manifest = svc + "#" + strings.Repeat("x", createManifestMax) },
		"YAML 아님":    func(r *fixRequestIn) { r.Manifest = "a: [" },
		"apiVersion": func(r *fixRequestIn) { r.Manifest = strings.Replace(svc, "apiVersion: v1\n", "", 1) },
	} {
		r := in
		bad(&r)
		if _, _, err := buildPageHandoff(r, time.Now()); !errors.Is(err, access.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestBuildPageHandoffEdit(t *testing.T) {
	in := fixRequestIn{Kind: "edit", Lines: []string{"spec.replicas: 2 → 4", "spec.template.spec.containers[0].image: web:1.2 → web:1.3"}}
	in.Target.Kind, in.Target.Namespace, in.Target.Name = "Deployment", "shop", "web"
	h, scope, err := buildPageHandoff(in, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if scope.Resource != "deployments" || scope.Group != "apps" || scope.Name != "web" {
		t.Errorf("권한 대상 %+v", scope)
	}
	if h.Create != nil || len(h.Evidence) != 1 || !strings.Contains(h.Evidence[0].Summary, "spec.replicas: 2 → 4 ⏎ ") || !strings.Contains(h.Hypothesis, "Deployment shop/web") {
		t.Errorf("인계서 %+v", h)
	}
	if h.DoneWhen.Query != `count(kube_deployment_created{namespace="shop",deployment="web"})` {
		t.Errorf("반영 확인 %+v", h.DoneWhen)
	}
	// 바뀌는 곳이 없거나, 받지 않는 종류(Secret)면 거절
	empty := in
	empty.Lines = nil
	secret := in
	secret.Target.Kind = "Secret"
	for _, bad := range []fixRequestIn{empty, secret} {
		if _, _, err := buildPageHandoff(bad, time.Now()); err == nil {
			t.Errorf("받으면 안 됨: %+v", bad)
		}
	}
}
