package api

import (
	"errors"
	"net/http"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/backend/tetragon"
)

// 격리 하나의 경과: 그 파드에서 Tetragon 이 잡은 실행 시도(명령줄, 정책, 조치), 파드의 생성·격리·교체·삭제.
// 알림과 챗봇 글은 채널 API(/api/v1/channel-messages)가 준다 (채널 권한으로 본다).

const (
	securityBefore = 2 * time.Hour    // 격리 전 이만큼의 보안 이벤트를 본다
	securityAfter  = 30 * time.Minute // 격리 뒤 (격리된 파드에서 더 시도했는지)
)

// Tetragon 이벤트를 볼 수 있는지.
const (
	securityOK            = "ok"
	securityNotConfigured = "not_configured" // Loki 를 설정하지 않았다
	securityForbidden     = "forbidden"      // 이 파드의 로그를 볼 권한이 없다 (명령줄은 로그와 같이 다룬다)
	securityUnavailable   = "unavailable"    // Loki 를 읽지 못했다
)

type lifeStep struct {
	At   time.Time    `json:"at"`
	Kind string       `json:"kind"` // created, quarantined, replaced, deleted, released
	Ref  *ResourceRef `json:"ref,omitempty"`
}

type securityEvents struct {
	State     string           `json:"state"`
	Events    []tetragon.Event `json:"events"`
	Truncated bool             `json:"truncated"`
	From      time.Time        `json:"from"`
	To        time.Time        `json:"to"`
}

type quarantineStory struct {
	Quarantine Quarantine     `json:"quarantine"`
	Life       []lifeStep     `json:"life"`
	Security   securityEvents `json:"security"`
}

// WithTetragon 은 Loki 에서 Tetragon 이벤트를 읽게 한다. nil 이면 경과에 실행 시도가 없다.
func (s *Server) WithTetragon(c *tetragon.Client) *Server {
	s.tetragon = c
	return s
}

func (s *Server) quarantineStory(r *http.Request) (any, error) {
	ctx, cl, uid := r.Context(), s.cl(r.Context()), r.PathValue("uid")
	now := s.now().UTC()
	rows, err := s.store.Quarantines(ctx, cl, nil, now.Add(-quarantineWindow), now, maxQuarantines)
	if err != nil {
		return nil, err
	}
	var row *store.QuarantineRow
	for i := range rows {
		if rows[i].Pod.UID == uid {
			row = &rows[i]
		}
	}
	if row == nil {
		return nil, &apiError{http.StatusNotFound, "not_found", "최근 7일에 격리된 파드 중에 없습니다"}
	}
	q := toQuarantine(store.History, store.ScopeFrom(ctx), *row)
	at := row.Pod.ObservedAt
	if q.QuarantinedAt != nil {
		at = *q.QuarantinedAt
	}
	out := quarantineStory{Quarantine: q, Life: s.podLife(r, *row, q, at)}
	out.Security = s.securityOf(r, q, at)
	return out, nil
}

// podLife 는 파드의 생성, 격리, 대신 뜬 파드, 지워지거나 풀린 시각이다.
func (s *Server) podLife(r *http.Request, row store.QuarantineRow, q Quarantine, at time.Time) []lifeStep {
	ctx, cl := r.Context(), s.cl(r.Context())
	var life []lifeStep
	if h, err := s.store.History(ctx, cl, q.Pod.UID, s.now(), 500); err == nil && len(h) > 0 {
		first := h[len(h)-1] // 최신순
		if first.Change == "Created" {
			life = append(life, lifeStep{At: first.ObservedAt.UTC(), Kind: "created"})
		}
	}
	life = append(life, lifeStep{At: at, Kind: "quarantined"})
	// 격리하면 ReplicaSet 이 파드를 놓아 주고 새 파드를 띄운다
	if row.Owner != nil {
		ns := q.Pod.Namespace
		if obs, err := s.store.Observations(ctx, cl, &ns, at.Add(-time.Minute), at.Add(10*time.Minute), maxStoryObservations); err == nil {
			for _, o := range obs {
				if o.Kind == "Pod" && o.Change == "Created" && !o.Snapshot && o.UID != q.Pod.UID && controllerOf(o.OwnerRefs) == row.Owner.UID {
					ref := refOf(o.ResourceRow)
					life = append(life, lifeStep{At: o.ObservedAt.UTC(), Kind: "replaced", Ref: &ref})
					break
				}
			}
		}
	}
	switch q.State {
	case quarantineGone:
		life = append(life, lifeStep{At: q.StateAt, Kind: "deleted"})
	case quarantineReleased:
		life = append(life, lifeStep{At: q.StateAt, Kind: "released"})
	}
	return life
}

func (s *Server) securityOf(r *http.Request, q Quarantine, at time.Time) securityEvents {
	from, to := at.Add(-securityBefore), at.Add(securityAfter)
	if now := s.now().UTC(); to.After(now) {
		to = now
	}
	out := securityEvents{State: securityNotConfigured, Events: []tetragon.Event{}, From: from, To: to}
	if s.tetragon == nil {
		return out
	}
	ok, err := s.store.Allowed(r.Context(), s.cl(r.Context()), q.Pod.UID, store.Logs)
	if err != nil {
		s.log.Warn("보안 이벤트 권한 확인 실패", "err", err)
		out.State = securityUnavailable
		return out
	}
	if !ok {
		out.State = securityForbidden
		return out
	}
	res, err := s.tetragon.Pod(r.Context(), q.Pod.Namespace, q.Pod.Name, from, to)
	if err != nil {
		if !errors.Is(err, tetragon.ErrUnavailable) {
			s.log.Warn("보안 이벤트 조회 실패", "err", err)
		} else {
			s.log.Warn("Loki 를 읽지 못했다", "err", err)
		}
		out.State = securityUnavailable
		return out
	}
	out.State, out.Events, out.Truncated = securityOK, res.Events, res.Truncated
	return out
}
