package store

import (
	"slices"
	"testing"
)

func TestChannelNamespaces(t *testing.T) {
	names := []string{"aiops", "demo", "demo-2", "kube-system", "monitoring"}
	m := func(label, op, v string) Matcher { return Matcher{Label: label, Op: op, Value: v} }
	for _, c := range []struct {
		name   string
		routes []ChannelRoute
		want   []string
		bound  bool
	}{
		{"이름 하나", []ChannelRoute{{Matchers: []Matcher{m("namespace", "=", "demo")}}}, []string{"demo"}, true},
		{"정규식과 다른 조건", []ChannelRoute{{Matchers: []Matcher{m("namespace", "=~", "demo.*"), m("severity", "=", "critical")}}}, []string{"demo", "demo-2"}, true},
		{"정규식에서 빼기", []ChannelRoute{{Matchers: []Matcher{m("namespace", "=~", "demo.*"), m("namespace", "!=", "demo-2")}}}, []string{"demo"}, true},
		{"여러 조건의 합", []ChannelRoute{{Matchers: []Matcher{m("namespace", "=", "demo")}}, {Matchers: []Matcher{m("namespace", "=", "aiops")}}}, []string{"aiops", "demo"}, true},
		{"네임스페이스를 정하지 않은 조건이 하나라도", []ChannelRoute{{Matchers: []Matcher{m("namespace", "=", "demo")}}, {Matchers: []Matcher{m("alertname", "=", "X")}}}, nil, false},
		{"빼기만", []ChannelRoute{{Matchers: []Matcher{m("namespace", "!=", "kube-system")}}}, nil, false},
		{"조건 없음", nil, nil, false},
		{"없는 네임스페이스", []ChannelRoute{{Matchers: []Matcher{m("namespace", "=", "gone")}}}, []string{}, true},
	} {
		got, bound := ChannelNamespaces(c.routes, names)
		if bound != c.bound || !slices.Equal(got, c.want) {
			t.Errorf("%s: %v %v", c.name, got, bound)
		}
	}
}

func TestNamespaceScopeMany(t *testing.T) {
	sc, err := NamespaceScope("demo, aiops,demo")
	if err != nil {
		t.Fatal(err)
	}
	if !sc.Sees(View, "Pod", "demo", "") || !sc.Sees(View, "Pod", "aiops", "") || sc.Sees(View, "Pod", "kube-system", "") || sc.Sees(View, "Node", "", "") {
		t.Error("두 네임스페이스만 보여야 한다")
	}
	if _, err := NamespaceScope(" , "); err == nil {
		t.Error("빈 제한")
	}
	if got := SplitNamespaces("demo,aiops"); !slices.Equal(got, []string{"demo", "aiops"}) {
		t.Error(got)
	}
}
