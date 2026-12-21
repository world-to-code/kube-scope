package store

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
)

func TestCatalog(t *testing.T) {
	s, ctx := open(t)
	kind := func(group, resource, access string) flusher.CatalogKind {
		return flusher.CatalogKind{Group: group, Version: "v1", Resource: resource, Kind: resource, Namespaced: true, Access: access}
	}
	write := func(c flusher.Catalog) {
		t.Helper()
		if err := s.WriteCatalog(ctx, c); err != nil {
			t.Fatal(err)
		}
	}
	page := func(at time.Time, group, resource string, done bool, names ...string) {
		t.Helper()
		p := &flusher.CatalogPage{Group: group, Resource: resource, Columns: []string{"Ready"}, Done: done}
		for _, n := range names {
			ns, name, _ := strings.Cut(n, "/")
			p.Items = append(p.Items, flusher.CatalogItem{Namespace: ns, Name: name, UID: n, CreatedAt: t0, Cells: map[string]string{"Ready": "True"}, Installer: "argo:" + name})
		}
		write(flusher.Catalog{ScanAt: at, Page: p})
	}
	list := func(f CatalogFilter) string {
		t.Helper()
		if f.Limit == 0 {
			f.Limit = 100
		}
		rows, err := s.CatalogObjects(ctx, "default", f)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, r := range rows {
			if r.Installer != "argo:"+r.Name {
				t.Errorf("설치한 것: %+v", r)
			}
			out = append(out, r.Resource+":"+r.Namespace+"/"+r.Name)
		}
		return strings.Join(out, " ")
	}
	both := []flusher.CatalogKind{kind("", "pods", "allowed"), kind("x.io", "things", "allowed"), kind("", "secrets", "excluded")}
	want := func(step, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s: %q, want %q", step, got, want)
		}
	}

	write(flusher.Catalog{ScanAt: t0, Complete: true, Kinds: both})
	page(t0, "", "pods", false, "a/web-1", "b/web-2")
	page(t0, "", "pods", true, "b/db_1")
	page(t0, "x.io", "things", true, "/web-x")
	page(t0, "", "secrets", true, "a/never")
	want("전체", list(CatalogFilter{}), "pods:a/web-1 pods:b/db_1 pods:b/web-2 things:/web-x")
	want("종류 전체에서 이름", list(CatalogFilter{Query: "WEB"}), "pods:a/web-1 pods:b/web-2 things:/web-x")
	want("이름의 _ 는 글자 그대로", list(CatalogFilter{Query: "b_1"}), "pods:b/db_1")
	none, b := "", "b"
	want("네임스페이스", list(CatalogFilter{Resource: "pods", Namespace: &b}), "pods:b/db_1 pods:b/web-2")
	want("네임스페이스 없음", list(CatalogFilter{Namespace: &none}), "things:/web-x")

	// 커서로 하나씩 넘겨도 빠지거나 겹치지 않는다.
	var seen []string
	var after *CatalogKey
	for i := 0; i < 10; i++ {
		rows, err := s.CatalogObjects(ctx, "default", CatalogFilter{Limit: 1, After: after})
		if err != nil {
			t.Fatal(err)
		}
		if len(rows) == 0 {
			break
		}
		r := rows[0]
		seen = append(seen, r.Name)
		after = &CatalogKey{r.Group, r.Resource, r.Namespace, r.Name}
	}
	want("커서", strings.Join(seen, " "), "web-1 db_1 web-2 web-x")

	// 다음 읽기가 중간에 멈추면 예전 목록이 남고, 끝까지 읽어야 없어진 것을 지운다. 늦게 온 옛 읽기는 버린다.
	t1 := t0.Add(time.Minute)
	write(flusher.Catalog{ScanAt: t1, Kinds: both[:1]})
	page(t1, "", "pods", false, "a/web-1")
	want("중간", list(CatalogFilter{Resource: "pods"}), "pods:a/web-1 pods:b/db_1 pods:b/web-2")
	page(t0, "", "pods", true, "a/old")
	want("늦게 온 옛 읽기", list(CatalogFilter{Resource: "pods"}), "pods:a/web-1 pods:b/db_1 pods:b/web-2")
	page(t1, "", "pods", true)
	want("끝", list(CatalogFilter{Resource: "pods"}), "pods:a/web-1")
	want("일부만 온 discovery 는 종류를 지우지 않는다", list(CatalogFilter{Resource: "things", Group: "x.io"}), "things:/web-x")

	summary := func() string {
		kinds, err := s.CatalogKinds(ctx, "default")
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, k := range kinds {
			n := "-"
			if k.Count != nil {
				n = fmt.Sprint(*k.Count)
			}
			out = append(out, fmt.Sprintf("%s=%s/%s/%d", k.Resource, k.Access, n, len(k.Columns)))
		}
		return strings.Join(out, " ")
	}
	want("개수", summary(), "pods=allowed/1/1 secrets=excluded/-/0 things=allowed/1/1")

	// 권한이 없어지면 이름도 지우고, 전체 discovery 에서 빠진 종류는 없앤다.
	write(flusher.Catalog{ScanAt: t1.Add(time.Minute), Complete: true, Kinds: []flusher.CatalogKind{kind("", "pods", "denied")}})
	want("권한이 없어진 뒤", summary(), "pods=denied/-/0")
	want("남은 이름", list(CatalogFilter{}), "")
}
