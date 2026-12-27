package access

import (
	"slices"
	"testing"
	"time"
)

func channelState(extra ...Grant) *State {
	return state(nil, extra...).WithChannels(map[string]ChannelRef{"alerts": {Unit: "part"}, "far": {Unit: "other"}})
}

func TestChannelScope(t *testing.T) {
	soon := now.Add(time.Hour)
	narrow := Scope{Channel: "alerts", Namespace: "demo-*", Severity: "critical"}
	s := channelState(
		Grant{ID: "u", User: "lead", Permission: ChannelManage, Scope: Scope{Unit: "part"}, Delegable: true},
		Grant{ID: "a", User: "lead", Permission: ChannelAct, Scope: Scope{Unit: "part"}, Delegable: true, Expires: soon},
		Grant{ID: "n", User: "dev", Permission: ChannelAsk, Scope: narrow, Delegable: true},
	)
	if !s.Can("lead", ChannelHook, Scope{Channel: "alerts"}) || s.Can("lead", ChannelView, Scope{Channel: "far"}) {
		t.Error("영역에 받은 권한은 그 영역의 채널만 덮는다")
	}
	if s.Can("dev", ChannelView, Scope{Channel: "alerts"}) {
		t.Error("좁힌 권한이 채널 전체를 덮었다")
	}
	if got := s.Alerts("dev", ChannelView, "alerts"); !slices.Equal(got, []AlertScope{{"demo-*", "critical", ""}}) {
		t.Errorf("알림 범위: %v", got)
	}
	if got := s.Alerts("dev", ChannelAct, "alerts"); len(got) != 0 {
		t.Errorf("받지 않은 동작: %v", got)
	}
	if got := s.Alerts("lead", ChannelView, "alerts"); len(got) != 1 || !got[0].All() {
		t.Errorf("전체 범위: %v", got)
	}
	if got := s.Alerts("dev", ChannelView, "none"); len(got) != 0 {
		t.Errorf("없는 채널: %v", got)
	}
	to := func(p Permission, sc Scope) Grant { return Grant{User: "dev", Permission: p, Scope: sc} }
	for _, c := range []struct {
		name  string
		actor string
		g     Grant
		err   error
	}{
		{"채널 하나", "lead", to(ChannelView, Scope{Channel: "alerts"}), nil},
		{"알림을 좁혀서", "lead", to(ChannelView, narrow), nil},
		{"다른 영역의 채널", "lead", to(ChannelView, Scope{Channel: "far"}), ErrDenied},
		{"좁힐 수 없는 권한", "lead", to(ChannelEdit, narrow), ErrInvalid},
		{"없는 채널", "root", to(ChannelView, Scope{Channel: "none"}), ErrInvalid},
		{"영역과 채널을 함께", "root", to(ChannelView, Scope{Unit: "part", Channel: "alerts"}), ErrInvalid},
		{"채널 권한에 리소스", "root", to(ChannelView, Scope{Channel: "alerts", Resource: "pods"}), ErrInvalid},
		{"영역에 알림 범위", "root", to(ChannelView, Scope{Unit: "part", Severity: "critical"}), ErrInvalid},
		{"리소스 권한에 채널", "root", to(ResourceView, Scope{Channel: "alerts", Namespace: "a", Resource: "pods", Name: "x"}), ErrInvalid},
		{"관리 권한에 채널", "root", to(UserView, Scope{Channel: "alerts"}), ErrInvalid},
		{"심각도에 *", "root", to(ChannelView, Scope{Channel: "alerts", Severity: "c*"}), ErrInvalid},
		{"조치 승인은 만료가 있어야", "root", to(ChannelAct, Scope{Channel: "alerts"}), ErrInvalid},
	} {
		_, err := s.Issue(c.actor, c.g)
		want(t, c.name, err, c.err)
	}
	// 좁힌 권한은 더 좁게만 나눠 줄 수 있다
	for _, c := range []struct {
		sc Scope
		ok bool
	}{
		{narrow, true},
		{Scope{Channel: "alerts", Namespace: "demo-a", Severity: "critical", Source: "siem"}, true},
		{Scope{Channel: "alerts", Namespace: "demo-a"}, false},
		{Scope{Channel: "alerts", Severity: "critical"}, false},
		{Scope{Channel: "alerts"}, false},
	} {
		if _, ok := s.source("dev", Grant{Permission: ChannelView, Scope: c.sc}); ok != c.ok {
			t.Errorf("나눠 주기 %+v: %v", c.sc, ok)
		}
	}
}

// 쓰는 권한은 관리하는 급을 올리지 않고, 자기 영역에서 그대로 나눠 줄 수 있다. 관리 권한은 확실히 아래에만.
func TestUsePermissions(t *testing.T) {
	s := channelState(
		Grant{ID: "v", User: "lead", Permission: ChannelView, Scope: Scope{Unit: "team"}, Delegable: true},
		Grant{ID: "w", User: "lead", Permission: AuditView, Scope: Scope{Unit: "team"}, Delegable: true},
		Grant{ID: "d", User: "dev", Permission: ChannelView, Scope: Scope{Unit: "team"}},
	)
	if _, err := s.User("lead", "dev", UserUpdate); err != nil {
		t.Errorf("채널을 보는 사람을 관리하지 못한다: %v", err)
	}
	for _, p := range []Permission{ChannelView, AuditView} {
		_, err := s.Issue("lead", Grant{User: "dev", Permission: p, Scope: Scope{Unit: "team"}})
		want(t, "자기 영역의 "+string(p), err, nil)
	}
	_, err := s.Issue("lead", Grant{User: "dev", Permission: UserUpdate, Scope: Scope{Unit: "team"}})
	want(t, "자기 영역의 관리 권한", err, ErrDenied)
	for p, info := range Catalog {
		if info.Use && !info.Management || info.Top && !info.Use || info.Alerts && !info.Channel || info.Channel && !info.Use || info.Ready && info.Help == "" {
			t.Errorf("%s: 표시가 맞지 않는다", p)
		}
	}
}

func TestAuditPeople(t *testing.T) {
	s := channelState(
		Grant{ID: "t", User: "boss", Permission: AuditView, Scope: Scope{Unit: "top"}},
		Grant{ID: "l", User: "lead", Permission: AuditView, Scope: Scope{Unit: "part"}},
	)
	if _, all := s.AuditPeople("root"); !all {
		t.Error("최고 관리자는 전부 본다")
	}
	if _, all := s.AuditPeople("boss"); !all || !s.CanTop("boss", AuditView) {
		t.Error("맨 위 영역은 전부 본다")
	}
	if p, all := s.AuditPeople("lead"); all || !slices.Equal(p, []string{"dev"}) || !s.Audits("lead") {
		t.Errorf("아래 영역: %v %v", p, all)
	}
	if p, all := s.AuditPeople("dev"); all || p == nil || len(p) != 0 || s.Audits("dev") {
		t.Errorf("받지 않음: %v %v", p, all)
	}
}
