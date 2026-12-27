package access

import (
	"slices"
	"strings"
)

// ChannelRef 는 채널이 속한 관리 영역과 이름이다.
type ChannelRef struct{ Unit, Name string }

// WithChannels 는 채널이 속한 관리 영역을 더한 State 를 준다. NewState 와 함께 저장된 값으로 한 번만 부른다.
// 질문방(주인만 보는 채널)은 넣지 않는다: 권한으로 나눠 주지 않는다.
func (s *State) WithChannels(channels map[string]ChannelRef) *State {
	s.channels = channels
	return s
}

// Channels 는 권한으로 나눌 수 있는 채널이다.
func (s *State) Channels() []string {
	out := make([]string, 0, len(s.channels))
	for id := range s.channels {
		out = append(out, id)
	}
	slices.Sort(out)
	return out
}

// ChannelName 은 채널의 이름이다. 권한이 가리키는 채널을 화면에 적을 때만 쓴다.
func (s *State) ChannelName(id string) string { return s.channels[id].Name }

// AlertScope 는 채널에서 볼 수 있는 알림의 범위다. 모두 비면 채널의 모든 글이다.
type AlertScope struct {
	Namespace string `json:"namespace"`
	Severity  string `json:"severity"`
	Source    string `json:"source"`
}

func alertsOf(sc Scope) AlertScope { return AlertScope{sc.Namespace, sc.Severity, sc.Source} }

// All 은 좁히지 않은 범위인지다.
func (a AlertScope) All() bool { return a == AlertScope{} }

func (s *State) validateChannel(info Info, sc Scope) error {
	a := alertsOf(sc)
	if _, ok := s.channels[sc.Channel]; !ok || !info.Channel || !a.All() && !info.Alerts ||
		sc != (Scope{Channel: sc.Channel, Namespace: a.Namespace, Severity: a.Severity, Source: a.Source}) {
		return ErrInvalid
	}
	for _, v := range []string{a.Namespace, a.Severity, a.Source} {
		if len(v) > 253 || strings.Contains(v, "**") || strings.Count(v, Any) > maxStars ||
			strings.ContainsFunc(v, func(r rune) bool { return r <= ' ' || r > '~' }) {
			return ErrInvalid
		}
	}
	if strings.Contains(a.Severity, Any) || strings.Contains(a.Source, Any) {
		return ErrInvalid
	}
	return nil
}

// coversChannel 은 채널 범위 want 를 have 가 전부 포함하는지다. 좁힌 권한은 좁히지 않은 범위를 덮지 못한다.
func (s *State) coversChannel(have, want Scope) bool {
	ch, ok := s.channels[want.Channel]
	if !ok {
		return false
	}
	if have.Channel == "" {
		return s.within(ch.Unit, have.Unit)
	}
	return have.Channel == want.Channel &&
		(have.Namespace == "" || want.Namespace != "" && MatchName(have.Namespace, want.Namespace)) &&
		(have.Severity == "" || have.Severity == want.Severity) &&
		(have.Source == "" || have.Source == want.Source)
}

// Alerts 는 user 가 채널에서 p 를 할 수 있는 알림의 범위들이다. 하나라도 맞는 글이면 된다. 비어 있으면 할 수 없다.
// 전부 되면 좁히지 않은 범위 하나만 준다.
func (s *State) Alerts(user string, p Permission, channel string) []AlertScope {
	if s.Can(user, p, Scope{Channel: channel}) {
		return []AlertScope{{}}
	}
	if _, ok := s.channels[channel]; !ok {
		return nil
	}
	var out []AlertScope
	for _, g := range s.held(user) {
		if g.Scope.Channel == channel && Implies(g.Permission, p) {
			out = append(out, alertsOf(g.Scope))
		}
	}
	slices.SortFunc(out, func(a, b AlertScope) int {
		return strings.Compare(a.Namespace+"\x00"+a.Severity+"\x00"+a.Source, b.Namespace+"\x00"+b.Severity+"\x00"+b.Source)
	})
	return slices.Compact(out)
}

// Top 은 맨 위 영역인지다.
func (s *State) Top(unit string) bool {
	u, ok := s.units[unit]
	return ok && u.Parent == ""
}

// CanTop 은 맨 위 영역에서 p 를 할 수 있는지다. 영역으로 나눌 수 없는 기능(보안 관제, 설정)에 쓴다.
func (s *State) CanTop(user string, p Permission) bool {
	for id, u := range s.units {
		if u.Parent == "" && s.Can(user, p, Scope{Unit: id}) {
			return true
		}
	}
	return s.root(user) && RootHas(p)
}

// AuditPeople 은 user 가 감사 기록을 볼 수 있는 사람들이다. all 이면 전부다.
// 아래 영역에만 받았으면 그 영역 사람(최고 관리자 제외)이고, 하나도 없으면 빈 목록이다.
func (s *State) AuditPeople(user string) (people []string, all bool) {
	if s.CanTop(user, AuditView) {
		return nil, true
	}
	people = []string{}
	for id, u := range s.users {
		if !u.Root && s.Can(user, AuditView, Scope{Unit: u.Unit}) {
			people = append(people, id)
		}
	}
	slices.Sort(people)
	return people, false
}

// Audits 는 user 가 감사 기록을 조금이라도 볼 수 있는지다.
func (s *State) Audits(user string) bool {
	return s.CanTop(user, AuditView) || slices.ContainsFunc(s.held(user), func(g Grant) bool { return Implies(g.Permission, AuditView) })
}
