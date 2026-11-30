package access

import (
	"slices"
	"testing"
)

func TestDirectory(t *testing.T) {
	s := state([]Member{{Group: "devs", User: "dev"}, {Group: "devs", User: "peer"}},
		Grant{ID: "lead-units", User: "lead", Permission: UnitView, Scope: Scope{Unit: "team"}},
		Grant{ID: "given", User: "sub", Permission: ResourceView, Scope: pods("shop", Any), Parent: "lead-pods", Delegable: true},
		Grant{ID: "given2", Group: "devs", Permission: ResourceView, Scope: pods("shop", "a"), Parent: "given"})
	d := s.Directory("lead")
	ids := func(n int, id func(int) string) []string {
		var out []string
		for i := range n {
			out = append(out, id(i))
		}
		slices.Sort(out)
		return out
	}
	for _, c := range []struct {
		name      string
		got, want []string
	}{
		{"영역", ids(len(d.Units), func(i int) string { return d.Units[i].ID + "<" + d.Units[i].Parent }), []string{"part<team", "team<"}},
		{"사용자", ids(len(d.Users), func(i int) string { return d.Users[i].ID }), []string{"dev", "sub"}},
		{"그룹", ids(len(d.Groups), func(i int) string { return d.Groups[i].ID }), []string{"devs", "leads", "strong"}},
		{"구성원", ids(len(d.Members), func(i int) string { return d.Members[i].User }), []string{"dev"}},
		{"권한", ids(len(d.Grants), func(i int) string { return d.Grants[i].ID + "<" + d.Grants[i].Parent }), []string{"given2<given", "given<", "sub/grant.create<"}},
	} {
		if !slices.Equal(c.got, c.want) {
			t.Errorf("%s: %v, 기대 %v", c.name, c.got, c.want)
		}
	}
	if d := s.Directory("far"); len(d.Units)+len(d.Users)+len(d.Groups)+len(d.Members)+len(d.Grants) != 0 {
		t.Errorf("관리 권한이 없는데 보인다: %+v", d)
	}
	if d := s.Directory("root"); len(d.Users) != len(users) || len(d.Grants) != len(s.grants) {
		t.Error("root 에게 일부가 빠졌다")
	}
}
