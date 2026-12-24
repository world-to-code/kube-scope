package cost

import (
	"math"
	"testing"
	"time"
)

const mi = 1 << 20

func near(t *testing.T, what string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 0.01 {
		t.Errorf("%s: %.4f, 기대 %.4f", what, got, want)
	}
}

// 계산하기 쉬운 단가: vCPU 1시간 1, GiB 1시간 0.5, 저장소 GiB 1달 0.1
var price = Price{Mode: "rate", Currency: "USD", CPUHour: 1, MemoryGBHour: 0.5, StorageGBMonth: 0.1}

func TestCompute(t *testing.T) {
	web := Ref{Kind: "Deployment", Name: "web"}
	in := Input{
		Price: price,
		Full:  true,
		Pods: []Pod{
			// web 두 개: 1코어·1GiB 요청, 0.1코어·256Mi 사용 → 많이 남는다
			{Namespace: "shop", Name: "web-1", Node: "n1", Workload: web, CPU: 1, Memory: gib, Claims: []string{"data"}, Usage: &Usage{CPU: 0.1, Memory: 256 * mi}},
			{Namespace: "shop", Name: "web-2", Node: "n1", Workload: web, CPU: 1, Memory: gib, Usage: &Usage{CPU: 0.08, Memory: 200 * mi}},
			// api: 요청보다 더 쓴다
			{Namespace: "shop", Name: "api-1", Node: "n1", Workload: Ref{Kind: "Deployment", Name: "api"}, CPU: 0.1, Memory: 128 * mi, Usage: &Usage{CPU: 0.3, Memory: 100 * mi}},
			// db: 사용량을 모른다
			{Namespace: "db", Name: "pg-0", Node: "n2", Workload: Ref{Kind: "StatefulSet", Name: "pg"}, CPU: 0.5, Memory: 2 * gib},
		},
		Claims: []Claim{
			{Namespace: "shop", Name: "data", Phase: "Bound", Bytes: 10 * gib},
			{Namespace: "shop", Name: "old", Phase: "Bound", Bytes: 20 * gib},
			{Namespace: "db", Name: "nosize", Phase: "Bound"},
		},
		Volumes: []Volume{{Name: "pv-gone", Phase: "Released", Bytes: 5 * gib}, {Name: "pv-used", Phase: "Bound", Bytes: gib}},
		Nodes:   []Node{{Name: "n1", CPU: 4, Memory: 16 * gib}, {Name: "n2", CPU: 8, Memory: 32 * gib}, {Name: "n3", CPU: 8, Memory: 32 * gib}},
	}
	r := Compute(in)

	// 계산: CPU (1+1+0.1+0.5)×730 = 1898, 메모리 (1+1+0.125+2)×0.5×730 = 1505.625
	near(t, "계산 비용", r.Summary.Compute, 1898+1505.625)
	// 저장소: (10+20)×0.1 = 3, 크기 모르는 것 하나
	near(t, "저장소", r.Summary.Storage, 3)
	if r.Summary.UnknownSize != 1 || r.Summary.Measured != 3 || r.Summary.Unmeasured != 1 {
		t.Errorf("요약 수: %+v", r.Summary)
	}
	near(t, "월 비용", r.Summary.Monthly, 1898+1505.625+3)

	if len(r.Workloads) != 2 || r.Workloads[0].Name != "web" || r.Workloads[1].Name != "api" || !r.Workloads[1].Under {
		t.Fatalf("줄일 곳: %+v", r.Workloads)
	}
	w := r.Workloads[0]
	near(t, "web 추천 CPU", w.CPUWant, 0.12)          // 0.1×1.2
	near(t, "web 추천 메모리 MiB", w.MemoryWant/mi, 320) // 256×1.2=307.2 → 16 단위 올림
	near(t, "web 절감", w.Savings, 2*((1-0.12)*730+(1-320.0/1024)*0.5*730))
	near(t, "줄일 수 있는 금액", r.Summary.Savings, w.Savings) // 요청이 작은 api 는 넣지 않는다
	if r.Workloads[1].Savings != 0 {
		t.Errorf("api 는 절감액이 없다: %+v", r.Workloads[1])
	}

	if r.Summary.Efficiency == nil || *r.Summary.Efficiency <= 0 || *r.Summary.Efficiency >= 1 {
		t.Errorf("효율: %v", r.Summary.Efficiency)
	}
	if r.Namespaces[0].Namespace != "shop" && r.Namespaces[0].Namespace != "db" {
		t.Errorf("네임스페이스: %+v", r.Namespaces)
	}
	for _, n := range r.Namespaces {
		if n.Namespace == "db" && n.Efficiency != nil {
			t.Errorf("사용량을 모르는 네임스페이스의 효율은 없다: %+v", n)
		}
	}

	// 버려진 저장소: 아무 Pod 도 쓰지 않는 Bound PVC 둘(하나는 크기 모름), Released PV 하나
	if len(r.Orphans) != 3 || r.Orphans[0].Name != "old" || r.Orphans[1].Name != "pv-gone" || r.Orphans[2].Name != "nosize" || r.Orphans[2].Monthly != nil {
		t.Errorf("버려진 저장소: %+v", r.Orphans)
	}

	// 남는 노드: n1 은 요청 2.1/4 코어라 아니고, n2 는 0.5/8·2/32 로 남고, n3 은 비었다
	if len(r.Nodes) != 2 || r.Nodes[0].Name != "n2" || r.Nodes[1].Name != "n3" || r.Nodes[1].Pods != 0 {
		t.Errorf("남는 노드: %+v", r.Nodes)
	}
	near(t, "n3 비용", r.Nodes[1].Monthly, 8*730+32*0.5*730)

	// 네임스페이스를 고르면 그 안만 세고, 남는 노드는 그대로다
	in.Namespace = "db"
	r = Compute(in)
	if r.Summary.Measured != 0 || r.Summary.Unmeasured != 1 || len(r.Namespaces) != 1 || len(r.Orphans) != 1 || len(r.Nodes) != 2 {
		t.Errorf("db 만: %+v %+v %+v", r.Summary, r.Orphans, r.Nodes)
	}
	in.Namespace = ""

	// 범위가 있는 사람에게는 노드와 PV 를 주지 않는다
	in.Full = false
	r = Compute(in)
	if r.Nodes != nil || len(r.Orphans) != 2 {
		t.Errorf("범위가 있으면 노드·PV 없음: %+v %+v", r.Nodes, r.Orphans)
	}
}

func TestNodeMode(t *testing.T) {
	p := Price{Mode: "node", Currency: "KRW", NodeMonth: 100000}
	nodes := []Node{{Name: "a", CPU: 4, Memory: 8 * gib}, {Name: "b", CPU: 4, Memory: 8 * gib}}
	r := RatesOf(p, nodes)
	// 두 대 20만원의 반 10만원을 8코어로, 반을 16GiB 로 나눈다
	near(t, "CPU 월 단가", r.CPUHour*HoursPerMonth, 100000.0/8)
	near(t, "메모리 월 단가", r.MemoryGBHour*HoursPerMonth, 100000.0/16)
	rep := Compute(Input{Price: p, Nodes: nodes, Full: true})
	if len(rep.Nodes) != 2 || rep.Nodes[0].Monthly != 100000 {
		t.Errorf("빈 노드는 한 대 비용: %+v", rep.Nodes)
	}
	// 모든 할당 가능량을 요청하면 노드 비용 합과 같다
	full := Compute(Input{Price: p, Nodes: nodes, Pods: []Pod{{Namespace: "x", Name: "p", Node: "a", CPU: 8, Memory: 16 * gib}}})
	near(t, "전부 요청", full.Summary.Compute, 200000)
}

func TestValid(t *testing.T) {
	if !DefaultPrice().Valid() {
		t.Error("기본 단가")
	}
	for _, p := range []Price{
		{Mode: "node", Currency: "KRW"},
		{Mode: "rate", Currency: "EUR", CPUHour: 1},
		{Mode: "x", Currency: "USD", CPUHour: 1},
		{Mode: "rate", Currency: "USD", CPUHour: -1},
		{Mode: "rate", Currency: "USD", CPUHour: math.NaN()},
		{Mode: "rate", Currency: "USD"},
	} {
		if p.Valid() {
			t.Errorf("받지 말아야 할 단가: %+v", p)
		}
	}
}

func TestWant(t *testing.T) {
	near(t, "CPU 최소", WantCPU(0.001), 0.01)
	near(t, "CPU 올림", WantCPU(0.101), 0.13) // 121.2m → 130m
	near(t, "메모리 최소 MiB", WantMemory(1)/mi, 16)
}

func TestPeaks(t *testing.T) {
	web := Ref{Kind: "Deployment", Name: "web"}
	pods := []Pod{
		{Namespace: "shop", Name: "web-1", Workload: web, CPU: 1, Memory: gib, Usage: &Usage{CPU: 0.1, Memory: 200 * mi}},
		// pg 는 24시간 기록이 없지만 Prometheus 에는 최대가 있다
		{Namespace: "db", Name: "pg-0", Workload: Ref{Kind: "StatefulSet", Name: "pg"}, CPU: 2, Memory: 4 * gib},
	}
	since := time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC)
	rep := Compute(Input{Price: price, Pods: pods, PeakSince: since, Peaks: map[string]Usage{
		"shop/Deployment/web": {CPU: 0.4, Memory: 300 * mi},
		"db/StatefulSet/pg":   {CPU: 0.5, Memory: gib},
	}})
	if rep.Basis.Kind != "peak" || rep.Basis.Since == nil || !rep.Basis.Since.Equal(since) {
		t.Fatalf("기준 %+v", rep.Basis)
	}
	by := map[string]Workload{}
	for _, w := range rep.Workloads {
		by[w.Name] = w
	}
	// 추천은 최대 × 1.2 (p95 0.1 이 아니라 최대 0.4 에서)
	near(t, "web CPU 추천", by["web"].CPUWant, 0.48)
	near(t, "web 메모리 사용", by["web"].MemoryUsed/mi, 300)
	near(t, "pg CPU 추천", by["pg"].CPUWant, 0.6)
	if p95 := Compute(Input{Price: price, Pods: pods}); p95.Basis.Kind != "p95" || p95.Basis.Since != nil {
		t.Errorf("Prometheus 가 없으면 p95: %+v", p95.Basis)
	}
}
