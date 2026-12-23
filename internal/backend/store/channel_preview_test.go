package store

import (
	"errors"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

func TestRoutesMatch(t *testing.T) {
	routes := []ChannelRoute{
		{Source: "alertmanager", Matchers: []Matcher{{Label: "namespace", Op: "=", Value: "shop"}, {Label: "severity", Op: "=~", Value: "critical|warning"}}},
		{Source: AnySource, Matchers: []Matcher{{Label: "alertname", Op: "=", Value: "KubeNodeNotReady"}}},
	}
	if err := checkRoutes(routes); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		source string
		labels map[string]string
		want   bool
	}{
		{"alertmanager", map[string]string{"namespace": "shop", "severity": "warning"}, true},
		{"alertmanager", map[string]string{"namespace": "shop", "severity": "info"}, false},      // 조건 안 라벨은 그리고
		{"chatops", map[string]string{"namespace": "shop", "severity": "critical"}, false},       // 출처가 다르다
		{"chatops", map[string]string{"alertname": "KubeNodeNotReady"}, true},                    // 조건 사이는 또는
		{"alertmanager", map[string]string{"namespace": "shop", "severity": "critical2"}, false}, // =~ 는 값 전체
	} {
		if got := routesMatch(routes, c.source, c.labels); got != c.want {
			t.Errorf("%s %v: %v, want %v", c.source, c.labels, got, c.want)
		}
	}
}

func TestPreviewRoutes(t *testing.T) {
	s, ctx := open(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	const idp = "https://idp"
	if _, err := s.EnsureRoot(ctx, idp, "boss"); err != nil {
		t.Fatal(err)
	}
	boss, err := s.ActorFor(ctx, idp, "boss")
	must(err)
	var unit string
	must(s.pool.QueryRow(ctx, `select unit_id::text from access_user where id = $1`, boss.ID).Scan(&unit))
	dev, err := s.CreateUser(ctx, boss, unit, "dev")
	must(err)
	demo, err := s.CreateChannel(ctx, boss, unit, "demo 알림", "")
	must(err)
	other, err := s.CreateChannel(ctx, boss, unit, "다른", "")
	must(err)
	// 다른 채널과 demo 채널이 같은 알림을 함께 받는다
	must(s.UpdateChannel(ctx, boss, other, "다른", "", []ChannelRoute{{Source: AnySource, Matchers: []Matcher{{Label: "team", Op: "=", Value: "a"}}}}))
	must(s.UpdateChannel(ctx, boss, demo, "demo 알림", "", []ChannelRoute{{Source: AnySource, Matchers: []Matcher{{Label: "team", Op: "=", Value: "a"}}}}))
	_, err = s.Deliver(ctx, []Incoming{
		{Source: "alertmanager", Kind: "alert", Status: "firing", Fingerprint: "f1", Title: "A", Labels: map[string]string{"namespace": "shop", "team": "a"}},
		{Source: "alertmanager", Kind: "alert", Status: "firing", Fingerprint: "f2", Title: "B", Labels: map[string]string{"namespace": "shop"}},
		{Source: "alertmanager", Kind: "alert", Status: "firing", Fingerprint: "f3", Title: "C", Labels: map[string]string{"namespace": "demo"}},
		{Source: "chatops", Kind: "bot", Fingerprint: "b1", Title: "D", Labels: map[string]string{"namespace": "shop"}},
	})
	must(err)
	shop := []ChannelRoute{{Source: "alertmanager", Matchers: []Matcher{{Label: "namespace", Op: "=", Value: "shop"}}}}
	got, err := s.PreviewRoutes(ctx, boss, demo, shop, 7)
	must(err)
	// f1 은 두 채널에 들어갔어도 한 번, b1 은 출처가 달라 빠진다. 기타 알림에 있는 것은 f2 하나
	if want := (RoutePreview{Days: 7, Total: 4, Match: 2, Unsorted: 1}); got != want {
		t.Fatalf("미리 보기 %+v, want %+v", got, want)
	}
	if _, err := s.PreviewRoutes(ctx, Actor{ID: dev, Name: "dev"}, demo, shop, 7); err == nil {
		t.Fatalf("관리 권한 없이 미리 봤다: %v", err)
	}
	if _, err := s.PreviewRoutes(ctx, boss, demo, []ChannelRoute{{Source: "alertmanager", Matchers: []Matcher{{Label: "a", Op: "=~", Value: "("}}}}, 7); !errors.Is(err, access.ErrInvalid) {
		t.Fatalf("잘못된 정규식: %v", err)
	}
}
