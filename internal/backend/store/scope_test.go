package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
)

// reads 는 리소스나 Event 를 읽는 모든 조회다. 이름마다 보이는 것을 돌려준다.
// Reader 에 조회를 추가하면 api 의 TestEveryReadIsScoped 가 실패하므로, 여기에도 추가한다.
func reads(s *Store) map[string]func(context.Context) ([]string, error) {
	const c = "default"
	from, to := t0.Add(-time.Hour), t0.Add(time.Hour)
	uids := []string{"pod-a", "cm-a", "pod-b", "node"}
	return map[string]func(context.Context) ([]string, error){
		"StateAt": func(ctx context.Context) (out []string, err error) {
			rows, err := s.StateAt(ctx, c, to)
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"ResourceAt": func(ctx context.Context) (out []string, err error) {
			for _, uid := range uids {
				if _, err := s.ResourceAt(ctx, c, uid, to); err == nil {
					out = append(out, uid)
				} else if !errors.Is(err, ErrNotFound) {
					return nil, err
				}
			}
			return out, nil
		},
		"History": func(ctx context.Context) (out []string, err error) {
			for _, uid := range uids {
				rows, err := s.History(ctx, c, uid, to, 10)
				if err != nil {
					return nil, err
				}
				if len(rows) > 0 {
					out = append(out, uid)
				}
			}
			return out, nil
		},
		"Owners": func(ctx context.Context) (out []string, err error) {
			rows, err := s.Owners(ctx, c, uids)
			for uid := range rows {
				out = append(out, uid)
			}
			return out, err
		},
		"Changes": func(ctx context.Context) (out []string, err error) {
			rows, err := s.Changes(ctx, c, ChangeFilter{Limit: 100})
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"Creations": func(ctx context.Context) (out []string, err error) {
			rows, err := s.Creations(ctx, c, from, to, 100)
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"Quarantines": func(ctx context.Context) (out []string, err error) {
			rows, err := s.Quarantines(ctx, c, nil, from, to, 100)
			for _, r := range rows {
				out = append(out, r.Pod.UID)
			}
			return out, err
		},
		"Observations": func(ctx context.Context) (out []string, err error) {
			rows, err := s.Observations(ctx, c, nil, from, to, 100)
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"RolloutObservations": func(ctx context.Context) (out []string, err error) {
			rows, err := s.RolloutObservations(ctx, c, nil, from, to, 100)
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"PolicyObservations": func(ctx context.Context) (out []string, err error) {
			rows, err := s.PolicyObservations(ctx, c, nil, from, to, 100)
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"PodUsage": func(ctx context.Context) (out []string, err error) {
			rows, _, err := s.PodUsage(ctx, c, UsageFilter{From: t0.Add(-time.Hour), To: to, Step: time.Minute, Pods: 10})
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"UsagePods": func(ctx context.Context) (out []string, err error) {
			rows, _, err := s.UsagePods(ctx, c, UsageFilter{From: t0.Add(-time.Hour), To: to, Pods: 10})
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"ProblemSince": func(ctx context.Context) (out []string, err error) {
			m, err := s.ProblemSince(ctx, c, []string{"pod-a", "cm-a", "pod-b", "node"}, to)
			for uid := range m {
				out = append(out, uid)
			}
			return out, err
		},
		"ProblemObservations": func(ctx context.Context) (out []string, err error) {
			rows, err := s.ProblemObservations(ctx, c, ProblemFilter{From: from, To: to})
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"Subtree": func(ctx context.Context) (out []string, err error) {
			rows, _, err := s.Subtree(ctx, c, "pod-a", from, to)
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"Warnings": func(ctx context.Context) (out []string, err error) {
			rows, err := s.Warnings(ctx, c, append(slices.Clone(uids), "other-a"), from, to)
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"ConfigChanges": func(ctx context.Context) (out []string, err error) {
			rows, err := s.ConfigChanges(ctx, c, uids, from, to)
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"Events": func(ctx context.Context) (out []string, err error) {
			rows, err := s.Events(ctx, c, EventFilter{Limit: 100})
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"WarningsByNamespace": func(ctx context.Context) (out []string, err error) {
			m, err := s.WarningsByNamespace(ctx, c, from, to)
			for ns, n := range m {
				out = append(out, fmt.Sprintf("%s=%d", ns, n))
			}
			return out, err
		},
		"Timeline": func(ctx context.Context) (out []string, err error) {
			rows, err := s.Timeline(ctx, c, nil, from, to, 1)
			for _, b := range rows {
				out = append(out, fmt.Sprintf("events=%d warnings=%d changes=%d", b.Events, b.Warnings, b.Changes))
			}
			return out, err
		},
		"CatalogKinds": func(ctx context.Context) (out []string, err error) {
			rows, err := s.CatalogKinds(ctx, c)
			for _, k := range rows {
				n := -1
				if k.Count != nil {
					n = *k.Count
				}
				out = append(out, fmt.Sprintf("%s:%s=%d", k.Resource, k.Access, n))
			}
			return out, err
		},
		"CatalogObjects": func(ctx context.Context) (out []string, err error) {
			rows, err := s.CatalogObjects(ctx, c, CatalogFilter{Limit: 100})
			for _, o := range rows {
				out = append(out, o.Resource+"/"+o.Name)
			}
			return out, err
		},
		"CatalogChanges": func(ctx context.Context) (out []string, err error) {
			rows, err := s.CatalogChanges(ctx, c, from, to, 100)
			for _, o := range rows {
				out = append(out, o.Resource+"/"+o.Name)
			}
			slices.Sort(out)
			return out, err
		},
	}
}

func TestScope(t *testing.T) {
	s, ctx := open(t)
	res := func(uid, kind, ns string) normalizer.ResourceObservation {
		o := obs(uid, "1", normalizer.EventTypeCreated, t0)
		o.Kind, o.Namespace, o.DerivedStatus = kind, ns, normalizer.DerivedStatusError
		if kind == "Pod" { // 파드는 격리된 것으로 (Quarantines 도 범위를 따르는지)
			o.StatusJSON = json.RawMessage(`{"meta":{"labels":{"kubescope.io/quarantine":"true"}},"status":{"phase":"Running"}}`)
		}
		return o
	}
	ev := func(uid, kind, ns string) normalizer.RuntimeEvent {
		e := event("e-"+uid, 1, t0)
		e.InvolvedObjectRef = normalizer.ObjectRef{UID: uid, Kind: kind, Namespace: ns, Name: uid}
		return e
	}
	cm := res("cm-a", "ConfigMap", "a")
	cm.EventType, cm.StatusJSON = normalizer.EventTypeUpdated, json.RawMessage(`{"changedKeys":["k"]}`)
	if _, err := s.Write(ctx,
		[]normalizer.RuntimeEvent{ev("pod-a", "Pod", "a"), ev("cm-a", "ConfigMap", "a"), ev("pod-b", "Pod", "b"), ev("node", "Node", ""), ev("other-a", "Widget", "a")},
		[]normalizer.ResourceObservation{res("pod-a", "Pod", "a"), cm, res("pod-b", "Pod", "b"), res("node", "Node", "")},
	); err != nil {
		t.Fatal(err)
	}
	kind := func(r string) flusher.CatalogKind {
		return flusher.CatalogKind{Version: "v1", Resource: r, Kind: r, Namespaced: r != "nodes", Access: "allowed"}
	}
	if err := s.WriteCatalog(ctx, flusher.Catalog{ScanAt: t0, Kinds: []flusher.CatalogKind{kind("pods"), kind("configmaps"), kind("nodes")}, Complete: true}); err != nil {
		t.Fatal(err)
	}
	for r, names := range map[string][]string{"pods": {"a/pod-a", "b/pod-b"}, "configmaps": {"a/cm-a"}, "nodes": {"/node"}} {
		p := &flusher.CatalogPage{Resource: r, Done: true}
		for _, n := range names {
			ns, name, _ := strings.Cut(n, "/")
			p.Items = append(p.Items, flusher.CatalogItem{Namespace: ns, Name: name, UID: name, CreatedAt: t0})
		}
		if err := s.WriteCatalog(ctx, flusher.Catalog{ScanAt: t0, Page: p}); err != nil {
			t.Fatal(err)
		}
	}

	if err := s.WritePodUsage(ctx, "default", []flusher.PodUsage{{UID: "pod-a", At: t0}, {UID: "pod-b", At: t0}, {UID: "cm-a", At: t0}}); err != nil {
		t.Fatal(err)
	}

	grant := func(resource, kind string, all bool, ns ...string) Grant {
		return Grant{Resource: resource, Kind: kind, All: all, Namespaces: ns}
	}
	both := func(v ...string) []string { return v }
	same := func(uids []string, more map[string][]string) map[string][]string {
		out := map[string][]string{}
		for _, name := range []string{"StateAt", "ResourceAt", "History", "Owners", "Changes", "Observations", "RolloutObservations", "ProblemSince", "ProblemObservations"} {
			out[name] = uids
		}
		out["PolicyObservations"] = nil // 이 자료에는 정책이 없다 (범위 조건은 Observations 와 같다)
		out["Quarantines"] = nil
		for _, u := range uids {
			if strings.HasPrefix(u, "pod-") {
				out["Quarantines"] = append(out["Quarantines"], u)
			}
		}
		out["Creations"] = out["Quarantines"] // Pod 는 모두 만들어진 관측으로 들어 있다
		out["Subtree"] = nil
		if slices.Contains(uids, "pod-a") {
			out["Subtree"] = []string{"pod-a"}
		}
		out["ConfigChanges"] = nil
		if slices.Contains(uids, "cm-a") {
			out["ConfigChanges"] = []string{"cm-a"}
		}
		for k, v := range more {
			out[k] = v
		}
		return out
	}
	cases := []struct {
		name   string
		grants []Grant // nil 이면 제한 없음
		want   map[string][]string
	}{
		{"제한 없음 (대조)", nil, same(both("cm-a", "node", "pod-a", "pod-b"), map[string][]string{
			// pod-a·pod-b 는 격리 라벨이 있어 격리 이벤트(Quarantined)가 하나씩 더 있다
			"Events": {"cm-a", "node", "other-a", "pod-a", "pod-a", "pod-b", "pod-b"}, "WarningsByNamespace": {"=1", "a=4", "b=2"},
			"Timeline": {"events=7 warnings=7 changes=4"},
			"PodUsage": {"pod-a", "pod-b"}, "UsagePods": {"pod-a", "pod-b"},
			"CatalogKinds":   {"configmaps:allowed=1", "nodes:allowed=1", "pods:allowed=2"},
			"CatalogObjects": {"configmaps/cm-a", "nodes/node", "pods/pod-a", "pods/pod-b"}, "CatalogChanges": {"configmaps/cm-a", "nodes/node", "pods/pod-a", "pods/pod-b"},
		})},
		// a 의 Pod 와 Event 만: 같은 네임스페이스의 ConfigMap 과 그 Event, 다른 네임스페이스, 클러스터 범위는 안 보인다.
		// 네임스페이스 권한에 빈 이름이 섞여도 클러스터 범위가 열리지 않는다.
		{"a 의 Pod 만", []Grant{grant("pods", "Pod", false, "a"), grant("events", "", false, "a", ""), grant("configmaps", "ConfigMap", false), grant("nodes", "Node", false, ""), {Group: "metrics.k8s.io", Resource: "pods", Namespaces: []string{"a"}}},
			same(both("pod-a"), map[string][]string{
				"Events": {"other-a", "pod-a", "pod-a"}, "WarningsByNamespace": {"a=3"}, "Timeline": {"events=3 warnings=3 changes=1"},
				"PodUsage": {"pod-a"}, "UsagePods": {"pod-a"},
				"CatalogKinds":   {"configmaps:forbidden=-1", "nodes:allowed=0", "pods:allowed=1"},
				"CatalogObjects": {"pods/pod-a"}, "CatalogChanges": {"pods/pod-a"},
			})},
		{"Pod 전체, Event 권한 없음", []Grant{grant("pods", "Pod", true)},
			same(both("pod-a", "pod-b"), map[string][]string{
				"Events": nil, "WarningsByNamespace": nil, "Timeline": {"events=0 warnings=0 changes=2"}, "PodUsage": nil, "UsagePods": nil,
				"CatalogKinds":   {"configmaps:forbidden=-1", "nodes:forbidden=-1", "pods:allowed=2"},
				"CatalogObjects": {"pods/pod-a", "pods/pod-b"}, "CatalogChanges": {"pods/pod-a", "pods/pod-b"},
			})},
		{"권한 없음", []Grant{}, same(nil, map[string][]string{
			"Events": nil, "WarningsByNamespace": nil, "Timeline": nil, "CatalogObjects": nil, "CatalogChanges": nil, "PodUsage": nil, "UsagePods": nil,
			"CatalogKinds": {"configmaps:forbidden=-1", "nodes:forbidden=-1", "pods:forbidden=-1"},
		})},
	}
	for _, c := range cases {
		c.want["Warnings"] = c.want["Events"] // 이유별로 합쳐도 이 자료에서는 Event 하나가 한 줄이다
		cctx := ctx
		if c.grants != nil {
			sc, err := NewScope(c.grants)
			if err != nil {
				t.Fatal(err)
			}
			cctx = WithScope(ctx, sc)
		}
		for name, read := range reads(s) {
			got, err := read(cctx)
			if err != nil {
				t.Fatalf("%s/%s: %v", c.name, name, err)
			}
			slices.Sort(got)
			want, ok := c.want[name]
			if !ok || !slices.Equal(got, want) {
				t.Errorf("%s/%s: %v, 기대 %v", c.name, name, got, want)
			}
		}
	}

	// 조건이 많은 조회에서도 인자 번호가 어긋나지 않는다.
	sc, err := NewScope(cases[1].grants)
	if err != nil {
		t.Fatal(err)
	}
	sctx, ns := WithScope(ctx, sc), "a"
	evs, err := s.Events(sctx, "default", EventFilter{Namespace: &ns, Severities: []string{"WARN"}, Query: "count", From: t0.Add(-time.Hour), To: t0.Add(time.Hour), Limit: 1})
	if err != nil || len(evs) != 1 {
		t.Errorf("조건을 건 Event: %v %v", evs, err)
	}
	chs, err := s.Changes(sctx, "default", ChangeFilter{Namespace: &ns, Kinds: []string{"Pod", "ConfigMap"}, OnlyStatus: true, Limit: 5})
	if err != nil || len(chs) != 1 || chs[0].UID != "pod-a" {
		t.Errorf("조건을 건 변화: %v %v", chs, err)
	}
	probs, err := s.ProblemObservations(sctx, "default", ProblemFilter{Namespace: &ns, UIDs: []string{"pod-a", "pod-b", "cm-a"}, From: t0.Add(-time.Hour), To: t0.Add(time.Hour)})
	if err != nil || len(probs) != 1 || probs[0].UID != "pod-a" {
		t.Errorf("조건을 건 장애 관측: %v %v", probs, err)
	}
	objs, err := s.CatalogObjects(sctx, "default", CatalogFilter{Resource: "pods", Query: "pod", After: &CatalogKey{Resource: "pods"}, Limit: 5})
	if err != nil || len(objs) != 1 {
		t.Errorf("조건을 건 목록: %v %v", objs, err)
	}
	names, err := s.NamespaceNames(ctx, "default")
	slices.Sort(names)
	if err != nil || !slices.Equal(names, []string{"a", "b"}) {
		t.Errorf("네임스페이스: %v %v", names, err)
	}
}

func TestScopeKey(t *testing.T) {
	key := func(g ...Grant) string {
		sc, err := NewScope(g)
		if err != nil {
			t.Fatal(err)
		}
		return sc.Key()
	}
	a, b := Grant{Resource: "pods", Kind: "Pod", Namespaces: []string{"x", "y"}}, Grant{Resource: "nodes", Kind: "Node", All: true}
	a2 := Grant{Resource: "pods", Kind: "Pod", Namespaces: []string{"y", "x"}}
	if key(a, b) != key(b, a2) {
		t.Error("순서만 다른 같은 권한의 키가 다르다")
	}
	if key(a) == key(a, b) || key() == "" || (*Scope)(nil).Key() != "" {
		t.Error("다른 권한의 키가 같다")
	}
}
