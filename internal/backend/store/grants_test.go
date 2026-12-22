package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/rand"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/backend/access"
)

type object struct{ kind, ns, name string }

func (o object) uid() string { return strings.Join([]string{o.kind, o.ns, o.name}, "|") }

func (o object) scope() access.Scope {
	k := KindResources[o.kind]
	return access.Scope{Namespace: o.ns, Group: k.Group, Resource: k.Name, Name: o.name}
}

var objects = []object{
	{"Pod", "a", "x"}, {"Pod", "a", "y"}, {"Pod", "b", "x"}, {"ConfigMap", "a", "x"}, {"ConfigMap", "b", "y"},
	{"Pod", "a", "x-1"}, {"Pod", "b", "x-1"}, {"Pod", "ab", "x_1"}, {"ReplicaSet", "a", "rs"}, {"ReplicaSet", "b", "rs"}, {"Deployment", "b", "x"},
	{"Deployment", "a", "x"}, {"Node", "", "x"}, {"Node", "", "y"}, {"Cluster", "b", "x"},
}

// parents 는 리소스를 만든 컨트롤러다. Pod 는 ReplicaSet 을 거쳐 Deployment 에 이어진다. a/y 의 소유자는 컨트롤러가 아니다.
var parents = map[object]object{
	{"Pod", "a", "x-1"}: {"ReplicaSet", "a", "rs"}, {"ReplicaSet", "a", "rs"}: {"Deployment", "a", "x"},
	{"Pod", "b", "x-1"}: {"ReplicaSet", "b", "rs"}, {"ReplicaSet", "b", "rs"}: {"Deployment", "b", "x"},
	{"Pod", "b", "x"}: {"Cluster", "b", "x"},
}

// can 은 이름으로든, 만든 워크로드로든 허용되는지 본다.
func (o object) can(st *access.State, p access.Permission) bool {
	sc := o.scope()
	if st.Can("u", p, sc) {
		return true
	}
	sc.Name = ""
	for up, ok := parents[o]; ok; up, ok = parents[up] {
		k := KindResources[up.kind]
		sc.Owner = k.Group + "/" + k.Name + "/" + up.name
		if st.Can("u", p, sc) {
			return true
		}
	}
	return false
}

// seedObjects 는 objects 마다 지금의 관측, 최근 Event, 전체 종류의 항목을 넣는다.
func seedObjects(t *testing.T, s *Store, ctx context.Context, at time.Time) {
	t.Helper()
	var evs []normalizer.RuntimeEvent
	var rows []normalizer.ResourceObservation
	pages := map[string]*flusher.CatalogPage{}
	kinds := map[string]flusher.CatalogKind{}
	for _, o := range objects {
		v := obs(o.uid(), "1", normalizer.EventTypeCreated, at)
		v.Kind, v.Namespace, v.Name = o.kind, o.ns, o.name
		v.OwnerReferences = []normalizer.OwnerRef{{APIVersion: "apps/v1", Kind: "Deployment", Name: "x", UID: "other"}} // 컨트롤러가 아니다
		if up, ok := parents[o]; ok {
			version := strings.TrimPrefix(KindResources[up.kind].Group+"/v1", "/")
			v.OwnerReferences = append(v.OwnerReferences, normalizer.OwnerRef{APIVersion: version, Kind: up.kind, Name: up.name, UID: up.uid(), Controller: true})
		}
		if o.kind == "ConfigMap" {
			v.StatusJSON = json.RawMessage(`{"dataKeys":["open","closed"],"binaryDataKeys":["blob"],"changedKeys":["open","closed"],"labels":{"app":"x"}}`)
		}
		rows = append(rows, v)
		e := event("e-"+o.uid(), 1, at)
		e.InvolvedObjectRef = normalizer.ObjectRef{UID: o.uid(), Kind: o.kind, Namespace: o.ns, Name: o.name}
		evs = append(evs, e)
		k := KindResources[o.kind]
		id := k.Group + "/" + k.Name
		if pages[id] == nil {
			pages[id] = &flusher.CatalogPage{Group: k.Group, Resource: k.Name, Columns: []string{"Data"}, Done: true}
			kinds[id] = flusher.CatalogKind{Group: k.Group, Version: "v1", Resource: k.Name, Kind: o.kind, Namespaced: !k.Cluster, Access: "allowed"}
		}
		pages[id].Items = append(pages[id].Items, flusher.CatalogItem{Namespace: o.ns, Name: o.name, UID: o.uid(), CreatedAt: at, Cells: map[string]string{"Data": "3"}})
	}
	odd := event("e-odd", 1, at)
	odd.InvolvedObjectRef = normalizer.ObjectRef{UID: "odd", Kind: "Widget", Namespace: "a", Name: "x"}
	if _, err := s.Write(ctx, append(evs, odd), rows); err != nil {
		t.Fatal(err)
	}
	all := flusher.Catalog{ScanAt: at, Complete: true}
	for _, k := range kinds {
		all.Kinds = append(all.Kinds, k)
	}
	if err := s.WriteCatalog(ctx, all); err != nil {
		t.Fatal(err)
	}
	for _, p := range pages {
		if err := s.WriteCatalog(ctx, flusher.Catalog{ScanAt: at, Page: p}); err != nil {
			t.Fatal(err)
		}
	}
}

func stateOf(grants ...access.Grant) *access.State {
	for i := range grants {
		grants[i].ID, grants[i].User = fmt.Sprint(i), "u"
	}
	return access.NewState(time.Now(), []access.Unit{{ID: "top"}},
		[]access.User{{ID: "u", Unit: "top"}, {ID: "root", Unit: "top", Root: true}}, nil, nil, grants)
}

func scopeFor(t *testing.T, st *access.State, user string) *Scope {
	t.Helper()
	sc, err := NewAccessScope(st, user)
	if err != nil {
		t.Fatal(err)
	}
	return sc
}

// SQL 로 거른 결과가 access 의 판정과 같은지, 무작위 권한으로 비교한다.
func TestGrantsMatchPolicy(t *testing.T) {
	s, ctx := open(t)
	at := time.Now().Add(-10 * time.Second)
	seedObjects(t, s, ctx, at)
	var usage []flusher.PodUsage
	for _, o := range objects {
		usage = append(usage, flusher.PodUsage{UID: o.uid(), CPUMicro: 1, MemoryBytes: 1, At: at})
	}
	if err := s.WritePodUsage(ctx, "default", usage); err != nil {
		t.Fatal(err)
	}
	rnd := rand.New(rand.NewSource(1))
	pick := func(v ...string) string { return v[rnd.Intn(len(v))] }
	perms := []access.Permission{access.ResourceView, access.ResourceHistory, access.ResourceEvents, access.ConfigKeys, access.UserView, access.PodMetrics}
	seen := map[string]int{}
	for round := range 600 {
		var grants []access.Grant
		for range rnd.Intn(4) {
			p := perms[rnd.Intn(len(perms))]
			sc := access.Scope{Namespace: pick("a", "b", "*", "", "a*", "*b"), Group: pick("", "", "*", "apps"), Resource: pick("pods", "nodes", "*", "configmaps", "deployments"), Name: pick("x", "y", "*", "x*", "x-*", "*_1", "*x*")}
			if p == access.ConfigKeys {
				sc.Group, sc.Resource, sc.Key = "", "configmaps", pick("open", "*", "*o*", "b*b")
			} else if rnd.Intn(3) == 0 {
				sc.Name, sc.Owner = "", pick("apps/deployments/x", "apps/replicasets/rs", "postgresql.cnpg.io/clusters/x", "apps/deployments/none", "/nodes/x")
			}
			if p == access.UserView {
				sc = access.Scope{Unit: "top"}
			}
			grants = append(grants, access.Grant{Permission: p, Scope: sc})
		}
		st := stateOf(grants...)
		sctx := WithScope(ctx, scopeFor(t, st, "u"))
		want := func(p access.Permission) (out []string) {
			for _, o := range objects {
				if o.can(st, p) && (p != access.PodMetrics || o.kind == "Pod") {
					out = append(out, o.uid())
				}
			}
			slices.Sort(out)
			return out
		}
		check := func(name string, p access.Permission, got []string) {
			t.Helper()
			slices.Sort(got)
			if w := want(p); !slices.Equal(got, w) {
				t.Fatalf("%d %s: %v, 판정은 %v, 권한 %+v", round, name, got, w, grants)
			}
			seen[name] += len(got)
		}
		now, err := s.StateAt(sctx, "default", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		changes, err := s.Changes(sctx, "default", ChangeFilter{Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		evs, err := s.Events(sctx, "default", EventFilter{Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		objs, err := s.CatalogObjects(sctx, "default", CatalogFilter{Limit: 100})
		if err != nil {
			t.Fatal(err)
		}
		var a, b, c, d []string
		for _, r := range now {
			a = append(a, r.UID)
			for _, key := range []string{"open", "closed", "blob"} {
				sc := object{r.Kind, r.Namespace, r.Name}.scope()
				sc.Key = key
				if shown := strings.Contains(string(r.StatusJSON), `"`+key+`"`); r.Kind == "ConfigMap" && shown != st.Can("u", access.ConfigKeys, sc) {
					t.Fatalf("%d %s 의 키 %s 가 보이는지: %v, 권한 %+v", round, r.UID, key, shown, grants)
				}
			}
		}
		for _, r := range changes {
			b = append(b, r.UID)
		}
		odd := false
		for _, r := range evs {
			if r.UID == "odd" {
				odd = true
			} else {
				c = append(c, r.UID)
			}
		}
		for _, r := range objs {
			d = append(d, r.UID)
		}
		check("사용량", access.PodMetrics, usageUIDs(t, s, sctx, UsageFilter{Alive: true}))
		check("지금 상태", access.ResourceView, a)
		check("변화", access.ResourceHistory, b)
		check("Event", access.ResourceEvents, c)
		check("전체 종류", access.ResourceView, d)
		// API 그룹을 모르는 종류의 Event 는 모든 종류의 권한으로만 보인다.
		if w := st.Can("u", access.ResourceEvents, access.Scope{Namespace: "a", Group: "모르는 그룹", Resource: "모르는 종류", Name: "x"}); odd != w {
			t.Fatalf("%d 모르는 종류의 Event: %v, 기대 %v, 권한 %+v", round, odd, w, grants)
		}
		for _, o := range objects {
			if got := scopeFor(t, st, "u").Sees(View, o.kind, o.ns, o.name); got != st.Can("u", access.ResourceView, o.scope()) {
				t.Fatalf("%d Sees(%s): %v, 권한 %+v", round, o.uid(), got, grants)
			}
		}
	}
	for _, name := range []string{"지금 상태", "변화", "Event", "전체 종류", "사용량"} {
		if seen[name] < 50 {
			t.Errorf("%s: 보인 것이 %d개뿐이라 비교가 되지 않았다", name, seen[name])
		}
	}
}

// 모든 권한을 받아도 RBAC 은 최고 관리자만 본다. 지금 상태, 이력, Event, 전체 종류 어디로도 새지 않는다.
func TestRBACIsRootOnly(t *testing.T) {
	s, ctx := open(t)
	before := objects
	t.Cleanup(func() { objects = before })
	objects = []object{{"Pod", "a", "x"}, {"Role", "a", "x"}, {"RoleBinding", "a", "x"}, {"ClusterRole", "", "x"}, {"ClusterRoleBinding", "", "x"}}
	seedObjects(t, s, ctx, time.Now().Add(-10*time.Minute))
	grants := everything()
	for _, kind := range RBACKinds { // 그 종류를 콕 집어 준 권한
		k := KindResources[kind]
		for _, ns := range []string{access.Any, ""} {
			grants = append(grants, access.Grant{Permission: access.ResourceHistory, Scope: access.Scope{Namespace: ns, Group: k.Group, Resource: k.Name, Name: access.Any}})
		}
	}
	st := stateOf(grants...)
	user, root := scopeFor(t, st, "u"), scopeFor(t, st, "root")
	if user.Key() == root.Key() {
		t.Error("최고 관리자와 캐시를 같이 쓴다")
	}
	isRBAC := func(uid string) bool {
		kind, _, _ := strings.Cut(uid, "|")
		return slices.Contains(RBACKinds, kind)
	}
	const c = "default"
	now := time.Now()
	from, to := now.Add(-time.Hour), now.Add(time.Minute)
	var uids []string
	for _, o := range objects[1:] {
		uids = append(uids, o.uid())
	}
	for name, read := range map[string]func(context.Context) ([]string, error){
		"StateAt": func(ctx context.Context) (out []string, err error) {
			rows, err := s.StateAt(ctx, c, now)
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"과거의 StateAt": func(ctx context.Context) (out []string, err error) {
			rows, err := s.StateAt(ctx, c, now.Add(-5*time.Minute))
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
		"ResourceAt": func(ctx context.Context) (out []string, err error) {
			for _, uid := range uids {
				if _, err := s.ResourceAt(ctx, c, uid, now); err == nil {
					out = append(out, uid)
				} else if !errors.Is(err, ErrNotFound) {
					return nil, err
				}
			}
			return out, nil
		},
		"History": func(ctx context.Context) (out []string, err error) {
			for _, uid := range uids {
				rows, err := s.History(ctx, c, uid, now, 10)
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
		"CatalogKinds": func(ctx context.Context) (out []string, err error) {
			rows, err := s.CatalogKinds(ctx, c)
			for _, k := range rows {
				if k.Count != nil {
					out = append(out, k.Kind+"|")
				}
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
		"Observations": func(ctx context.Context) (out []string, err error) {
			rows, err := s.Observations(ctx, c, nil, from, to, 100)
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
		"CatalogObjects": func(ctx context.Context) (out []string, err error) {
			rows, err := s.CatalogObjects(ctx, c, CatalogFilter{Limit: 100})
			for _, r := range rows {
				out = append(out, r.UID)
			}
			return out, err
		},
	} {
		for who, sc := range map[string]*Scope{"u": user, "root": root} {
			got, err := read(WithScope(ctx, sc))
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			seen := map[string]bool{}
			for _, v := range got {
				if isRBAC(v) {
					seen[v] = true
				}
			}
			want := len(RBACKinds)
			if who == "u" {
				want = 0
			}
			if len(seen) != want {
				t.Errorf("%s: %s 에게 RBAC %d개, 기대 %d개", name, who, len(seen), want)
			}
		}
	}
	count := func(sc *Scope) (events, changes int) {
		rows, err := s.Timeline(WithScope(ctx, sc), c, nil, from, to, 1)
		if err != nil {
			t.Fatal(err)
		}
		for _, b := range rows {
			events, changes = events+b.Events, changes+b.Changes
		}
		return events, changes
	}
	ue, uc := count(user)
	re, rc := count(root)
	if re-ue != len(RBACKinds) || rc-uc != len(RBACKinds) {
		t.Errorf("타임라인의 개수: 사용자 %d %d, 최고 관리자 %d %d", ue, uc, re, rc)
	}
	for _, kind := range RBACKinds {
		k := KindResources[kind]
		res := k.Group + "/" + k.Name
		for _, a := range []Action{View, History, Events} {
			if user.Sees(a, kind, "a", "x") || user.SeesAll(a, kind) || !root.SeesAll(a, kind) {
				t.Errorf("%s %d: 판정이 다르다", kind, a)
			}
		}
		if user.filters[1].partial(res) || !root.filters[0].partial(res) {
			t.Errorf("%s: 전체 종류의 판정이 다르다", res)
		}
	}
}

func TestGrantScopeReads(t *testing.T) {
	s, ctx := open(t)
	recent, old := time.Now().Add(-10*time.Second), time.Now().Add(-time.Hour)
	seedObjects(t, s, ctx, recent)
	gone := obs("gone", "1", normalizer.EventTypeCreated, old)
	gone.Kind, gone.Namespace, gone.Name = "Pod", "a", "gone"
	del := gone
	del.IdempotencyKey, del.EventType, del.ObservedAt, del.ResourceVersion = "gone/2", normalizer.EventTypeDeleted, recent, "2"
	if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{gone, del}); err != nil {
		t.Fatal(err)
	}
	pods := access.Scope{Namespace: "a", Resource: "pods", Name: "*"}
	viewer := scopeFor(t, stateOf(access.Grant{Permission: access.ResourceView, Scope: pods}), "u")
	historian := scopeFor(t, stateOf(access.Grant{Permission: access.ResourceHistory, Scope: pods}), "u")
	for _, c := range []struct {
		name    string
		scope   *Scope
		past    int
		deleted bool
		history int
	}{{"보기만", viewer, 0, false, 0}, {"이력까지", historian, 1, true, 2}} {
		sctx := WithScope(ctx, c.scope)
		past, err := s.StateAt(sctx, "default", time.Now().Add(-30*time.Minute))
		if err != nil || len(past) != c.past {
			t.Errorf("%s: 과거 상태 %d개, 기대 %d, %v", c.name, len(past), c.past, err)
		}
		if _, err := s.ResourceAt(sctx, "default", "gone", time.Now()); (err == nil) != c.deleted {
			t.Errorf("%s: 지워진 리소스 %v", c.name, err)
		}
		if _, err := s.ResourceAt(sctx, "default", object{"Pod", "a", "x"}.uid(), time.Now()); err != nil {
			t.Errorf("%s: 지금 있는 리소스 %v", c.name, err)
		}
		h, err := s.History(sctx, "default", "gone", time.Now(), 10)
		if err != nil || len(h) != c.history {
			t.Errorf("%s: 이력 %d개, 기대 %d, %v", c.name, len(h), c.history, err)
		}
	}

	// 키 하나의 권한: 상세, 관측 기록, 전체 종류 어디에도 다른 키와 키의 수가 나오지 않는다.
	cm := access.Scope{Namespace: "a", Resource: "configmaps", Name: "x"}
	one := cm
	one.Key = "open"
	keyCtx := WithScope(ctx, scopeFor(t, stateOf(access.Grant{Permission: access.ConfigKeys, Scope: one}, access.Grant{Permission: access.ResourceHistory, Scope: cm}), "u"))
	r, err := s.ResourceAt(keyCtx, "default", object{"ConfigMap", "a", "x"}.uid(), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	seen, err := s.Observations(keyCtx, "default", nil, old, time.Now(), 10)
	if err != nil || len(seen) != 1 {
		t.Fatalf("관측 %d개 %v", len(seen), err)
	}
	for _, raw := range []json.RawMessage{r.StatusJSON, seen[0].StatusJSON} {
		if v := string(raw); strings.Contains(v, "closed") || strings.Contains(v, "blob") || !strings.Contains(v, `"open"`) ||
			!strings.Contains(v, `"keysHidden":true`) || !strings.Contains(v, `"app"`) {
			t.Errorf("키를 거른 결과: %s", v)
		}
	}
	objs, err := s.CatalogObjects(keyCtx, "default", CatalogFilter{Resource: "configmaps", Limit: 10})
	if err != nil || len(objs) != 1 || objs[0].Cells["Data"] != "" {
		t.Errorf("전체 종류에 키의 수가 나왔다: %+v %v", objs, err)
	}

	// 최고 관리자는 제한이 없을 때와 같은 것을 본다.
	rootCtx := WithScope(ctx, scopeFor(t, stateOf(), "root"))
	for name, read := range reads(s) {
		a, err1 := read(ctx)
		b, err2 := read(rootCtx)
		slices.Sort(a)
		slices.Sort(b)
		if err1 != nil || err2 != nil || !slices.Equal(a, b) {
			t.Errorf("%s: 제한 없음 %v %v, root %v %v", name, a, err1, b, err2)
		}
	}
	r, err = s.ResourceAt(rootCtx, "default", object{"ConfigMap", "a", "x"}.uid(), time.Now())
	if err != nil || strings.Contains(string(r.StatusJSON), "keysHidden") || !strings.Contains(string(r.StatusJSON), "blob") {
		t.Errorf("root 에게 키가 숨겨졌다: %s %v", r.StatusJSON, err)
	}

	// 두 범위를 함께 쓰면 둘 다 허용한 것만, 조건이 없으면 아무것도 보이지 않는다.
	kube, err := NewScope([]Grant{{Resource: "pods", Kind: "Pod", Namespaces: []string{"b"}}, {Resource: "configmaps", Kind: "ConfigMap", All: true}})
	if err != nil {
		t.Fatal(err)
	}
	podsAnywhere := scopeFor(t, stateOf(access.Grant{Permission: access.ResourceView, Scope: access.Scope{Namespace: "*", Resource: "pods", Name: "*"}}), "u")
	for _, c := range []struct {
		name  string
		scope *Scope
		want  int
	}{{"KubeScope 만", podsAnywhere, 6}, {"쿠버네티스만", kube, 4}, {"둘 다", Intersect(podsAnywhere, kube), 2}, {"조건 없음", &Scope{}, 0}} {
		rows, err := s.StateAt(WithScope(ctx, c.scope), "default", time.Now())
		if err != nil || len(rows) != c.want {
			t.Errorf("%s: %d개, 기대 %d, %v", c.name, len(rows), c.want, err)
		}
	}
	if Intersect(kube, nil) != nil || Intersect(nil, kube) != nil || (&Scope{}).Sees(View, "Pod", "a", "x") || (&Scope{}).SeesAll(View) {
		t.Error("범위를 모르는데 열렸다")
	}
}

func TestAccessScopeKey(t *testing.T) {
	g := func(p access.Permission, name string) access.Grant {
		return access.Grant{Permission: p, Scope: access.Scope{Namespace: "a", Resource: "pods", Name: name}}
	}
	key := func(grants ...access.Grant) string { return scopeFor(t, stateOf(grants...), "u").Key() }
	x, y := g(access.ResourceView, "x"), g(access.ResourceView, "y")
	if key(x, y) != key(y, x) || key(x, x) != key(x) {
		t.Error("같은 범위의 키가 다르다")
	}
	if key(x) == key(y) || key(x) == key(g(access.ResourceHistory, "x")) || key(x) == key() || key() == "" {
		t.Error("다른 범위의 키가 같다")
	}
	all := scopeFor(t, stateOf(access.Grant{Permission: access.ResourceView, Scope: access.Scope{Namespace: "*", Group: "*", Resource: "*", Name: "*"}}), "u")
	if !all.SeesAll(View, "Pod") || all.SeesAll(History, "Pod") || all.SeesAll(View, "Node") || all.SeesAll(View, "없는 종류") {
		t.Error("전체를 볼 수 있는지 잘못 판단했다")
	}
}

// 워크로드로 준 권한은 Pod 가 바뀌어도 이어지고, 컨트롤러가 없어지면 사라진다.
func TestOwnerGrantFollowsWorkload(t *testing.T) {
	s, ctx := open(t)
	at := time.Now().Add(-10 * time.Second)
	ref := func(kind, name, uid string) []normalizer.OwnerRef {
		return []normalizer.OwnerRef{{APIVersion: "apps/v1", Kind: kind, Name: name, UID: uid, Controller: true}}
	}
	put := func(kind, uid, rv string, et normalizer.EventType, at time.Time, refs []normalizer.OwnerRef) {
		t.Helper()
		v := obs(uid, rv, et, at)
		v.Kind, v.Namespace, v.Name, v.OwnerReferences = kind, "a", uid, refs
		if _, err := s.Write(ctx, nil, []normalizer.ResourceObservation{v}); err != nil {
			t.Fatal(err)
		}
	}
	sc := access.Scope{Namespace: "a", Resource: "pods", Owner: "apps/deployments/web"}
	sctx := WithScope(ctx, scopeFor(t, stateOf(access.Grant{Permission: access.ResourceHistory, Scope: sc}), "u"))
	check := func(name string, want ...string) {
		t.Helper()
		rows, err := s.StateAt(sctx, "default", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		got := []string{}
		for _, r := range rows {
			got = append(got, r.UID)
		}
		slices.Sort(got)
		if !slices.Equal(got, want) {
			t.Errorf("%s: %v, 기대 %v", name, got, want)
		}
	}
	// Pod 가 ReplicaSet 보다 먼저 들어와도 된다.
	put("Pod", "web-1", "1", normalizer.EventTypeCreated, at, ref("ReplicaSet", "web-rs", "rs1"))
	check("ReplicaSet 을 아직 모른다")
	put("ReplicaSet", "rs1", "1", normalizer.EventTypeCreated, at, ref("Deployment", "web", "d1"))
	put("ReplicaSet", "rs9", "1", normalizer.EventTypeCreated, at, ref("Deployment", "web-admin", "d9"))
	put("Pod", "web-admin-1", "1", normalizer.EventTypeCreated, at, ref("ReplicaSet", "web-admin-rs", "rs9"))
	check("이름이 비슷한 워크로드는 빠진다", "web-1")
	put("ReplicaSet", "rs2", "1", normalizer.EventTypeCreated, at, ref("Deployment", "web", "d2"))
	put("Pod", "web-2", "1", normalizer.EventTypeCreated, at, ref("ReplicaSet", "web-rs2", "rs2"))
	check("새 버전, 다시 만든 Deployment", "web-1", "web-2")
	put("Pod", "web-1", "2", normalizer.EventTypeDeleted, at.Add(time.Second), nil)
	if _, err := s.ResourceAt(sctx, "default", "web-1", time.Now()); err != nil {
		t.Errorf("지워진 Pod 의 기록: %v", err)
	}
	put("Pod", "web-2", "2", normalizer.EventTypeUpdated, at.Add(time.Second), nil)
	check("컨트롤러에서 떨어져 나왔다")
	put("Pod", "web-2", "1b", normalizer.EventTypeUpdated, at, ref("ReplicaSet", "web-rs2", "rs2"))
	check("늦게 온 예전 관측은 되살리지 않는다")

	// 트리거가 없던 때의 관측도 스키마를 적용하면 채워진다.
	var before, after string
	const dump = `select string_agg(uid || owner_uid || owner_group || owner_kind || owner_name, ',' order by uid) from resource_owner`
	if err := s.pool.QueryRow(ctx, dump).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if _, err := s.pool.Exec(ctx, `delete from resource_owner`); err != nil {
		t.Fatal(err)
	}
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if err := s.pool.QueryRow(ctx, dump).Scan(&after); err != nil || before != after {
		t.Errorf("다시 채운 값이 다르다 (%v)\n%s\n%s", err, before, after)
	}
	objs, err := s.CatalogObjects(ctx, "default", CatalogFilter{Resource: "pods", Owner: "apps/deployments/web", Limit: 5})
	if err != nil || len(objs) != 0 { // 목록에 넣은 것이 없다. SQL 이 맞는지만 본다.
		t.Errorf("워크로드로 찾기: %v %v", objs, err)
	}
}

// 값을 보려 한 것은 키 이름까지 남고, 종류로 찾을 수 있다.
func TestAuditConfigRead(t *testing.T) {
	s, ctx := open(t)
	who := Actor{ID: "u1", Name: "사용자"}
	for _, reason := range []string{"", "kubernetes_forbidden"} {
		if err := s.AuditConfigRead(ctx, who, "shop", "conf", "app.yaml", reason); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.Audit(ctx, AuditFilter{Type: "config", Limit: 10})
	if err != nil || len(got) != 2 || got[0].Outcome != "denied" || got[0].Reason != "kubernetes_forbidden" || got[1].Outcome != "allowed" ||
		got[1].Target != "shop/conf" || !strings.Contains(string(got[1].Detail), `"app.yaml"`) {
		t.Fatalf("감사 기록: %+v %v", got, err)
	}
}

// live 의 DB 계정은 배포 파일의 권한만으로 동작하고, 그 밖의 것은 할 수 없다.
// connectAs 는 배포에 쓰는 SQL 그대로 DB 계정을 만들어 그 계정으로 연결한다.
func connectAs(t *testing.T, s *Store, ctx context.Context, role, sqlFile, manifestFile string) *Store {
	t.Helper()
	grants, err := os.ReadFile(sqlFile)
	if err != nil {
		t.Fatal(err)
	}
	// Job 이 실행하는 것도 같은 내용이어야 한다.
	manifest, err := os.ReadFile(manifestFile)
	if err != nil {
		t.Fatal(err)
	}
	if indented := "    " + strings.ReplaceAll(strings.TrimSpace(string(grants)), "\n", "\n    ") + "\n"; !strings.Contains(string(manifest), indented) {
		t.Errorf("%s 의 ConfigMap 이 %s 와 다르다", manifestFile, sqlFile)
	}
	var schema string
	if err := s.pool.QueryRow(ctx, "select current_schema()").Scan(&schema); err != nil {
		t.Fatal(err)
	}
	// 시험마다 다른 이름을 써서, 다른 시험이 같은 DB 에서 돌아도 부딪치지 않게 한다.
	name := role + "_" + schema
	for _, q := range []string{
		"create role " + name + " login password 'test'",
		"grant usage on schema " + schema + " to " + name,
		strings.ReplaceAll(string(grants), role, name),
	} {
		if _, err := s.pool.Exec(ctx, q); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	t.Cleanup(func() {
		_, _ = s.pool.Exec(context.Background(), "drop owned by "+name)
		_, _ = s.pool.Exec(context.Background(), "drop role "+name)
	})
	u, err := url.Parse(os.Getenv("KUBESCOPE_TEST_DSN"))
	if err != nil {
		t.Fatal(err)
	}
	u.User = url.UserPassword(name, "test")
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	l, err := Connect(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(l.Close)
	return l
}

// refused 는 이 계정으로 할 수 없어야 하는 것들이다.
func refused(t *testing.T, ctx context.Context, l *Store, queries ...string) {
	t.Helper()
	for _, q := range queries {
		var pg *pgconn.PgError
		if _, err := l.pool.Exec(ctx, q); !errors.As(err, &pg) || pg.Code != "42501" {
			t.Errorf("권한 없이 했다: %s: %v", q, err)
		}
	}
}

func TestLiveRole(t *testing.T) {
	s, ctx := open(t)
	l := connectAs(t, s, ctx, "kubescope_live", "../../../deploy/kubescope-live/db-role.sql", "../../../deploy/base/live.yaml")

	if _, err := l.GetSession(ctx, []byte("x"), time.Now()); !errors.Is(err, ErrNotFound) {
		t.Errorf("세션 조회: %v", err)
	}
	for _, issuer := range []string{LocalIssuer, "https://idp.example.com"} {
		if _, err := l.ActorFor(ctx, issuer, "x"); !errors.Is(err, ErrNotFound) {
			t.Errorf("사용자 조회 %s: %v", issuer, err)
		}
	}
	if _, err := l.LoadAccess(ctx); err != nil {
		t.Errorf("권한 조회: %v", err)
	}
	if err := l.AuditConfigRead(ctx, Actor{ID: "u1", Name: "u"}, "shop", "conf", "k", ""); err != nil {
		t.Errorf("감사 기록: %v", err)
	}
	if err := l.AuditLogRead(ctx, Actor{ID: "u1", Name: "u"}, "shop", "web-1", "p1", "app", false, false, ""); err != nil {
		t.Errorf("로그 감사 기록: %v", err)
	}
	if err := l.AuditYAMLRead(ctx, Actor{ID: "u1", Name: "u"}, "Pod", "shop", "web-1", "p1", ""); err != nil {
		t.Errorf("YAML 감사 기록: %v", err)
	}
	if err := l.AuditConfigEdit(ctx, Actor{ID: "u1", Name: "u"}, "shop", "conf", "k", false, ChangeStarted, ""); err != nil {
		t.Errorf("수정 감사 기록: %v", err)
	}
	if err := l.AuditChange(ctx, Actor{ID: "u1", Name: "u"}, WorkloadChange{Action: "restart", Kind: "Deployment", Namespace: "shop", Name: "web", UID: "d1", Phase: ChangeStarted}); err != nil {
		t.Errorf("변경 감사 기록: %v", err)
	}
	if _, err := l.OwnerScopes(ctx, "default", "x"); err != nil {
		t.Errorf("워크로드 조회: %v", err)
	}
	refused(t, ctx, l,
		"delete from resource_owner", "select * from access_password", "select hash from access_password", "update access_password set login = ''", "select * from audit_log", "delete from audit_log", "update audit_log set actor = ''",
		"insert into auth_session (id_hash) values ('x')", "delete from auth_session", "update access_user set root = true",
		"insert into access_grant (permission) values ('x')", "select * from resource_observation", "select * from cluster_binding", "create table x (a int)")
}

func TestBinderRole(t *testing.T) {
	s, ctx := open(t)
	l := connectAs(t, s, ctx, "kubescope_binder", "../../../deploy/kubescope-access/db-role.sql", "../../../deploy/base/binder.yaml")
	if _, err := l.LoadAccess(ctx); err != nil {
		t.Errorf("권한 조회: %v", err)
	}
	a, b := access.Binding{User: "u1", Namespace: "shop", Role: "r"}, access.Binding{User: "u2", Namespace: "shop", Role: "r"}
	start := time.Now().Add(-time.Minute)
	for _, states := range []map[access.Binding]string{{a: BindingApplied, b: BindingDenied}, {a: BindingMissing}, {}} {
		if err := l.SaveBindings(ctx, states); err != nil {
			t.Fatal(err)
		}
		if got, err := s.BindingStates(ctx, start); err != nil || !maps.Equal(got, states) {
			t.Errorf("%v, 기대 %v, %v", got, states, err)
		}
	}
	if err := l.SaveBindings(ctx, map[access.Binding]string{a: BindingApplied}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.BindingStates(ctx, time.Now().Add(time.Minute)); err != nil || len(got) != 0 {
		t.Errorf("오래된 상태를 줬다: %v %v", got, err)
	}
	// 관리기의 계정으로 결과를 남기고, 실패해도 마지막 성공은 그대로다.
	status := func() BinderStatus {
		t.Helper()
		v, err := s.BinderStatus(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	if v := status(); v.TriedAt != nil || v.OKAt != nil || v.Stopped || v.Applied != 1 {
		t.Errorf("기록이 없을 때: %+v", v)
	}
	for _, c := range []struct {
		problem   string
		unrevoked int
	}{{SyncRead, 0}, {"", 0}, {SyncRevoke, 2}} {
		before := status()
		if err := l.SaveSync(ctx, c.problem, c.unrevoked); err != nil {
			t.Fatal(err)
		}
		v := status()
		if v.TriedAt == nil || v.Stopped || v.Problem != c.problem || v.Unrevoked != c.unrevoked {
			t.Errorf("%q: %+v", c.problem, v)
		}
		switch {
		case c.problem == "" && (v.OKAt == nil || !v.OKAt.Equal(*v.TriedAt)):
			t.Errorf("성공한 시각: %+v", v)
		case c.problem != "" && (before.OKAt == nil) != (v.OKAt == nil), c.problem != "" && v.OKAt != nil && !v.OKAt.Equal(*before.OKAt):
			t.Errorf("%q: 실패했는데 성공한 시각이 바뀌었다: %+v", c.problem, v)
		}
	}
	if err := l.SaveBindings(ctx, map[access.Binding]string{a: BindingApplied, b: BindingDenied}); err != nil {
		t.Fatal(err)
	}
	if v := status(); v.Applied != 1 || v.Failed != 1 {
		t.Errorf("바인딩 수: %+v", v)
	}
	for _, q := range []string{"update binder_status set tried_at = now() - interval '3 minutes'", "update cluster_binding set checked_at = now() - interval '3 minutes'"} {
		if _, err := s.pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if v := status(); !v.Stopped || v.Applied != 0 || v.Failed != 0 {
		t.Errorf("멈췄을 때: %+v", v)
	}
	refused(t, ctx, l,
		"delete from binder_status", "select * from auth_session", "select * from access_password", "select * from access_identity", "select * from access_invite",
		"select * from audit_log", "insert into audit_log (actor) values ('x')", "select * from resource_observation",
		"update access_user set root = true", "delete from access_grant", "insert into access_grant (permission) values ('x')",
		"insert into access_member values (gen_random_uuid(), gen_random_uuid())", "truncate cluster_binding", "create table x (a int)")
}

func TestOwnerScopes(t *testing.T) {
	s, ctx := open(t)
	// 관측마다 컨트롤러를 넣는다. Pod → ReplicaSet → Deployment 로 이어진다. loop 는 서로를 소유자로 가리킨다.
	for _, v := range []struct{ cluster, uid, refs string }{
		{"default", "pod", `[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"web-x","uid":"rs","controller":true}]`},
		{"default", "rs", `[{"apiVersion":"apps/v1","kind":"Deployment","name":"web","uid":"dep","controller":true}]`},
		{"default", "dep", `[]`},
		{"default", "node-pod", `[{"apiVersion":"v1","kind":"Node","name":"n1","uid":"n1","controller":true}]`},
		{"default", "fake", `[{"apiVersion":"example.com/v1","kind":"Deployment","name":"web","uid":"d2","controller":true}]`},
		{"default", "not-controller", `[{"apiVersion":"apps/v1","kind":"Deployment","name":"web","uid":"dep"}]`},
		{"default", "loop-a", `[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"b","uid":"loop-b","controller":true}]`},
		{"default", "loop-b", `[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"a","uid":"loop-a","controller":true}]`},
	} {
		if _, err := s.pool.Exec(ctx, `insert into resource_owner select $1, $2, o.*, now() from resource_owner_of($3::jsonb) o`, v.cluster, v.uid, v.refs); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		cluster, uid string
		want         []string
	}{
		{"default", "pod", []string{"apps/deployments/web", "apps/replicasets/web-x"}},
		{"default", "rs", []string{"apps/deployments/web"}},
		{"default", "dep", nil}, {"default", "node-pod", nil}, {"default", "fake", nil}, {"default", "not-controller", nil},
		{"default", "loop-a", []string{"apps/replicasets/a", "apps/replicasets/b"}},
		{"default", "none", nil}, {"default", "", nil}, {"other", "pod", nil},
	} {
		got, err := s.OwnerScopes(ctx, c.cluster, c.uid)
		slices.Sort(got)
		if err != nil || !slices.Equal(got, c.want) {
			t.Errorf("%s/%s: %v, 기대 %v, %v", c.cluster, c.uid, got, c.want, err)
		}
	}
}

// 백엔드는 슈퍼유저가 아닌 계정으로, 넘겨받은 표에 스키마를 다시 적용하고 기록한다.
func TestAppRole(t *testing.T) {
	s, ctx := open(t)
	if _, err := s.Write(ctx, []normalizer.RuntimeEvent{event("e1", 1, t0)}, []normalizer.ResourceObservation{obs("p1", "1", normalizer.EventTypeCreated, t0)}); err != nil {
		t.Fatal(err)
	}
	l := connectAs(t, s, ctx, "kubescope_app", "../../../deploy/kubescope-backend/db-role.sql", "../../../deploy/base/backend.yaml")
	for range 2 {
		if err := l.Migrate(ctx); err != nil {
			t.Fatalf("일반 계정으로 스키마 적용: %v", err)
		}
	}
	var others int
	if err := s.pool.QueryRow(ctx, `select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = current_schema() and c.relkind in ('r', 'p', 'v', 'm', 'S') and c.relowner::regrole::text not like 'kubescope_app%'`).Scan(&others); err != nil || others != 0 {
		t.Errorf("넘겨받지 못한 표 %d개: %v", others, err)
	}
	n, err := l.Write(ctx, []normalizer.RuntimeEvent{event("e2", 1, t0)}, []normalizer.ResourceObservation{obs("p1", "2", normalizer.EventTypeUpdated, t0.Add(time.Second))})
	if err != nil || n.Events != 1 || n.Observations != 1 {
		t.Errorf("기록: %+v %v", n, err)
	}
	if got := count(t, l, ctx, "resource_owner"); got != 1 {
		t.Errorf("소유자 트리거: %d", got)
	}
	if _, err := l.Purge(ctx, t0.Add(time.Hour)); err != nil {
		t.Errorf("오래된 기록 지우기: %v", err)
	}
	// 앞으로 스키마에 더하는 표도 만들 수 있다.
	if _, err := l.pool.Exec(ctx, "create table app_role_new (id int)"); err != nil {
		t.Errorf("새 표: %v", err)
	}
	// 넘겨받은 뒤에도 다른 계정의 권한을 줄 수 있다 (슈퍼유저가 준다).
	connectAs(t, s, ctx, "kubescope_live", "../../../deploy/kubescope-live/db-role.sql", "../../../deploy/base/live.yaml")
	refused(t, ctx, l, "create role x", "create database x", "select * from pg_authid", "alter role current_user superuser", "create schema x")
}

// 터미널 이상 판단은 감사 기록에 남고, 최근 것을 (네임스페이스, Pod, 사용자, 단계) 별로 센다.
func TestTerminalFlagged(t *testing.T) {
	s, ctx := open(t)
	who := Actor{ID: "u1", Name: "사용자", Login: "kim"}
	for _, lv := range []string{"anomalous", "critical", "anomalous"} {
		if err := s.AuditTerminalFlag(ctx, who, TerminalFlag{Namespace: "shop", Name: "web-1", UID: "p1", Container: "app", Session: "s1",
			Level: lv, Score: 0.55, Command: "kill -9 1", Reasons: []string{"다른 프로세스에 시그널을 보냄 (kill) (kill)"}}); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.TerminalFlagged(ctx, time.Now().Add(-time.Minute))
	if err != nil || len(got) != 2 {
		t.Fatalf("%+v %v", got, err)
	}
	for _, c := range got {
		if c.Namespace != "shop" || c.Pod != "web-1" || c.User != "kim" || (c.Level == "anomalous") != (c.Count == 2) {
			t.Fatalf("%+v", c)
		}
	}
	if got, _ := s.TerminalFlagged(ctx, time.Now().Add(time.Minute)); len(got) != 0 {
		t.Fatalf("창 밖: %+v", got)
	}
	// 감사 기록 화면의 "변경" 묶음과 터미널 세션 묶음에 들어간다
	rows, err := s.Audit(ctx, AuditFilter{Session: "s1", Limit: 10})
	if err != nil || len(rows) != 3 || rows[0].Action != "pod.exec.flagged" || !strings.Contains(string(rows[0].Detail), `"kill -9 1"`) {
		t.Fatalf("%+v %v", rows, err)
	}
}

// 터미널에서 친 명령은 파드 uid 와 구간으로 다시 읽힌다 (보안 도구 없이 격리 경과에 넣는 기본 출처).
func TestTerminalCommands(t *testing.T) {
	s, ctx := open(t)
	who := Actor{ID: "u1", Name: "사용자", Login: "kim"}
	for _, c := range []struct{ uid, line string }{{"p1", "id"}, {"p2", "ls"}, {"p1", "cat /etc/shadow"}} {
		if err := s.AuditCommand(ctx, who, "shop", "web-1", c.uid, "app", "s1", c.line, false, false); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	got, err := s.TerminalCommands(ctx, "p1", now.Add(-time.Minute), now.Add(time.Minute), 10)
	if err != nil || len(got) != 2 || got[0].Command != "id" || got[1].Command != "cat /etc/shadow" || got[0].User != "kim" || got[0].Container != "app" || got[0].Session != "s1" {
		t.Fatalf("%+v %v", got, err)
	}
	if got, _ := s.TerminalCommands(ctx, "p1", now.Add(time.Minute), now.Add(2*time.Minute), 10); len(got) != 0 {
		t.Fatalf("창 밖: %+v", got)
	}
	if got, _ := s.TerminalCommands(ctx, "p1", now.Add(-time.Minute), now.Add(time.Minute), 1); len(got) != 1 {
		t.Fatalf("상한: %+v", got)
	}
}

// KubeScope 에서 끝까지 해낸 변경만 장애 근거의 "누가" 로 읽힌다. 미리 보기, 시작만 한 것, 거부된 것은 빠진다.
func TestChangeActors(t *testing.T) {
	s, ctx := open(t)
	who := Actor{ID: "u1", Name: "김운영", Login: "kim"}
	for _, c := range []WorkloadChange{
		{Action: "edit", Kind: "Deployment", Namespace: "shop", Name: "web", UID: "d1", Phase: ChangeStarted},
		{Action: "edit", Kind: "Deployment", Namespace: "shop", Name: "web", UID: "d1", Phase: ChangeDone},
		{Action: "edit", Kind: "Deployment", Namespace: "shop", Name: "web", UID: "d1", Phase: ChangeDone, Preview: true},
		{Action: "scale", Kind: "Deployment", Namespace: "shop", Name: "web", UID: "d1", Phase: ChangeDenied},
		{Action: "restart", Kind: "Deployment", Namespace: "shop", Name: "api", UID: "d2", Phase: ChangeDone},
	} {
		if err := s.AuditChange(ctx, who, c); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.AuditConfigEdit(ctx, who, "shop", "web-config", "DB_HOST", false, ChangeDone, ""); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	got, err := s.ChangeActors(ctx, []string{"d1"}, []string{"shop/web-config"}, now.Add(-time.Minute), now.Add(time.Minute))
	if err != nil || len(got) != 2 || got[0].Action != "resource.patch" || got[0].Login != "kim" || got[0].UID != "d1" || got[1].Action != "configmap.value.edit" || got[1].Key != "DB_HOST" {
		t.Fatalf("%+v %v", got, err)
	}
	if got, _ := s.ChangeActors(ctx, nil, nil, now.Add(-time.Minute), now.Add(time.Minute)); len(got) != 0 {
		t.Fatalf("대상 없음: %+v", got)
	}
}
