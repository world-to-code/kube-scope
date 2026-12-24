// Package prom 은 Prometheus 에서 사용량 추이를 읽는다.
// 백엔드가 보낼 질의는 이 패키지가 만든다. 사용자가 쓴 글은 질의에 넣지 않고, 이름은 정규식 이스케이프해서 넣는다.
// Prometheus 가 돌려준 오류 글은 로그에만 남기고 사용자에게는 보이지 않는다.
package prom

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	maxBody = 32 << 20
	// Prometheus 는 한 질의에 점을 11000개까지 준다. 넉넉히 아래로 잡는다.
	maxPoints = 10000
	// 한 질의에 넣는 Pod 이름 수. 질의가 너무 길어지지 않게 나눈다.
	namesPerQuery = 60
)

// ErrUnavailable 은 Prometheus 를 읽지 못했다는 뜻이다. 자세한 이유는 로그에만 있다.
var ErrUnavailable = errors.New("prometheus unavailable")

// Client 는 Prometheus HTTP API 의 range 질의만 쓴다.
type Client struct {
	base *url.URL
	http *http.Client
}

// New 는 주소(예: http://prometheus.monitoring:9090)로 Client 를 만든다.
func New(raw string) (*Client, error) {
	u, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("PROMETHEUS_URL 이 올바르지 않다: %q", raw)
	}
	return &Client{base: u, http: &http.Client{Timeout: 12 * time.Second}}, nil
}

// Point 는 [유닉스 초, 값] 이다.
type Point struct {
	At    int64
	Value float64
}

// Series 는 by 에 쓴 레이블 값과 점들이다.
type Series struct {
	Labels map[string]string
	Points []Point
}

// Range 는 query_range 를 부른다.
func (c *Client) Range(ctx context.Context, query string, from, to time.Time, step time.Duration) ([]Series, error) {
	if step < time.Second || to.Sub(from)/step > maxPoints {
		return nil, fmt.Errorf("점이 너무 많다: %s / %s", to.Sub(from), step)
	}
	v := url.Values{}
	v.Set("query", query)
	v.Set("start", strconv.FormatInt(from.Unix(), 10))
	v.Set("end", strconv.FormatInt(to.Unix(), 10))
	v.Set("step", strconv.Itoa(int(step.Seconds())))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base.String()+"/api/v1/query_range", strings.NewReader(v.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer res.Body.Close()
	var body struct {
		Status string `json:"status"`
		Error  string `json:"error"`
		Data   struct {
			ResultType string `json:"resultType"`
			Result     []struct {
				Metric map[string]string `json:"metric"`
				Values [][2]any          `json:"values"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, maxBody)).Decode(&body); err != nil {
		return nil, fmt.Errorf("%w: 응답 %d 을 읽지 못함: %v", ErrUnavailable, res.StatusCode, err)
	}
	if body.Status != "success" || body.Data.ResultType != "matrix" {
		return nil, fmt.Errorf("%w: %d %s", ErrUnavailable, res.StatusCode, body.Error)
	}
	out := make([]Series, 0, len(body.Data.Result))
	for _, r := range body.Data.Result {
		s := Series{Labels: r.Metric, Points: make([]Point, 0, len(r.Values))}
		for _, p := range r.Values {
			at, ok := p[0].(float64)
			str, ok2 := p[1].(string)
			if !ok || !ok2 {
				continue
			}
			f, err := strconv.ParseFloat(str, 64)
			if err != nil || f != f { // NaN
				continue
			}
			s.Points = append(s.Points, Point{At: int64(at), Value: f})
		}
		out = append(out, s)
	}
	return out, nil
}

// Pod 는 사용량을 읽을 Pod 하나다.
type Pod struct {
	UID, Namespace, Name string
}

// Usage 는 한 시각의 CPU(마이크로코어)와 메모리(바이트)다.
type Usage struct {
	At          int64
	CPUMicro    int64
	MemoryBytes int64
}

// cgroup 경로의 Pod UID. systemd 드라이버는 _ 로, cgroupfs 는 - 로 쓴다.
var uidInID = `.*pod([0-9a-f]{8}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{4}[-_][0-9a-f]{12}).*`

// Window 는 rate 와 max_over_time 의 창이다. 수집 간격(보통 30초)의 네 배보다 짧으면 점이 비므로 그보다 길게 잡는다.
func Window(step time.Duration) string {
	return fmt.Sprintf("%ds", int(max(step, 2*time.Minute).Seconds()))
}

// PodUsage 는 Pod 마다 컨테이너를 더한 CPU 와 메모리(창 안의 가장 큰 값)를 준다. 열쇠는 UID 다.
// 같은 이름의 Pod 가 다시 만들어져도 cgroup 의 UID 로 나눈다. 받은 목록에 없는 UID 의 값은 버린다.
func (c *Client) PodUsage(ctx context.Context, pods []Pod, from, to time.Time, step time.Duration) (map[string][]Usage, error) {
	want := map[string]bool{}
	byNS := map[string][]string{}
	for _, p := range pods {
		want[p.UID] = true
		byNS[p.Namespace] = append(byNS[p.Namespace], p.Name)
	}
	cpu := map[string]map[int64]float64{}
	mem := map[string]map[int64]float64{}
	w := Window(step)
	nss := make([]string, 0, len(byNS))
	for ns := range byNS {
		nss = append(nss, ns)
	}
	sort.Strings(nss)
	for _, ns := range nss {
		names := uniq(byNS[ns])
		for i := 0; i < len(names); i += namesPerQuery {
			sel := fmt.Sprintf(`namespace=%q,pod=~%q,container!="",container!="POD"`, ns, alternation(names[i:min(i+namesPerQuery, len(names))]))
			byUID := func(expr string) string {
				return fmt.Sprintf(`sum by (uid) (label_replace(%s, "uid", "$1", "id", %q))`, expr, uidInID)
			}
			for _, q := range []struct {
				expr string
				into map[string]map[int64]float64
			}{
				{byUID(fmt.Sprintf(`rate(container_cpu_usage_seconds_total{%s}[%s])`, sel, w)), cpu},
				{byUID(fmt.Sprintf(`max_over_time(container_memory_working_set_bytes{%s}[%s])`, sel, w)), mem},
			} {
				series, err := c.Range(ctx, q.expr, from, to, step)
				if err != nil {
					return nil, err
				}
				for _, s := range series {
					uid := strings.ReplaceAll(s.Labels["uid"], "_", "-")
					if !want[uid] {
						continue
					}
					m := q.into[uid]
					if m == nil {
						m = map[int64]float64{}
						q.into[uid] = m
					}
					for _, p := range s.Points {
						m[p.At] = p.Value
					}
				}
			}
		}
	}
	out := map[string][]Usage{}
	for uid, m := range cpu {
		for at, v := range m {
			out[uid] = append(out[uid], Usage{At: at, CPUMicro: int64(v * 1e6), MemoryBytes: int64(mem[uid][at])})
		}
	}
	for uid, m := range mem {
		for at, v := range m {
			if _, ok := cpu[uid][at]; !ok {
				out[uid] = append(out[uid], Usage{At: at, MemoryBytes: int64(v)})
			}
		}
	}
	for uid := range out {
		sort.Slice(out[uid], func(i, j int) bool { return out[uid][i].At < out[uid][j].At })
	}
	return out, nil
}

// Throttled 는 Pod 마다 구간 안에서 CPU 가 한도에 막힌 비율(막힌 주기 / 전체 주기)의 가장 큰 값이다 (0~1). 열쇠는 UID 다.
// CPU 한도가 없는 Pod 는 cgroup 주기가 없어 결과에 없다. cadvisor 는 Pod·컨테이너 cgroup 을 모두 내므로 그중 큰 값을 쓴다.
func (c *Client) Throttled(ctx context.Context, pods []Pod, from, to time.Time, step time.Duration) (map[string]float64, error) {
	want := map[string]bool{}
	byNS := map[string][]string{}
	for _, p := range pods {
		want[p.UID] = true
		byNS[p.Namespace] = append(byNS[p.Namespace], p.Name)
	}
	nss := make([]string, 0, len(byNS))
	for ns := range byNS {
		nss = append(nss, ns)
	}
	sort.Strings(nss)
	w := Window(step)
	out := map[string]float64{}
	for _, ns := range nss {
		names := uniq(byNS[ns])
		for i := 0; i < len(names); i += namesPerQuery {
			sel := fmt.Sprintf(`namespace=%q,pod=~%q`, ns, alternation(names[i:min(i+namesPerQuery, len(names))]))
			expr := fmt.Sprintf(`max by (uid) (label_replace(rate(container_cpu_cfs_throttled_periods_total{%[1]s}[%[2]s]) / rate(container_cpu_cfs_periods_total{%[1]s}[%[2]s]), "uid", "$1", "id", %[3]q))`, sel, w, uidInID)
			series, err := c.Range(ctx, expr, from, to, step)
			if err != nil {
				return nil, err
			}
			for _, s := range series {
				uid := strings.ReplaceAll(s.Labels["uid"], "_", "-")
				if !want[uid] {
					continue
				}
				for _, p := range s.Points {
					if p.Value > out[uid] && p.Value <= 1 {
						out[uid] = p.Value
					}
				}
			}
		}
	}
	return out, nil
}

// NodeUsage 는 노드마다 CPU(idle, iowait, steal 을 뺀 사용)와 메모리(전체 - 쓸 수 있는 것)다.
// node-exporter 의 instance 를 node_uname_info 의 nodename 으로 바꾼다. 열쇠는 nodename 이다.
func (c *Client) NodeUsage(ctx context.Context, from, to time.Time, step time.Duration) (map[string][]Usage, error) {
	w := Window(step)
	join := `* on (instance) group_left (nodename) node_uname_info`
	queries := []string{
		fmt.Sprintf(`sum by (nodename) (rate(node_cpu_seconds_total{mode!~"idle|iowait|steal"}[%s]) %s)`, w, join),
		fmt.Sprintf(`max by (nodename) (max_over_time((node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes)[%s:]) %s)`, w, join),
	}
	vals := [2]map[string]map[int64]float64{{}, {}}
	for i, q := range queries {
		series, err := c.Range(ctx, q, from, to, step)
		if err != nil {
			return nil, err
		}
		for _, s := range series {
			node := s.Labels["nodename"]
			if node == "" {
				continue
			}
			m := map[int64]float64{}
			for _, p := range s.Points {
				m[p.At] = p.Value
			}
			vals[i][node] = m
		}
	}
	out := map[string][]Usage{}
	for node, m := range vals[0] {
		for at, v := range m {
			out[node] = append(out[node], Usage{At: at, CPUMicro: int64(v * 1e6), MemoryBytes: int64(vals[1][node][at])})
		}
	}
	for node, m := range vals[1] {
		if _, ok := vals[0][node]; ok {
			continue
		}
		for at, v := range m {
			out[node] = append(out[node], Usage{At: at, MemoryBytes: int64(v)})
		}
	}
	for node := range out {
		sort.Slice(out[node], func(i, j int) bool { return out[node][i].At < out[node][j].At })
	}
	return out, nil
}

func uniq(v []string) []string {
	sort.Strings(v)
	out := v[:0]
	for i, s := range v {
		if i == 0 || s != v[i-1] {
			out = append(out, s)
		}
	}
	return out
}

// alternation 은 이름들을 그대로 맞추는 정규식이다. Prometheus 는 정규식 전체가 맞아야 한다.
func alternation(names []string) string {
	q := make([]string, len(names))
	for i, n := range names {
		q[i] = regexp.QuoteMeta(n)
	}
	return strings.Join(q, "|")
}

// Check 는 Prometheus 에 닿는지 본다. 시작할 때 한 번 불러 로그로 알린다 (네트워크 정책이 막고 있으면 여기서 드러난다).
func (c *Client) Check(ctx context.Context) error {
	now := time.Now()
	_, err := c.Range(ctx, "vector(1)", now.Add(-time.Minute), now, time.Minute)
	return err
}

// Volume 은 PVC 하나의 쓴 양과 크기(바이트)다. kubelet 이 붙여 둔 볼륨만 있다.
type Volume struct {
	Namespace, Name string
	UsedBytes       int64
	CapacityBytes   int64
}

// VolumeUsage 는 kubelet 의 볼륨 지표(kubelet_volume_stats_*)로 PVC 마다 쓴 양과 크기를 준다.
// 질의에 사용자가 쓴 글은 넣지 않는다. 거르기는 부르는 쪽이 한다.
func (c *Client) VolumeUsage(ctx context.Context, at time.Time) ([]Volume, error) {
	read := func(metric string) (map[[2]string]int64, error) {
		series, err := c.Range(ctx, fmt.Sprintf("max by (namespace, persistentvolumeclaim) (last_over_time(%s[10m]))", metric), at, at, time.Minute)
		if err != nil {
			return nil, err
		}
		out := map[[2]string]int64{}
		for _, s := range series {
			ns, name := s.Labels["namespace"], s.Labels["persistentvolumeclaim"]
			if ns == "" || name == "" || len(s.Points) == 0 {
				continue
			}
			out[[2]string{ns, name}] = int64(s.Points[len(s.Points)-1].Value)
		}
		return out, nil
	}
	used, err := read("kubelet_volume_stats_used_bytes")
	if err != nil {
		return nil, err
	}
	capacity, err := read("kubelet_volume_stats_capacity_bytes")
	if err != nil {
		return nil, err
	}
	out := make([]Volume, 0, len(used))
	for k, u := range used {
		out = append(out, Volume{Namespace: k[0], Name: k[1], UsedBytes: u, CapacityBytes: capacity[k]})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

// Peak 는 한 Pod 의 구간 안 가장 큰 사용량이다 (컨테이너를 더한 값). CPU 는 코어, 메모리는 바이트다.
type Peak struct {
	CPU    float64
	Memory float64
}

// peakStep 은 최대값을 찾을 때 훑는 간격이다. rate 창과 같아 짧은 튐도 5분 평균으로는 잡힌다.
const peakStep = 5 * time.Minute

// PodPeaks 는 at 까지 span 동안 Pod 마다(열쇠 "네임스페이스/이름") 가장 큰 CPU·메모리 사용량과,
// Prometheus 에 남은 가장 이른 기록 시각을 준다 (span 보다 기록이 짧으면 그만큼만 본 것이다).
// 이름으로 묶으므로 지금은 없는 옛 Pod 도 들어 있다. 거르기와 워크로드 묶기는 부르는 쪽이 한다.
func (c *Client) PodPeaks(ctx context.Context, at time.Time, span time.Duration) (map[string]Peak, time.Time, error) {
	rng := fmt.Sprintf("[%ds:%ds]", int(span.Seconds()), int(peakStep.Seconds()))
	sel := `container!="",container!="POD"`
	queries := []string{
		fmt.Sprintf(`max by (namespace, pod) (max_over_time(sum by (namespace, pod) (rate(container_cpu_usage_seconds_total{%s}[%ds]))%s))`, sel, int(peakStep.Seconds()), rng),
		fmt.Sprintf(`max by (namespace, pod) (max_over_time(sum by (namespace, pod) (container_memory_working_set_bytes{%s})%s))`, sel, rng),
	}
	out := map[string]Peak{}
	for i, q := range queries {
		series, err := c.Range(ctx, q, at, at, time.Minute)
		if err != nil {
			return nil, time.Time{}, err
		}
		for _, s := range series {
			ns, pod := s.Labels["namespace"], s.Labels["pod"]
			if ns == "" || pod == "" || len(s.Points) == 0 {
				continue
			}
			p := out[ns+"/"+pod]
			if i == 0 {
				p.CPU = s.Points[len(s.Points)-1].Value
			} else {
				p.Memory = s.Points[len(s.Points)-1].Value
			}
			out[ns+"/"+pod] = p
		}
	}
	first, err := c.Range(ctx, fmt.Sprintf(`min(min_over_time(timestamp(sum(container_memory_working_set_bytes{%s}))[%ds:1h]))`, sel, int(span.Seconds())), at, at, time.Minute)
	if err != nil {
		return nil, time.Time{}, err
	}
	since := at.Add(-span)
	if len(first) > 0 && len(first[0].Points) > 0 {
		if t := time.Unix(int64(first[0].Points[0].Value), 0); t.After(since) {
			since = t
		}
	}
	return out, since, nil
}
