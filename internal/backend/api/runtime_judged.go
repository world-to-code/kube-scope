package api

import (
	"errors"
	"net/http"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/backend/tetragon"
)

// 런타임 판단: 런타임 이상 판단기(kube-chatops runtime-judge)가 파드 안 세션을 이상·심각으로 올린 기록을 보안 화면에 보인다.
// 알림(RuntimeSessionAnomalous·Critical)과 챗봇 보고서는 한 줄이라, 왜 그렇게 판단했는지(신호)와 무엇을 실행했는지(명령)를 여기서 본다.
// 명령줄은 로그와 같은 무게라 그 파드의 로그 권한(store.Logs)이 있어야 보인다. 판단기 로그는 Loki 에서 읽는다 (RUNTIME_JUDGE_LOKI_SELECTOR).

const (
	runtimeWindow   = 24 * time.Hour
	runtimeMaxSpan  = 7 * 24 * time.Hour
	runtimeMaxItems = 100
)

type runtimeJudgement struct {
	tetragon.Judgement
	// 지금(또는 고른 시점) 볼 수 있는 파드면 그 참조. 지워졌거나 격리 뒤 이름이 같아도 uid 로 화면을 연다
	Ref *ResourceRef `json:"ref,omitempty"`
}

type runtimeList struct {
	// ok | not_configured | unavailable
	State     string             `json:"state"`
	From      time.Time          `json:"from"`
	To        time.Time          `json:"to"`
	Items     []runtimeJudgement `json:"items"`
	Hidden    int                `json:"hidden"` // 로그 권한이 없어 뺀 세션 수
	Truncated bool               `json:"truncated"`
	More      bool               `json:"more"`
}

// runtimeJudged 는 ?namespace&from&to(기본 지난 24시간, 최대 7일)의 판단을 최근 것부터 돌려준다.
func (s *Server) runtimeJudged(r *http.Request) (any, error) {
	now := s.now().UTC()
	from, err := parseTime(r, "from")
	if err != nil {
		return nil, err
	}
	to, err := parseTime(r, "to")
	if err != nil {
		return nil, err
	}
	if to.IsZero() || to.After(now) {
		to = now
	}
	if from.IsZero() {
		from = to.Add(-runtimeWindow)
	}
	if !from.Before(to) {
		return nil, badRequest("from 은 to 보다 앞서야 한다")
	}
	if to.Sub(from) > runtimeMaxSpan {
		return nil, badRequest("범위는 7일까지다")
	}
	out := runtimeList{State: securityOK, From: from, To: to, Items: []runtimeJudgement{}}
	ctx := r.Context()
	// 판단기 로그는 이 backend 가 붙은 클러스터의 Loki 에만 있다
	if !s.tetragon.JudgeConfigured() || s.cl(ctx) != s.cluster {
		out.State = securityNotConfigured
		return out, nil
	}
	ns := ""
	if p := parseNamespace(r); p != nil {
		ns = *p
	}
	js, truncated, err := s.tetragon.Judged(ctx, ns, from, to)
	if err != nil {
		if !errors.Is(err, tetragon.ErrUnavailable) {
			s.log.Warn("런타임 판단 조회 실패", "err", err)
		}
		out.State = securityUnavailable
		return out, nil
	}
	out.Truncated = truncated
	sc := store.ScopeFrom(ctx)
	st, err := s.state(ctx, to)
	if err != nil {
		return nil, err
	}
	pods := map[[2]string]ResourceRef{}
	for _, row := range st.Rows {
		if row.Kind == "Pod" {
			pods[[2]string{row.Namespace, row.Name}] = ResourceRef{UID: row.UID, Kind: row.Kind, Namespace: row.Namespace, Name: row.Name}
		}
	}
	for _, j := range js {
		if !sc.Sees(store.Logs, "Pod", j.Namespace, j.Pod) {
			out.Hidden++
			continue
		}
		if len(out.Items) == runtimeMaxItems {
			out.More = true
			break
		}
		item := runtimeJudgement{Judgement: j}
		if ref, ok := pods[[2]string{j.Namespace, j.Pod}]; ok {
			item.Ref = &ref
		}
		out.Items = append(out.Items, item)
	}
	return out, nil
}
