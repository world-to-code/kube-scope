package api

import (
	"net/http/httptest"
	"net/url"
	"slices"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func searchRows() []store.ResourceRow {
	return []store.ResourceRow{
		rawRow("p1", "Pod", "shop", "web-1", `{"meta":{"labels":{"app":"web","tier":"front"},"annotations":{"team":"Shop-Core","argocd.argoproj.io/sync-wave":"1"}},"spec":{"nodeName":"worker-1","containers":[{"name":"app","image":"docker.io/library/nginx:1.27"}]}}`),
		rawRow("p2", "Pod", "shop", "db-0", `{"meta":{"labels":{"app":"db","tier":"back"}},"spec":{"nodeName":"worker-2","containers":[{"name":"pg","image":"postgres:17"}]}}`),
		rawRow("d1", "Deployment", "shop", "web", `{"meta":{"labels":{"app":"web"},"annotations":{"team":"shop-payments"}},"spec":{"template":{"containers":[{"name":"app","image":"nginx:1.27"}]}}}`),
		rawRow("n1", "Node", "", "worker-1", `{"meta":{"labels":{"kubernetes.io/hostname":"worker-1"}}}`),
		rawRow("x1", "ConfigMap", "shop", "plain", ``),
	}
}

func matchNames(t *testing.T, query string) []string {
	t.Helper()
	r := httptest.NewRequest("GET", "/api/v1/resources?"+query, nil)
	m, err := parseMatch(r)
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	var out []string
	for _, row := range searchRows() {
		if m.match(row) {
			out = append(out, row.UID)
		}
	}
	slices.Sort(out)
	return out
}

func TestSearchMatch(t *testing.T) {
	q := func(k, v string) string { return url.Values{k: {v}}.Encode() }
	cases := []struct {
		name, query string
		want        []string
	}{
		{"조건 없음", "", []string{"d1", "n1", "p1", "p2", "x1"}},
		{"라벨 같음", q("label", "app=web"), []string{"d1", "p1"}},
		{"라벨 다름은 라벨이 없는 것도", q("label", "app!=web"), []string{"n1", "p2", "x1"}},
		{"라벨 집합", q("label", "tier in (front,back)"), []string{"p1", "p2"}},
		{"라벨 있음과 없음", q("label", "app,!tier"), []string{"d1"}},
		{"어노테이션 같음은 대소문자까지", q("annotation", "team=shop-core"), nil},
		{"어노테이션 와일드카드는 대소문자를 가리지 않는다", q("annotation", "team=shop-*"), []string{"d1", "p1"}},
		{"어노테이션 가운데", q("annotation", "team=*pay*"), []string{"d1"}},
		{"어노테이션 키 있음", q("annotation", "argocd.argoproj.io/sync-wave"), []string{"p1"}},
		{"어노테이션 키 없음", q("annotation", "!team"), []string{"n1", "p2", "x1"}},
		{"어노테이션 다름", q("annotation", "argocd.argoproj.io/sync-wave!=1"), []string{"d1", "n1", "p2", "x1"}},
		{"이미지는 워크로드의 템플릿까지", q("image", "NGINX"), []string{"d1", "p1"}},
		{"노드는 Pod 만", q("node", "worker-1"), []string{"p1"}},
		{"함께 쓰면 모두 맞아야", q("label", "app=web") + "&" + q("node", "worker"), []string{"p1"}},
	}
	for _, c := range cases {
		if got := matchNames(t, c.query); !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, 바람 %v", c.name, got, c.want)
		}
	}
}

func TestSearchRejects(t *testing.T) {
	for _, query := range []string{"label=app+in", "label=%3D%3D", "annotation=a+b%3Dc", "annotation=%21", "annotation==x"} {
		r := httptest.NewRequest("GET", "/api/v1/resources?"+query, nil)
		if _, err := parseMatch(r); err == nil {
			t.Errorf("%s 는 거부해야 한다", query)
		}
	}
}

func TestSearchInList(t *testing.T) {
	s := NewState(time.Unix(0, 0), searchRows())
	m, _ := parseMatch(httptest.NewRequest("GET", "/?label=app%3Dweb", nil))
	got := s.List(Filter{Match: m, Query: "WEB-"})
	if len(got) != 1 || got[0].UID != "p1" {
		t.Fatalf("이름과 라벨을 함께: %+v", got)
	}
}

func TestWildcard(t *testing.T) {
	for _, c := range []struct {
		pat, s string
		want   bool
	}{{"*", "", true}, {"a*", "abc", true}, {"*c", "abc", true}, {"a*c", "ac", true}, {"a*a", "a", false}, {"*b*", "abc", true}, {"*x*", "abc", false}, {"a*b*c", "aXbYc", true}} {
		if got := wildcard(c.pat, c.s); got != c.want {
			t.Errorf("%q ~ %q: %v", c.pat, c.s, got)
		}
	}
}
