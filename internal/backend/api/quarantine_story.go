package api

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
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
	Kind string       `json:"kind"` // created, quarantined, replaced, restarted, deleted, released
	Ref  *ResourceRef `json:"ref,omitempty"`
	// quarantined: 격리 라벨을 붙인 도구 (managedFields 의 manager, 예: n8n)
	By string `json:"by,omitempty"`
	// quarantined: 사람이 격리했으면 그 사람 (어노테이션 …/quarantined-by). 자동 격리면 비어 있다
	Person string `json:"person,omitempty"`
	// restarted: 격리 뒤 재시작 수, 마지막 종료 이유·코드, 지금 기다리는 이유, 상태 검사 실패 경고 수
	Count     int64  `json:"count,omitempty"`
	Reason    string `json:"reason,omitempty"`
	ExitCode  *int64 `json:"exitCode,omitempty"`
	Waiting   string `json:"waiting,omitempty"`
	Unhealthy int64  `json:"unhealthy,omitempty"`
	Probe     string `json:"probe,omitempty"` // 가장 최근 상태 검사 실패 경고의 첫 줄
}

// 터미널 명령은 파드 하나·격리 앞뒤 구간에서 이만큼까지 읽는다
const maxTerminalCommands = 500

type securityEvents struct {
	// Tetragon 의 상태: ok | not_configured | forbidden | unavailable
	State string `json:"state"`
	// 읽은 출처: kubescope(터미널 감사 기록, 늘 있음), tetragon(켜져 있을 때)
	Sources   []string         `json:"sources"`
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
	jail := lifeStep{At: at, Kind: "quarantined"}
	end := s.now().UTC()
	if q.State != quarantineHeld && q.StateAt.Before(end) {
		end = q.StateAt
	}
	var rows []store.ResourceRow
	if end.After(at) {
		if rs, _, err := s.store.Subtree(ctx, cl, q.Pod.UID, at.Add(-2*time.Minute), end); err == nil {
			for _, r := range rs {
				if r.UID == q.Pod.UID {
					rows = append(rows, r)
				}
			}
		}
	}
	jail.By, jail.Person = jailer(rows, at), q.QuarantinedBy
	life = append(life, jail)
	after := s.restartsAfter(r, q, rows, at, end)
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
	if after != nil {
		life = append(life, *after)
	}
	slices.SortStableFunc(life, func(a, b lifeStep) int { return a.At.Compare(b.At) })
	switch q.State {
	case quarantineGone:
		life = append(life, lifeStep{At: q.StateAt, Kind: "deleted", By: q.DeletedBy})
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
	out := securityEvents{State: securityNotConfigured, Sources: []string{}, Events: []tetragon.Event{}, From: from, To: to}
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
	rt := s.runtimeEvents(r.Context(), q.Pod.UID, q.Pod.Namespace, q.Pod.Name, from, to)
	out.State, out.Sources, out.Events, out.Truncated = rt.state, rt.sources, rt.events, rt.truncated
	return out
}

// runtimeResult 는 파드 하나의 런타임 기록을 모든 출처에서 모은 것이다.
type runtimeResult struct {
	state     string // Tetragon·Falco·감사 로그의 상태: ok | not_configured | unavailable
	sources   []string
	events    []tetragon.Event
	truncated bool
}

// runtimeEvents 는 파드 하나의 [from, to] 런타임 기록을 모은다. 부르는 쪽이 로그 권한을 먼저 확인한다.
// 기본: KubeScope 터미널에서 친 명령 (어느 클러스터에서나). 선택: Tetragon(커널에서 본 실행과 차단), Falco(규칙 경보),
// 쿠버네티스 감사 로그(누가 어디서 exec 했나).
func (s *Server) runtimeEvents(ctx context.Context, uid, namespace, pod string, from, to time.Time) runtimeResult {
	out := runtimeResult{state: securityNotConfigured, sources: []string{}, events: []tetragon.Event{}}
	if cmds, err := s.store.TerminalCommands(ctx, uid, from, to, maxTerminalCommands); err != nil {
		s.log.Warn("터미널 명령 조회 실패", "err", err)
	} else {
		out.sources = append(out.sources, "kubescope")
		for _, c := range cmds {
			out.events = append(out.events, tetragon.Event{At: c.At.UTC(), Action: "EXEC", Process: c.Command, Parent: "kubescope-terminal", Container: c.Container, Source: "kubescope", User: c.User})
		}
	}
	// 저마다 Loki 를 읽는다. 함께 묻고, 모으는 순서는 늘 같다.
	sources := []struct {
		name string
		on   bool
		get  func(ctx context.Context, namespace, pod string, from, to time.Time) (tetragon.Result, error)
		res  tetragon.Result
		err  error
	}{
		{name: "tetragon", on: s.tetragon.Configured(), get: s.tetragon.Pod},
		{name: "falco", on: s.tetragon.FalcoConfigured(), get: s.tetragon.Falco},
		{name: "audit", on: s.tetragon.AuditConfigured(), get: s.tetragon.Audit},
	}
	var wg sync.WaitGroup
	for i := range sources {
		if src := &sources[i]; src.on {
			wg.Add(1)
			go func() {
				defer wg.Done()
				src.res, src.err = src.get(ctx, namespace, pod, from, to)
			}()
		}
	}
	wg.Wait()
	for _, src := range sources {
		if !src.on {
			continue
		}
		if src.err != nil {
			if errors.Is(src.err, tetragon.ErrUnavailable) {
				s.log.Warn("Loki 를 읽지 못했다", "source", src.name, "err", src.err)
			} else {
				s.log.Warn("런타임 기록 조회 실패", "source", src.name, "err", src.err)
			}
			out.state = securityUnavailable
			continue
		}
		if out.state != securityUnavailable {
			out.state = securityOK
		}
		out.sources = append(out.sources, src.name)
		out.events = append(out.events, src.res.Events...)
		out.truncated = out.truncated || src.res.Truncated
	}
	slices.SortStableFunc(out.events, func(a, b tetragon.Event) int { return a.At.Compare(b.At) })
	return out
}

// jailer 는 격리 무렵(앞뒤 2분)에 파드의 라벨을 바꾼 도구다. kubelet·컨트롤러는 뺀다. 모르면 "".
func jailer(rows []store.ResourceRow, at time.Time) string {
	best, gap := "", 2*time.Minute+1
	for _, r := range rows {
		for _, m := range parseObject(r.StatusJSON).Managers {
			if m.Manager == "kubelet" || m.Manager == "kube-controller-manager" || m.Time.IsZero() {
				continue
			}
			if d := m.Time.Sub(at).Abs(); d < gap {
				best, gap = m.Manager, d
			}
		}
	}
	return best
}

func restartSum(o objectJSON) (sum int64) {
	for _, c := range o.Status.ContainerStatuses {
		sum += c.RestartCount
	}
	return sum
}

// restartsAfter 는 격리 뒤의 재시작이다. 격리는 파드를 그대로 두는 조치라, 재시작은 격리 정책이 상태 검사를 막았거나
// 공격 흔적으로 앱이 망가졌다는 뜻이고, 메모리 속 증거가 사라진다.
func (s *Server) restartsAfter(r *http.Request, q Quarantine, rows []store.ResourceRow, at, end time.Time) *lifeStep {
	var base int64 = -1
	var step *lifeStep
	for _, row := range rows {
		o := parseObject(row.StatusJSON)
		if len(o.Status.ContainerStatuses) == 0 || row.Deleted {
			continue
		}
		n := restartSum(o)
		if !row.ObservedAt.After(at) || base < 0 { // 격리 때의 수. 격리 전 관측이 없으면 첫 관측부터 센다
			base = n
			continue
		}
		if n <= base {
			continue
		}
		if step == nil {
			step = &lifeStep{At: row.ObservedAt.UTC(), Kind: "restarted"}
		}
		step.Count = n - base
		for _, c := range o.Status.ContainerStatuses {
			if t := c.LastState.Terminated; t.Reason != "" {
				step.Reason, step.ExitCode = t.Reason, t.ExitCode
			}
			step.Waiting = c.State.Waiting.Reason
		}
	}
	if step == nil {
		return nil
	}
	if ws, err := s.store.Warnings(r.Context(), s.cl(r.Context()), []string{q.Pod.UID}, at, end); err == nil {
		for _, w := range ws {
			if w.Reason == "Unhealthy" {
				step.Unhealthy += w.Count
				step.Probe, _, _ = strings.Cut(w.Message, "\n")
			}
		}
	}
	return step
}
