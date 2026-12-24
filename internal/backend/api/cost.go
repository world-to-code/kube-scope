package api

import (
	"context"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/cost"
	"github.com/world-to-code/kube-scope/internal/backend/prom"
)

// CostReader 는 비용 계산의 재료를 읽는다 (store.Store). 저장소가 이것을 갖지 않으면 /api/v1/cost 는 404 다.
type CostReader interface {
	CostInput(ctx context.Context, cluster string, now time.Time) (cost.Input, error)
}

// costReport 는 비용 화면의 전체다. 보는 사람의 범위 안의 Pod·PVC 만 세고, 노드·PV 는 범위가 없는 사람에게만 준다.
func (s *Server) costReport(r *http.Request) (any, error) {
	c, ok := s.store.(CostReader)
	if !ok {
		return nil, &apiError{http.StatusNotFound, "not_found", "비용 화면이 없습니다"}
	}
	in, err := c.CostInput(r.Context(), s.cl(r.Context()), s.now())
	if err != nil {
		return nil, err
	}
	if ns := parseNamespace(r); ns != nil {
		in.Namespace = *ns
	}
	if p := s.promFor(r.Context()); p != nil {
		// 추천은 Prometheus 에 남은 기간(14일까지)의 최대에서 낸다. 읽지 못하면 24시간 p95 로 (로그에만 남긴다)
		if pk, err := s.podPeaks(r.Context(), p); err != nil {
			s.log.Warn("비용: 최대 사용량을 읽지 못해 24시간 p95 로 추천", "error", err)
		} else {
			in.Peaks, in.PeakSince = workloadPeaks(in.Pods, pk.byPod), pk.since
		}
	}
	return cost.Compute(in), nil
}

// peakSpan 은 추천이 보는 가장 긴 기간이다 (설계: 14일 최대 × 1.2).
const peakSpan = 14 * 24 * time.Hour

// peakKeep 은 최대 사용량을 다시 읽지 않고 쓰는 시간이다.
const peakKeep = 5 * time.Minute

type podPeaks struct {
	at    time.Time
	since time.Time
	byPod map[string]prom.Peak
}

func (s *Server) podPeaks(ctx context.Context, p *prom.Client) (*podPeaks, error) {
	s.peakMu.Lock()
	defer s.peakMu.Unlock()
	now := s.now()
	if s.peaks != nil && now.Sub(s.peaks.at) < peakKeep {
		return s.peaks, nil
	}
	byPod, since, err := p.PodPeaks(ctx, now, peakSpan)
	if err != nil {
		return nil, err
	}
	s.peaks = &podPeaks{at: now, since: since, byPod: byPod}
	return s.peaks, nil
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
