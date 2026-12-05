package store

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/backend/access"
)

func usageUIDs(t *testing.T, s *Store, ctx context.Context, f UsageFilter) []string {
	return usageRead(t, s.PodUsage, ctx, f)
}

func usageRead(t *testing.T, read func(context.Context, string, UsageFilter) ([]PodUsage, bool, error), ctx context.Context, f UsageFilter) []string {
	t.Helper()
	if f.To.IsZero() {
		f.From, f.To = time.Now().Add(-time.Hour), time.Now()
	}
	if f.Step == 0 {
		f.Step = time.Minute
	}
	if f.Pods == 0 {
		f.Pods = 100
	}
	rows, _, err := read(ctx, "default", f)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, r := range rows {
		out = append(out, r.UID)
	}
	slices.Sort(out)
	return out
}

func TestPodUsage(t *testing.T) {
	s, ctx := open(t)
	base := time.Now().Add(-20 * time.Minute).Truncate(time.Minute)
	mk := func(uid, kind, ns, name, ownerUID, ownerKind, ownerName string) normalizer.ResourceObservation {
		o := obs(uid, "1", normalizer.EventTypeCreated, base)
		o.Kind, o.Namespace, o.Name, o.OwnerReferences = kind, ns, name, nil
		if ownerUID != "" {
			o.OwnerReferences = []normalizer.OwnerRef{{APIVersion: "apps/v1", Kind: ownerKind, Name: ownerName, UID: ownerUID, Controller: true}}
		}
		return o
	}
	gone := mk("p-old", "Pod", "a", "web-1-old", "rs", "ReplicaSet", "web-1")
	del := gone
	del.IdempotencyKey, del.EventType, del.ResourceVersion, del.ObservedAt = "p-old/2", normalizer.EventTypeDeleted, "2", base.Add(5*time.Minute)
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{
		mk("dep", "Deployment", "a", "web", "", "", ""), mk("rs", "ReplicaSet", "a", "web-1", "dep", "Deployment", "web"),
		mk("p1", "Pod", "a", "web-1-x", "rs", "ReplicaSet", "web-1"), mk("p2", "Pod", "a", "other", "", "", ""),
		mk("p3", "Pod", "b", "web-1-x", "", "", ""), mk("quiet", "Pod", "a", "quiet", "", "", ""), gone, del,
	}); err != nil {
		t.Fatal(err)
	}
	var items []flusher.PodUsage
	for _, uid := range []string{"p1", "p2", "p3", "p-old", "unknown"} {
		items = append(items, flusher.PodUsage{UID: uid, CPUMicro: 100, MemoryBytes: 900, At: base.Add(time.Second)},
			flusher.PodUsage{UID: uid, CPUMicro: 300, MemoryBytes: 500, At: base.Add(31 * time.Second)},
			flusher.PodUsage{UID: uid, CPUMicro: 200, MemoryBytes: 600, At: base.Add(61 * time.Second)})
	}
	for range 2 { // 다시 보내도 늘지 않는다
		if err := s.WritePodUsage(ctx, "default", append(items, flusher.PodUsage{UID: "p1", CPUMicro: 1}, flusher.PodUsage{UID: "p1", CPUMicro: -1, At: base})); err != nil {
			t.Fatal(err)
		}
	}

	rows, more, err := s.PodUsage(ctx, "default", UsageFilter{Root: "p1", From: base, To: time.Now(), Step: time.Minute, Pods: 5})
	if err != nil || more || len(rows) != 1 || len(rows[0].Points) != 2 {
		t.Fatalf("%+v %v %v", rows, more, err)
	}
	if p := rows[0].Points[0]; p.CPUMicro != 300 || p.MemoryBytes != 900 || !p.At.Equal(base.Add(31*time.Second)) {
		t.Errorf("구간의 최댓값: %+v", p)
	}
	rows, more, err = s.PodUsage(ctx, "default", UsageFilter{Root: "dep", From: base, To: time.Now(), Step: time.Minute, Pods: 1})
	if err != nil || !more || len(rows) != 1 || rows[0].UID != "p1" {
		t.Errorf("지금 있는 Pod 가 먼저다: %+v %v %v", rows, more, err)
	}
	// Pod 를 짚으면 소유 관계와 상관없이 그 Pod 만 (Root 는 무시).
	rows, _, err = s.PodUsage(ctx, "default", UsageFilter{Root: "nothing", UIDs: []string{"p1"}, From: base, To: time.Now(), Step: time.Minute, Pods: 5})
	if err != nil || len(rows) != 1 || rows[0].UID != "p1" {
		t.Errorf("짚은 Pod: %+v %v", rows, err)
	}

	a := "a"
	under := func(g ...access.Grant) context.Context { return WithScope(ctx, scopeFor(t, stateOf(g...), "u")) }
	give := func(p access.Permission, name, owner string) access.Grant {
		return access.Grant{Permission: p, Scope: access.Scope{Namespace: "a", Resource: "pods", Name: name, Owner: owner}}
	}
	kube := func(ns string, resources ...string) context.Context {
		var g []Grant
		for _, r := range resources {
			if r == "pods" {
				g = append(g, Grant{Resource: "pods", Kind: "Pod", All: true})
			} else {
				g = append(g, Grant{Group: "metrics.k8s.io", Resource: "pods", Namespaces: []string{ns}})
			}
		}
		sc, err := NewScope(g)
		if err != nil {
			t.Fatal(err)
		}
		return WithScope(ctx, sc)
	}
	for _, c := range []struct {
		name string
		ctx  context.Context
		f    UsageFilter
		want []string
	}{
		{"제한 없음", ctx, UsageFilter{}, []string{"p-old", "p1", "p2", "p3"}},
		{"지금 있는 것, 네임스페이스", ctx, UsageFilter{Alive: true, Namespace: &a}, []string{"p1", "p2"}},
		{"워크로드가 만든 것", ctx, UsageFilter{Root: "dep"}, []string{"p-old", "p1"}},
		{"구간 밖", ctx, UsageFilter{From: base.Add(5 * time.Minute), To: time.Now()}, nil},
		{"보기와 이력만으로는 안 된다", under(give(access.ResourceHistory, "*", "")), UsageFilter{}, nil},
		{"사용량만: 지워진 것은 빠진다", under(give(access.PodMetrics, "*", "")), UsageFilter{}, []string{"p1", "p2"}},
		{"사용량과 이력", under(give(access.PodMetrics, "*", ""), give(access.ResourceHistory, "*", "")), UsageFilter{}, []string{"p-old", "p1", "p2"}},
		{"이름의 일부", under(give(access.PodMetrics, "web-*", "")), UsageFilter{}, []string{"p1"}},
		{"워크로드 기준 권한", under(give(access.PodMetrics, "", "apps/deployments/web")), UsageFilter{}, []string{"p1"}},
		{"워크로드를 물어도 권한 없는 Pod 는 빠진다", under(give(access.PodMetrics, "other", "")), UsageFilter{Root: "dep"}, nil},
		{"쿠버네티스: Pod 만", kube("a", "pods"), UsageFilter{}, nil},
		{"쿠버네티스: 사용량만", kube("a", "metrics"), UsageFilter{}, nil},
		{"쿠버네티스: 둘 다, 네임스페이스 하나", kube("a", "pods", "metrics"), UsageFilter{}, []string{"p-old", "p1", "p2"}},
		{"권한 없음", under(), UsageFilter{}, nil},
	} {
		if got := usageUIDs(t, s, c.ctx, c.f); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, 기대 %v", c.name, got, c.want)
		}
	}

	// Prometheus 에서 읽을 Pod: 측정값이 없어도 되고 (quiet), 기간 안에 있었어야 한다. 권한은 같다.
	for _, c := range []struct {
		name string
		ctx  context.Context
		f    UsageFilter
		want []string
	}{
		{"제한 없음", ctx, UsageFilter{}, []string{"p-old", "p1", "p2", "p3", "quiet"}},
		{"지금 있는 것, 네임스페이스", ctx, UsageFilter{Alive: true, Namespace: &a}, []string{"p1", "p2", "quiet"}},
		{"워크로드가 만든 것", ctx, UsageFilter{Root: "dep"}, []string{"p-old", "p1"}},
		{"기간 전에 지워진 것은 빠진다", ctx, UsageFilter{From: base.Add(6 * time.Minute), To: time.Now()}, []string{"p1", "p2", "p3", "quiet"}},
		{"기간 뒤에 생긴 것은 빠진다", ctx, UsageFilter{From: base.Add(-time.Hour), To: base.Add(-time.Minute)}, nil},
		{"사용량만", under(give(access.PodMetrics, "*", "")), UsageFilter{}, []string{"p1", "p2", "quiet"}},
		{"사용량과 이력", under(give(access.PodMetrics, "*", ""), give(access.ResourceHistory, "*", "")), UsageFilter{}, []string{"p-old", "p1", "p2", "quiet"}},
		{"이름의 일부", under(give(access.PodMetrics, "web-*", "")), UsageFilter{}, []string{"p1"}},
		{"워크로드 기준 권한", under(give(access.PodMetrics, "", "apps/deployments/web")), UsageFilter{}, []string{"p1"}},
		{"워크로드를 물어도 권한 없는 Pod 는 빠진다", under(give(access.PodMetrics, "other", "")), UsageFilter{Root: "dep"}, nil},
		{"쿠버네티스: 둘 다", kube("a", "pods", "metrics"), UsageFilter{}, []string{"p-old", "p1", "p2", "quiet"}},
		{"권한 없음", under(), UsageFilter{}, nil},
	} {
		if got := usageRead(t, s.UsagePods, c.ctx, c.f); !slices.Equal(got, c.want) {
			t.Errorf("Prometheus %s: %v, 기대 %v", c.name, got, c.want)
		}
	}
	if rows, more, err := s.UsagePods(ctx, "default", UsageFilter{From: base, To: time.Now(), Pods: 2}); err != nil || !more || len(rows) != 2 {
		t.Errorf("수 제한: %+v %v %v", rows, more, err)
	}

	if n, err := s.PurgePodUsage(ctx, base.Add(40*time.Second)); err != nil || n != 10 {
		t.Errorf("정리 %d %v", n, err)
	}
}
