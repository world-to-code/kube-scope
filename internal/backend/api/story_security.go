package api

import (
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/backend/tetragon"
)

// 재연의 보안 흐름: 격리된 파드에서 Tetragon 이 잡은 실행·차단을 단계로 넣고, 격리(Quarantined) 단계에는 실제로 격리 라벨을 붙인
// 도구(n8n 등)를 적는다. 관계 재연만 보면 "격리 → 새 파드" 뿐이라 왜 격리됐는지가 빠진다.

const maxSecurityPods = 3

type storySecurity struct {
	// ok | not_configured | forbidden | unavailable. 격리된 파드가 없으면 빈 값
	State     string `json:"state,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}

func (s *Server) securitySteps(r *http.Request, base *State, obs []store.ObservationRow, members map[string]*storyMember, steps []storyStep, from, to time.Time) (storySecurity, []storyStep) {
	ctx, cl := r.Context(), s.cl(r.Context())
	var jailed []string
	for i := range steps {
		st := &steps[i]
		if st.Type != "event" || st.Reason != "Quarantined" || st.Object.Kind != "Pod" || slices.Contains(jailed, st.Object.UID) {
			continue
		}
		jailed = append(jailed, st.Object.UID)
		var rows []store.ResourceRow
		if row, ok := base.Get(st.Object.UID); ok {
			rows = append(rows, row)
		}
		for _, o := range obs {
			if o.UID == st.Object.UID {
				rows = append(rows, o.ResourceRow)
			}
		}
		if by := jailer(rows, st.At); by != "" {
			st.Source = by + " (격리 라벨)"
		}
	}
	if len(jailed) == 0 {
		return storySecurity{}, nil
	}
	if s.tetragon == nil {
		return storySecurity{State: securityNotConfigured}, nil
	}
	out := storySecurity{State: securityOK}
	var add []storyStep
	for _, uid := range jailed[:min(len(jailed), maxSecurityPods)] {
		m := members[uid]
		if m == nil {
			continue
		}
		ok, err := s.store.Allowed(ctx, cl, uid, store.Logs)
		if err != nil {
			s.log.Warn("보안 이벤트 권한 확인 실패", "err", err)
			out.State = securityUnavailable
			continue
		}
		if !ok {
			out.State = securityForbidden
			continue
		}
		res, err := s.tetragon.Pod(ctx, m.Namespace, m.Name, from, to)
		if err != nil {
			if !errors.Is(err, tetragon.ErrUnavailable) {
				s.log.Warn("보안 이벤트 조회 실패", "err", err)
			}
			out.State = securityUnavailable
			continue
		}
		out.Truncated = out.Truncated || res.Truncated
		add = append(add, groupSecurity(m.ResourceRef, res.Events)...)
	}
	return out, add
}

// groupSecurity 는 같은 시도를 잇달아 한 것을 한 단계로 묶는다 (su 29번 → 한 줄, 처음~마지막).
func groupSecurity(ref ResourceRef, events []tetragon.Event) []storyStep {
	var out []storyStep
	for _, e := range events {
		if n := len(out); n > 0 {
			last := &out[n-1]
			if last.Message == e.Process && last.Reason == e.Action && last.Target == e.Target && last.Parent == e.Parent && slices.Equal(last.Policies, e.Policies) {
				last.Count++
				at := e.At.UTC()
				last.Until = &at
				continue
			}
		}
		sev := "INFO"
		if e.Action == "SIGKILL" || e.Action == "OVERRIDE" {
			sev = "WARN"
		}
		out = append(out, storyStep{At: e.At.UTC(), Type: "security", Source: "tetragon", Object: ref, Reason: e.Action, Message: e.Process, Severity: sev, Count: 1,
			Target: e.Target, Parent: e.Parent, Hook: e.Hook, Policies: e.Policies, UserID: e.UID})
	}
	return out
}
