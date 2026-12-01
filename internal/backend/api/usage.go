package api

import (
	"net/http"
	"strconv"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	usageSample     = 30 * time.Second // 에이전트가 측정값을 보내는 간격
	usageListRange  = 15 * time.Minute
	usageListPods   = 2000
	usageDetailPods = 30
	usagePoints     = 180 // Pod 하나에 주는 점의 수 (대략)
	usageMaxMinutes = 48 * 60
)

type podUsage struct {
	UID       string `json:"uid"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Deleted   bool   `json:"deleted"`
	// Points 는 [유닉스 초, CPU(마이크로코어), 메모리(바이트)] 다. 줄 것이 많아 배열로 보낸다.
	Points [][3]int64 `json:"points"`
}

type usageResponse struct {
	From        time.Time  `json:"from"`
	To          time.Time  `json:"to"`
	StepSeconds int        `json:"stepSeconds"` // 점 하나가 나타내는 시간. 이 안에서 가장 큰 값을 쓴다
	Truncated   bool       `json:"truncated"`   // 볼 수 있는 Pod 가 더 있다
	Items       []podUsage `json:"items"`
}

func (s *Server) readUsage(r *http.Request, f store.UsageFilter) (any, error) {
	rows, more, err := s.store.PodUsage(r.Context(), s.cluster, f)
	if err != nil {
		return nil, err
	}
	out := usageResponse{From: f.From, To: f.To, StepSeconds: int(f.Step.Seconds()), Truncated: more, Items: make([]podUsage, len(rows))}
	for i, p := range rows {
		points := make([][3]int64, len(p.Points))
		for j, v := range p.Points {
			points[j] = [3]int64{v.At.Unix(), v.CPUMicro, v.MemoryBytes}
		}
		out.Items[i] = podUsage{UID: p.UID, Namespace: p.Namespace, Name: p.Name, Deleted: p.Deleted, Points: points}
	}
	return out, nil
}

// podUsageList 는 목록에 보여 줄 최근 추이다. 지금 있는 Pod 만 준다.
func (s *Server) podUsageList(r *http.Request) (any, error) {
	to := s.now().UTC()
	return s.readUsage(r, store.UsageFilter{Namespace: parseNamespace(r), Alive: true, From: to.Add(-usageListRange), To: to, Step: 2 * usageSample, Pods: usageListPods})
}

// resourceUsage 는 Pod 하나나, 워크로드가 만든 Pod 들의 사용량이다. 볼 수 있는 Pod 만 하나씩 주고 합계는 내지 않는다.
func (s *Server) resourceUsage(r *http.Request) (any, error) {
	to, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	minutes := 60
	if v := r.URL.Query().Get("minutes"); v != "" {
		if minutes, err = strconv.Atoi(v); err != nil || minutes < 5 || minutes > usageMaxMinutes {
			return nil, badRequest("minutes 는 5~%d 이어야 한다: %q", usageMaxMinutes, v)
		}
	}
	uid := r.PathValue("uid")
	if _, err := s.store.ResourceAt(r.Context(), s.cluster, uid, to); err != nil {
		return nil, err
	}
	span := time.Duration(minutes) * time.Minute
	return s.readUsage(r, store.UsageFilter{Root: uid, From: to.Add(-span), To: to, Step: max(usageSample, (span / usagePoints).Truncate(usageSample)), Pods: usageDetailPods})
}
