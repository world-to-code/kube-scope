package api

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/cost"
	"github.com/world-to-code/kube-scope/internal/backend/prom"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// CostReader 는 비용 계산의 재료를 읽는다 (store.Store). usage 가 false 면 사용량은 읽지 않는다. 저장소가 이것을 갖지 않으면 /api/v1/cost 는 404 다.
type CostReader interface {
	CostInput(ctx context.Context, cluster string) (cost.Input, error)
	CostPodUIDs(ctx context.Context, cluster string) ([]string, error)
	CostUsage(ctx context.Context, cluster string, uids []string, now time.Time) (map[string]cost.Usage, error)
}

// costReport 는 비용 화면의 전체다. 보는 사람의 범위 안의 Pod·PVC 만 세고, 노드·PV 는 범위가 없는 사람에게만 준다.
// part=requests 면 사용량을 읽지 않고 요청량만으로 아는 것을 먼저 준다 (partial). 화면은 이것으로 틀을 채우고 나머지를 이어 받는다.
func (s *Server) costReport(r *http.Request) (any, error) {
	c, ok := s.store.(CostReader)
	if !ok {
		return nil, &apiError{http.StatusNotFound, "not_found", "비용 화면이 없습니다"}
	}
	partial := false
	switch part := r.URL.Query().Get("part"); part {
	case "":
	case "requests":
		partial = true
	default:
		return nil, badRequest("part 에 쓸 수 없는 값: %q", part)
	}
	in, err := c.CostInput(r.Context(), s.cl(r.Context()))
	if err != nil {
		return nil, err
	}
	if ns := parseNamespace(r); ns != nil {
		in.Namespace = *ns
	}
	if partial {
		rep := cost.Compute(in)
		rep.Partial = true
		return rep, nil
	}
	// 사용량(DB)과 최대 사용량(Prometheus)은 서로 기다리지 않는다
	cluster, p := s.cl(r.Context()), s.promFor(r.Context())
	peaks := make(chan peakResult, 1)
	if p != nil {
		go func() { peaks <- s.podPeaks(r.Context(), p) }()
	}
	use, err := s.podUse(r.Context(), c, cluster)
	if err != nil {
		return nil, err
	}
	// 사용량은 클러스터 전체로 읽어 함께 쓰므로, 사용량 권한이 있는 Pod 에만 붙인다
	scope := store.ScopeFrom(r.Context())
	measured := make([]cost.Pod, 0, len(in.Pods))
	for i, p := range in.Pods {
		if !scope.Sees(store.Metrics, "Pod", p.Namespace, p.Name) {
			continue
		}
		measured = append(measured, p)
		if u, ok := use[p.UID]; ok {
			in.Pods[i].Usage = &u
		}
	}
	refining := false
	if p != nil {
		// 추천은 Prometheus 에 남은 기간(14일까지)의 최대에서 낸다. 읽지 못하면 24시간 p95 로 (로그에만 남긴다)
		pk := <-peaks
		switch {
		case pk.err != nil:
			s.log.Warn("비용: 최대 사용량을 읽지 못해 24시간 p95 로 추천", "error", pk.err)
		case pk.peaks == nil:
			refining = true
		default:
			in.Peaks, in.PeakSince = workloadPeaks(measured, pk.peaks.byPod), pk.peaks.since
		}
	}
	rep := cost.Compute(in)
	rep.Refining = refining
	return rep, nil
}

// WarmCost 는 사용량을 미리 읽어 둔다. 비용 화면을 처음 여는 사람이 무거운 조회를 기다리지 않게 한다.
// ctx 가 끝날 때까지 돈다.
func (s *Server) WarmCost(ctx context.Context) {
	c, ok := s.store.(CostReader)
	if !ok {
		return
	}
	t := time.NewTicker(costWarmEvery)
	defer t.Stop()
	for {
		if _, err := s.podUse(ctx, c, s.cluster); err != nil && ctx.Err() == nil {
			s.log.Warn("비용: 사용량을 미리 읽지 못했다", "error", err)
		}
		if s.prom != nil {
			if pk := s.podPeaks(ctx, s.prom); pk.err != nil && ctx.Err() == nil {
				s.log.Warn("비용: 최대 사용량을 미리 읽지 못했다", "error", pk.err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// costWarmEvery 는 미리 읽는 간격이다. useStale 보다 짧아야 늘 앞서 읽은 값이 있다.
const costWarmEvery = 30 * time.Minute

// peakSpan 은 추천이 보는 가장 긴 기간이다 (설계: 14일 최대 × 1.2).
const peakSpan = 14 * 24 * time.Hour

// peakKeep 은 최대 사용량을 새로 읽지 않는 시간이고, peakStale 은 뒤에서 새로 읽는 동안 앞서 읽은 값을 줘도 되는 나이다.
// 며칠 동안의 최대라 몇 시간 늦어도 거의 같다. 읽지 못했으면 peakRetry 뒤에 다시 읽는다.
const (
	peakKeep  = 5 * time.Minute
	peakStale = 6 * time.Hour
	peakWait  = 30 * time.Second
	peakRetry = 5 * time.Minute
)

// peakPatience 는 처음 읽는 최대 사용량을 화면이 기다리는 시간이다. 넘으면 p95 로 먼저 답한다 (Refining).
var peakPatience = time.Second

type podPeaks struct {
	at    time.Time
	since time.Time
	byPod map[string]prom.Peak
}

// peakResult 의 peaks 와 err 가 둘 다 nil 이면 아직 읽는 중이다.
type peakResult struct {
	peaks *podPeaks
	err   error
}

// podPeaks 는 Pod 마다의 최대 사용량이다. 앞서 읽은 것이 있으면 기다리지 않고 주고, 낡았으면 뒤에서 새로 읽는다.
func (s *Server) podPeaks(ctx context.Context, p *prom.Client) peakResult {
	now := s.now()
	s.peakMu.Lock()
	cur, failed, failedAt := s.peaks, s.peakErr, s.peakErrAt
	s.peakMu.Unlock()
	if cur != nil && now.Sub(cur.at) < peakKeep {
		return peakResult{peaks: cur}
	}
	usable := cur != nil && now.Sub(cur.at) < peakStale
	if failed != nil && now.Sub(failedAt) < peakRetry {
		if usable {
			return peakResult{peaks: cur}
		}
		return peakResult{err: failed}
	}
	// 먼저 온 요청이 끊겨도 끝까지 읽어 다음 요청이 쓴다
	shared := context.WithoutCancel(ctx)
	done := s.peakFlight.DoChan("peaks", func() (any, error) {
		ctx, cancel := context.WithTimeout(shared, peakWait)
		defer cancel()
		byPod, since, err := p.PodPeaks(ctx, now, peakSpan)
		s.peakMu.Lock()
		defer s.peakMu.Unlock()
		if s.peakErr, s.peakErrAt = err, now; err != nil {
			return nil, err
		}
		s.peaks = &podPeaks{at: now, since: since, byPod: byPod}
		return s.peaks, nil
	})
	if usable {
		return peakResult{peaks: cur}
	}
	select {
	case r := <-done:
		if r.Err != nil {
			return peakResult{err: r.Err}
		}
		return peakResult{peaks: r.Val.(*podPeaks)}
	case <-time.After(peakPatience):
		return peakResult{}
	case <-ctx.Done():
		return peakResult{err: ctx.Err()}
	}
}

// podUse 는 한 클러스터의 Pod 마다 24시간 사용량(p95)이다.
type podUse struct {
	at    time.Time
	byUID map[string]cost.Usage
}

const (
	// 하루치의 p95 라 몇 분 사이에는 거의 같다. useStale 까지는 앞서 읽은 값을 주고 뒤에서 새로 읽는다.
	useKeep  = 5 * time.Minute
	useStale = time.Hour
	useWait  = 30 * time.Second
	useMax   = 16
)

// podUse 는 클러스터의 모든 Pod 의 사용량이다. 권한을 거르지 않은 값이라, 부르는 쪽이 볼 수 있는 Pod 에만 써야 한다.
// 새로 생긴 Pod 는 어차피 기록이 짧아 빠진다.
func (s *Server) podUse(ctx context.Context, c CostReader, cluster string) (map[string]cost.Usage, error) {
	now := s.now()
	s.costUseMu.Lock()
	cur := s.costUse[cluster]
	s.costUseMu.Unlock()
	if cur != nil && now.Sub(cur.at) < useKeep {
		return cur.byUID, nil
	}
	shared := store.WithScope(context.WithoutCancel(ctx), nil)
	done := s.costFlight.DoChan(cluster, func() (any, error) {
		ctx, cancel := context.WithTimeout(shared, useWait)
		defer cancel()
		uids, err := c.CostPodUIDs(ctx, cluster)
		if err != nil {
			return nil, err
		}
		byUID, err := c.CostUsage(ctx, cluster, uids, now)
		if err != nil {
			s.log.Warn("비용: 사용량을 새로 읽지 못했다", "error", err)
			return nil, err
		}
		s.costUseMu.Lock()
		defer s.costUseMu.Unlock()
		for k, v := range s.costUse {
			if now.Sub(v.at) > useStale {
				delete(s.costUse, k)
			}
		}
		if s.costUse == nil || len(s.costUse) >= useMax {
			s.costUse = map[string]*podUse{}
		}
		s.costUse[cluster] = &podUse{at: now, byUID: byUID}
		return byUID, nil
	})
	if cur != nil && now.Sub(cur.at) < useStale {
		return cur.byUID, nil
	}
	select {
	case r := <-done:
		if r.Err != nil {
			return nil, r.Err
		}
		return r.Val.(map[string]cost.Usage), nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// podNames 는 워크로드 종류마다 그 Pod 이름의 꼬리다 (이름 뒤). 지금은 없는 옛 Pod 도 이 모양으로 묶는다.
var podNames = map[string]string{
	"Deployment":  `-[a-z0-9]+-[a-z0-9]{5}`,
	"StatefulSet": `-[0-9]+`,
	"DaemonSet":   `-[a-z0-9]{5}`,
	"Pod":         ``,
}

// workloadPeaks 는 Pod 마다의 최대를 워크로드("네임스페이스/종류/이름")의 Pod 하나 최대로 묶는다.
// 보는 사람이 볼 수 있는 워크로드(pods 에 있는 것)만 만든다. 이름 모양을 모르는 종류는 빠진다 (24시간 p95 를 쓴다).
func workloadPeaks(pods []cost.Pod, byPod map[string]prom.Peak) map[string]cost.Usage {
	type wl struct {
		key string
		re  *regexp.Regexp
	}
	byNS := map[string][]wl{}
	seen := map[string]bool{}
	for _, p := range pods {
		tail, ok := podNames[p.Workload.Kind]
		key := p.Namespace + "/" + p.Workload.Kind + "/" + p.Workload.Name
		if !ok || seen[key] {
			continue
		}
		seen[key] = true
		byNS[p.Namespace] = append(byNS[p.Namespace], wl{key, regexp.MustCompile("^" + regexp.QuoteMeta(p.Workload.Name) + tail + "$")})
	}
	out := map[string]cost.Usage{}
	for name, pk := range byPod {
		ns, pod, _ := strings.Cut(name, "/")
		for _, w := range byNS[ns] {
			if !w.re.MatchString(pod) {
				continue
			}
			u := out[w.key]
			u.CPU, u.Memory = max(u.CPU, pk.CPU), max(u.Memory, pk.Memory)
			out[w.key] = u
			break
		}
	}
	return out
}
