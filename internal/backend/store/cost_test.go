package store

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/cost"
)

func TestCost(t *testing.T) {
	s, ctx := open(t)
	now := time.Now()
	at := now.Add(-30 * time.Hour)
	mk := func(uid, kind, ns, name, status string, owner ...string) normalizer.ResourceObservation {
		o := obs(uid, "1", normalizer.EventTypeCreated, at)
		o.Kind, o.Namespace, o.Name, o.OwnerReferences, o.StatusJSON = kind, ns, name, nil, json.RawMessage(status)
		if len(owner) == 3 {
			o.OwnerReferences = []normalizer.OwnerRef{{APIVersion: "apps/v1", Kind: owner[1], Name: owner[2], UID: owner[0], Controller: true}}
		}
		return o
	}
	pod := func(node, cpu, mem string, claims ...string) string {
		b, _ := json.Marshal(map[string]any{"status": map[string]any{"phase": "Running"}, "spec": map[string]any{
			"nodeName": node, "uses": map[string]any{"persistentVolumeClaims": claims},
			"containers": []any{map[string]any{"name": "c", "resources": map[string]any{"requests": map[string]string{"cpu": cpu, "memory": mem}}},
				map[string]any{"name": "side", "resources": map[string]any{"requests": map[string]string{"cpu": "100m"}}}}}})
		return string(b)
	}
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{
		mk("dep", "Deployment", "shop", "web", `{}`),
		mk("rs", "ReplicaSet", "shop", "web-1", `{}`, "dep", "Deployment", "web"),
		mk("p1", "Pod", "shop", "web-1-a", pod("n1", "900m", "1Gi", "data"), "rs", "ReplicaSet", "web-1"),
		mk("p2", "Pod", "shop", "web-1-b", pod("n1", "900m", "1Gi"), "rs", "ReplicaSet", "web-1"),
		mk("done", "Pod", "shop", "job-x", `{"status":{"phase":"Succeeded"}}`),
		mk("lone", "Pod", "other", "lone", pod("n2", "1", "512Mi")),
		mk("c1", "PersistentVolumeClaim", "shop", "data", `{"spec":{"request":"10Gi"},"status":{"phase":"Bound","capacity":"16Gi"}}`),
		mk("c2", "PersistentVolumeClaim", "shop", "old", `{"spec":{"request":"5Gi"},"status":{"phase":"Bound"}}`),
		mk("v1", "PersistentVolume", "", "pv-gone", `{"spec":{"capacity":"8Gi"},"status":{"phase":"Released"}}`),
		mk("n1", "Node", "", "n1", `{"status":{"allocatable":{"cpu":"4","memory":"16Gi"}}}`),
		mk("n2", "Node", "", "n2", `{"status":{"allocatable":{"cpu":"8","memory":"32Gi"}}}`),
	}); err != nil {
		t.Fatal(err)
	}
	// p1 은 하루 넘게 기록이 있고, p2 는 1시간뿐이다
	var u []flusher.PodUsage
	for i := range 24 {
		ts := now.Add(-time.Duration(23-i) * time.Hour)
		u = append(u, flusher.PodUsage{UID: "p1", CPUMicro: 100_000, MemoryBytes: 200 << 20, At: ts})
	}
	u = append(u, flusher.PodUsage{UID: "p2", CPUMicro: 50_000, MemoryBytes: 100 << 20, At: now.Add(-time.Hour)})
	if err := s.WritePodUsage(ctx, "default", u); err != nil {
		t.Fatal(err)
	}
	in, err := costWithUsage(ctx, s, now)
	if err != nil {
		t.Fatal(err)
	}
	if !in.Full || !in.Price.Default || len(in.Pods) != 3 || len(in.Claims) != 2 || len(in.Volumes) != 1 || len(in.Nodes) != 2 {
		t.Fatalf("재료: %+v", in)
	}
	byName := map[string]cost.Pod{}
	for _, p := range in.Pods {
		byName[p.Name] = p
	}
	p1 := byName["web-1-a"]
	if p1.Workload != (cost.Ref{Kind: "Deployment", Name: "web"}) || p1.CPU != 1 || p1.Memory != 1<<30 || p1.Node != "n1" || len(p1.Claims) != 1 {
		t.Errorf("p1: %+v", p1)
	}
	if p1.Usage == nil || p1.Usage.CPU != 0.1 || p1.Usage.Memory != 200<<20 {
		t.Errorf("p1 사용량: %+v", p1.Usage)
	}
	if byName["web-1-b"].Usage != nil {
		t.Errorf("기록이 짧은 Pod 는 사용량을 모른다: %+v", byName["web-1-b"].Usage)
	}
	if byName["lone"].Workload != (cost.Ref{Kind: "Pod", Name: "lone"}) {
		t.Errorf("주인 없는 Pod: %+v", byName["lone"])
	}
	if in.Claims[0].Bytes != 16<<30 || in.Claims[1].Bytes != 5<<30 || in.Volumes[0].Bytes != 8<<30 || in.Nodes[0].CPU != 4 {
		t.Errorf("크기: %+v %+v %+v", in.Claims, in.Volumes, in.Nodes)
	}

	// 범위가 있으면 볼 수 있는 Pod 만, 노드·PV 목록은 없다. 사용량 권한이 없으면 사용량도 없다.
	sc, err := NewScope([]Grant{{Resource: "pods", Kind: "Pod", Namespaces: []string{"shop"}}, {Resource: "persistentvolumeclaims", Kind: "PersistentVolumeClaim", Namespaces: []string{"shop"}}})
	if err != nil {
		t.Fatal(err)
	}
	in, err = costWithUsage(WithScope(ctx, sc), s, now)
	if err != nil {
		t.Fatal(err)
	}
	if in.Full || len(in.Pods) != 2 || len(in.Claims) != 2 || in.Volumes != nil || len(in.Nodes) != 2 {
		t.Fatalf("범위: %+v", in)
	}
	for _, p := range in.Pods {
		if p.Usage != nil {
			t.Errorf("사용량 권한 없음: %+v", p)
		}
	}

	// 단가: 틀리면 거절, 맞으면 저장하고 감사 기록
	who := Actor{ID: "u1", Name: "김"}
	if _, err := s.SetCostPrice(ctx, who, "default", cost.Price{Mode: "node", Currency: "KRW"}); !errors.Is(err, access.ErrInvalid) {
		t.Errorf("노드 비용 없는 node 방식: %v", err)
	}
	p, err := s.SetCostPrice(ctx, who, "default", cost.Price{Mode: "node", Currency: "KRW", NodeMonth: 150000})
	if err != nil || p.Default || p.NodeMonth != 150000 || p.UpdatedBy != "김" || p.UpdatedAt == nil {
		t.Fatalf("단가 저장: %+v %v", p, err)
	}
	if n := count(t, s, ctx, "audit_log where action = 'cost.price.update'"); n != 1 {
		t.Errorf("감사 기록: %d", n)
	}
	if p, _ := s.CostPrice(ctx, "east"); !p.Default {
		t.Errorf("다른 클러스터는 기본 단가: %+v", p)
	}
}

// costWithUsage 는 재료에 사용량을 이은 것이다 (api 의 비용 보고서와 같은 순서).
func costWithUsage(ctx context.Context, s *Store, now time.Time) (cost.Input, error) {
	in, err := s.CostInput(ctx, "default")
	if err != nil {
		return in, err
	}
	var uids []string
	for _, p := range in.Pods {
		uids = append(uids, p.UID)
	}
	use, err := s.CostUsage(ctx, "default", uids, now)
	for i, p := range in.Pods {
		if u, ok := use[p.UID]; ok {
			in.Pods[i].Usage = &u
		}
	}
	return in, err
}
