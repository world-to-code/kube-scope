package prom

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func matrix(series ...map[string]any) map[string]any {
	return map[string]any{"status": "success", "data": map[string]any{"resultType": "matrix", "result": series}}
}

func TestPodUsage(t *testing.T) {
	var queries []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		q := r.Form.Get("query")
		queries = append(queries, q)
		if r.Form.Get("step") != "60" || r.Form.Get("start") != "1000" || r.Form.Get("end") != "4600" {
			t.Errorf("기간: %v", r.Form)
		}
		v := "0.25"
		if strings.Contains(q, "memory") {
			v = "1048576"
		}
		_ = json.NewEncoder(w).Encode(matrix(
			map[string]any{"metric": map[string]string{"uid": "11111111_2222_3333_4444_555555555555"}, "values": [][2]any{{1060.0, v}, {1000.0, v}}},
			map[string]any{"metric": map[string]string{"uid": "99999999_2222_3333_4444_555555555555"}, "values": [][2]any{{1000.0, v}}}, // 받은 목록에 없다
		))
	}))
	defer srv.Close()
	c, err := New(srv.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	got, err := c.PodUsage(context.Background(), []Pod{{UID: "11111111-2222-3333-4444-555555555555", Namespace: "demo", Name: "web.1"}}, time.Unix(1000, 0), time.Unix(4600, 0), time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || len(got["11111111-2222-3333-4444-555555555555"]) != 2 || got["11111111-2222-3333-4444-555555555555"][0] != (Usage{At: 1000, CPUMicro: 250000, MemoryBytes: 1 << 20}) {
		t.Fatalf("%+v", got)
	}
	if len(queries) != 2 || !strings.Contains(queries[0], `namespace="demo",pod=~"web\\.1"`) || !strings.Contains(queries[0], "[120s]") || !strings.Contains(queries[1], "max_over_time") {
		t.Fatalf("%q", queries)
	}
}

// 스로틀링: 막힌 주기 / 전체 주기의 가장 큰 값, Pod·컨테이너 cgroup 중 큰 것 (uid 로 모은다).
func TestThrottled(t *testing.T) {
	var query string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		query = r.Form.Get("query")
		_ = json.NewEncoder(w).Encode(matrix(
			map[string]any{"metric": map[string]string{"uid": "11111111_2222_3333_4444_555555555555"}, "values": [][2]any{{1000.0, "0.1"}, {1060.0, "0.62"}, {1120.0, "0.3"}}},
			map[string]any{"metric": map[string]string{"uid": "99999999_2222_3333_4444_555555555555"}, "values": [][2]any{{1000.0, "0.9"}}}, // 받은 목록에 없다
		))
	}))
	defer srv.Close()
	c, err := New(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	got, err := c.Throttled(context.Background(), []Pod{{UID: "11111111-2222-3333-4444-555555555555", Namespace: "demo", Name: "web-1"}}, time.Unix(1000, 0), time.Unix(4600, 0), time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got["11111111-2222-3333-4444-555555555555"] != 0.62 {
		t.Fatalf("%+v", got)
	}
	if !strings.Contains(query, "container_cpu_cfs_throttled_periods_total") || !strings.Contains(query, "/ rate(container_cpu_cfs_periods_total") || !strings.Contains(query, `max by (uid)`) {
		t.Fatalf("%s", query)
	}
}

func TestErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(400)
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "error", "error": "parse error"})
	}))
	defer srv.Close()
	c, _ := New(srv.URL)
	if _, err := c.NodeUsage(context.Background(), time.Unix(0, 0), time.Unix(3600, 0), time.Minute); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("%v", err)
	}
	if err := c.Check(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("확인: %v", err)
	}
	if _, err := c.Range(context.Background(), "up", time.Unix(0, 0), time.Unix(86400*30, 0), time.Second); err == nil {
		t.Fatal("점이 너무 많은데 질의했다")
	}
	for _, bad := range []string{"", "ftp://x", "http://", "::"} {
		if _, err := New(bad); err == nil {
			t.Errorf("%q 를 받았다", bad)
		}
	}
}

// PROM_TEST_URL 로 실제 Prometheus 에 질의가 맞는지 본다 (읽기만 한다).
func TestLive(t *testing.T) {
	u := os.Getenv("PROM_TEST_URL")
	if u == "" {
		t.Skip("PROM_TEST_URL 없음")
	}
	c, _ := New(u)
	to := time.Now().Truncate(time.Minute)
	nodes, err := c.NodeUsage(context.Background(), to.Add(-3*time.Hour), to, 5*time.Minute)
	if err != nil || len(nodes) == 0 {
		t.Fatalf("%v %d", err, len(nodes))
	}
	for n, v := range nodes {
		t.Logf("노드 %s: 점 %d, 마지막 %+v", n, len(v), v[len(v)-1])
	}
	if ns, name, uid := os.Getenv("PROM_TEST_NS"), os.Getenv("PROM_TEST_POD"), os.Getenv("PROM_TEST_UID"); uid != "" {
		pods, err := c.PodUsage(context.Background(), []Pod{{UID: uid, Namespace: ns, Name: name}}, to.Add(-72*time.Hour), to, 30*time.Minute)
		if err != nil || len(pods[uid]) == 0 {
			t.Fatalf("%v %+v", err, pods)
		}
		t.Logf("Pod %s: 점 %d, 마지막 %+v", name, len(pods[uid]), pods[uid][len(pods[uid])-1])
	}
}

func TestVolumeUsage(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		q := r.Form.Get("query")
		if r.Form.Get("start") != "1000" || r.Form.Get("end") != "1000" {
			t.Errorf("시각: %v", r.Form)
		}
		v := "850"
		if strings.Contains(q, "capacity") {
			v = "1000"
		}
		_ = json.NewEncoder(w).Encode(matrix(
			map[string]any{"metric": map[string]string{"namespace": "db", "persistentvolumeclaim": "data"}, "values": [][2]any{{1000.0, v}}},
			map[string]any{"metric": map[string]string{"namespace": "", "persistentvolumeclaim": "x"}, "values": [][2]any{{1000.0, v}}},
		))
	}))
	defer srv.Close()
	c, _ := New(srv.URL)
	got, err := c.VolumeUsage(context.Background(), time.Unix(1000, 0))
	if err != nil || len(got) != 1 || got[0] != (Volume{Namespace: "db", Name: "data", UsedBytes: 850, CapacityBytes: 1000}) {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestPodPeaks(t *testing.T) {
	at := time.Unix(2_000_000, 0)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		q := r.Form.Get("query")
		if !strings.Contains(q, "[1209600s:") {
			t.Errorf("기간: %s", q)
		}
		switch {
		case strings.Contains(q, "timestamp"): // 기록은 7일 전부터
			_ = json.NewEncoder(w).Encode(matrix(map[string]any{"metric": map[string]string{}, "values": [][2]any{{2_000_000.0, "1395200"}}}))
		case strings.Contains(q, "cpu"):
			_ = json.NewEncoder(w).Encode(matrix(map[string]any{"metric": map[string]string{"namespace": "shop", "pod": "web-1"}, "values": [][2]any{{2_000_000.0, "0.5"}}}))
		default:
			_ = json.NewEncoder(w).Encode(matrix(
				map[string]any{"metric": map[string]string{"namespace": "shop", "pod": "web-1"}, "values": [][2]any{{2_000_000.0, "1048576"}}},
				map[string]any{"metric": map[string]string{"namespace": "shop", "pod": "web-0"}, "values": [][2]any{{2_000_000.0, "2048"}}},
			))
		}
	}))
	defer srv.Close()
	c, _ := New(srv.URL)
	got, since, err := c.PodPeaks(context.Background(), at, 14*24*time.Hour)
	if err != nil || got["shop/web-1"] != (Peak{CPU: 0.5, Memory: 1048576}) || got["shop/web-0"] != (Peak{Memory: 2048}) || len(got) != 2 {
		t.Fatalf("got %+v, %v", got, err)
	}
	if !since.Equal(time.Unix(1_395_200, 0)) {
		t.Errorf("기록 시작 %v", since)
	}
}
