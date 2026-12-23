package api

import (
	"context"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/prom"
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
	// Source 는 kubescope(에이전트가 모은 값, 구간의 가장 큰 값) 또는 prometheus(구간 끝의 값과 창 안의 평균 CPU)다.
	Source string `json:"source"`
}

// usageMaxMinutes 는 사용량을 볼 수 있는 가장 긴 기간이다. Prometheus 가 있으면 KubeScope 의 보존 기간까지다.
func (s *Server) usageMaxMinutes(ctx context.Context) int {
	if s.promFor(ctx) != nil && s.retentionDays*24*60 > usageMaxMinutes {
		return s.retentionDays * 24 * 60
	}
	return usageMaxMinutes
}

// promFailed 는 Prometheus 오류를 로그에만 남기고 사용자에게는 짧게 알린다.
func (s *Server) promFailed(r *http.Request, err error) error {
	if errors.Is(err, r.Context().Err()) && r.Context().Err() != nil {
		return err
	}
	s.log.Warn("Prometheus 조회 실패", "path", r.URL.Path, "error", err)
	return &apiError{http.StatusBadGateway, "usage_unavailable", "사용량 기록(Prometheus)을 읽지 못했습니다"}
}

// readPromUsage 는 볼 수 있는 Pod 를 DB 에서 고른 뒤 그 Pod 들의 사용량만 Prometheus 에서 읽는다.
func (s *Server) readPromUsage(r *http.Request, f store.UsageFilter) (any, error) {
	pods, more, err := s.store.UsagePods(r.Context(), s.cl(r.Context()), f)
	if err != nil {
		return nil, err
	}
	out := usageResponse{From: f.From, To: f.To, StepSeconds: int(f.Step.Seconds()), Truncated: more, Items: []podUsage{}, Source: "prometheus"}
	if len(pods) == 0 {
		return out, nil
	}
	refs := make([]prom.Pod, len(pods))
	for i, p := range pods {
		refs[i] = prom.Pod{UID: p.UID, Namespace: p.Namespace, Name: p.Name}
	}
	got, err := s.prom.PodUsage(r.Context(), refs, f.From, f.To, f.Step)
	if err != nil {
		return nil, s.promFailed(r, err)
	}
	for _, p := range pods {
		values := got[p.UID]
		if len(values) == 0 {
			continue
		}
		points := make([][3]int64, len(values))
		for j, v := range values {
			points[j] = [3]int64{v.At, v.CPUMicro, v.MemoryBytes}
		}
		out.Items = append(out.Items, podUsage{UID: p.UID, Namespace: p.Namespace, Name: p.Name, Deleted: p.Deleted, Points: points})
	}
	return out, nil
}

func (s *Server) readUsage(r *http.Request, f store.UsageFilter) (any, error) {
	rows, more, err := s.store.PodUsage(r.Context(), s.cl(r.Context()), f)
	if err != nil {
		return nil, err
	}
	out := usageResponse{From: f.From, To: f.To, StepSeconds: int(f.Step.Seconds()), Truncated: more, Items: make([]podUsage, len(rows)), Source: "kubescope"}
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
		if minutes, err = strconv.Atoi(v); err != nil || minutes < 5 || minutes > s.usageMaxMinutes(r.Context()) {
			return nil, badRequest("minutes 는 5~%d 이어야 한다: %q", s.usageMaxMinutes(r.Context()), v)
		}
	}
	uid := r.PathValue("uid")
	if _, err := s.store.ResourceAt(r.Context(), s.cl(r.Context()), uid, to); err != nil {
		return nil, err
	}
	span := time.Duration(minutes) * time.Minute
	f := store.UsageFilter{Root: uid, From: to.Add(-span), To: to, Step: max(usageSample, (span / usagePoints).Truncate(usageSample)), Pods: usageDetailPods}
	// DB 에는 usageKeep 동안만 남는다. 그보다 앞이 들어가면 Prometheus 에서 읽는다.
	if s.promFor(r.Context()) != nil && f.From.Before(s.now().Add(-s.usageKeep+usageSample)) {
		return s.readPromUsage(r, f)
	}
	return s.readUsage(r, f)
}

type nodeHistory struct {
	Node   string     `json:"node"`
	Points [][3]int64 `json:"points"`
}

// nodeHistory 는 노드마다의 CPU·메모리 추이다. Prometheus 가 있어야 하고, 볼 수 있는 노드만 준다.
func (s *Server) nodeHistory(r *http.Request) (any, error) {
	if s.promFor(r.Context()) == nil {
		return nil, &apiError{http.StatusNotFound, "not_configured", "노드 사용 추이는 Prometheus 를 연결해야 볼 수 있습니다"}
	}
	minutes := 360
	if v := r.URL.Query().Get("minutes"); v != "" {
		var err error
		if minutes, err = strconv.Atoi(v); err != nil || minutes < 15 || minutes > s.usageMaxMinutes(r.Context()) {
			return nil, badRequest("minutes 는 15~%d 이어야 한다: %q", s.usageMaxMinutes(r.Context()), v)
		}
	}
	to := s.now().UTC().Truncate(usageSample)
	span := time.Duration(minutes) * time.Minute
	step := max(usageSample, (span / usagePoints).Truncate(usageSample))
	got, err := s.prom.NodeUsage(r.Context(), to.Add(-span), to, step)
	if err != nil {
		return nil, s.promFailed(r, err)
	}
	scope := store.ScopeFrom(r.Context())
	items := []nodeHistory{}
	for node, values := range got {
		if !scope.Sees(store.View, "Node", "", node) {
			continue
		}
		points := make([][3]int64, len(values))
		for j, v := range values {
			points[j] = [3]int64{v.At, v.CPUMicro, v.MemoryBytes}
		}
		items = append(items, nodeHistory{Node: node, Points: points})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Node < items[j].Node })
	return map[string]any{"from": to.Add(-span), "to": to, "stepSeconds": int(step.Seconds()), "items": items}, nil
}

// VolumeUsage 는 PVC 하나의 쓴 양과 크기(바이트)다.
type VolumeUsage struct {
	Namespace     string `json:"namespace"`
	Name          string `json:"name"`
	UsedBytes     int64  `json:"usedBytes"`
	CapacityBytes int64  `json:"capacityBytes"`
}

// volumeUsage 는 PVC 사용량(kubelet 볼륨 지표)이다. Prometheus 가 있을 때만, 볼 수 있는 PVC 만 준다.
func (s *Server) volumeUsage(r *http.Request) (any, error) {
	out := []VolumeUsage{}
	p := s.promFor(r.Context())
	if p == nil {
		return map[string]any{"items": out, "source": ""}, nil
	}
	got, err := p.VolumeUsage(r.Context(), s.now().UTC())
	if err != nil {
		return nil, s.promFailed(r, err)
	}
	scope, ns := store.ScopeFrom(r.Context()), parseNamespace(r)
	for _, v := range got {
		if (ns != nil && *ns != v.Namespace) || !scope.Sees(store.View, "PersistentVolumeClaim", v.Namespace, v.Name) {
			continue
		}
		out = append(out, VolumeUsage(v))
	}
	return map[string]any{"items": out, "source": "prometheus"}, nil
}

// promFor 는 고른 클러스터의 Prometheus 다. 연결한 Prometheus 는 자기 클러스터의 것이라 다른 클러스터에는 없다.
func (s *Server) promFor(ctx context.Context) *prom.Client {
	if s.cl(ctx) != s.cluster {
		return nil
	}
	return s.prom
}
