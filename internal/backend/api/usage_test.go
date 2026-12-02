package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/prom"
)

func TestUsage(t *testing.T) {
	f := &fakeReader{rows: sample().Rows}
	_, h := newTestServer(f)
	var got usageResponse
	if code := get(t, h, "/api/v1/usage/pods?namespace=demo", &got); code != 200 || !f.lastUsage.Alive || *f.lastUsage.Namespace != "demo" ||
		f.lastUsage.From != t0.Add(-15*time.Minute) || got.StepSeconds != 60 || !got.Truncated || got.Items[0].Points[0] != [3]int64{t0.Unix(), 1500, 2 << 20} {
		t.Fatalf("%d %+v %+v", code, f.lastUsage, got)
	}
	uid := f.rows[0].UID
	for _, c := range []struct {
		query string
		code  int
		span  time.Duration
		step  time.Duration
	}{
		{"", 200, time.Hour, 30 * time.Second},
		{"?minutes=1440", 200, 24 * time.Hour, 8 * time.Minute},
		{"?minutes=4", 400, 0, 0}, {"?minutes=2881", 400, 0, 0}, {"?minutes=x", 400, 0, 0},
	} {
		code := get(t, h, "/api/v1/resources/"+uid+"/usage"+c.query, nil)
		if l := f.lastUsage; code != c.code || code == 200 && (l.Root != uid || l.Alive || l.To.Sub(l.From) != c.span || l.Step != c.step) {
			t.Errorf("%q: %d %+v", c.query, code, l)
		}
	}
	if code := get(t, h, "/api/v1/resources/none/usage", nil); code != 404 {
		t.Errorf("볼 수 없는 리소스인데 %d", code)
	}
}

func TestUsagePrometheus(t *testing.T) {
	fail := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if fail {
			w.WriteHeader(500)
			_, _ = w.Write([]byte(`{"status":"error","error":"secret detail"}`))
			return
		}
		_ = r.ParseForm()
		label, value := "uid", "11111111_2222_3333_4444_555555555555"
		if strings.Contains(r.Form.Get("query"), "nodename") {
			label, value = "nodename", "node-1"
		}
		fmt.Fprintf(w, `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{%q:%q},"values":[[%d,"0.5"]]}]}}`, label, value, t0.Unix())
	}))
	defer srv.Close()
	c, _ := prom.New(srv.URL)
	f := &fakeReader{rows: sample().Rows}
	s, h := newTestServer(f)
	s.WithPrometheus(c, 48*time.Hour)
	uid := f.rows[0].UID

	// 48시간 안이면 DB 에서, 그보다 앞이 들어가면 Prometheus 에서 읽는다. 7일까지.
	var got usageResponse
	if code := get(t, h, "/api/v1/resources/"+uid+"/usage?minutes=1440", &got); code != 200 || got.Source != "kubescope" {
		t.Fatalf("%d %+v", code, got)
	}
	if code := get(t, h, "/api/v1/resources/"+uid+"/usage?minutes=4320", &got); code != 200 || got.Source != "prometheus" || len(got.Items) != 1 ||
		got.Items[0].Name != "web.1" || got.Items[0].Points[0] != [3]int64{t0.Unix(), 500000, 0} || f.lastUsage.Root != uid || f.lastUsage.Step != 24*time.Minute {
		t.Fatalf("%d %+v %+v", code, got, f.lastUsage)
	}
	if code := get(t, h, "/api/v1/resources/"+uid+"/usage?minutes=10081", nil); code != 400 {
		t.Errorf("7일을 넘었는데 %d", code)
	}
	var nodes struct {
		Items []nodeHistory `json:"items"`
	}
	if code := get(t, h, "/api/v1/usage/nodes/history?minutes=60", &nodes); code != 200 || len(nodes.Items) != 1 || nodes.Items[0].Node != "node-1" {
		t.Fatalf("%d %+v", code, nodes)
	}
	var meta map[string]any
	if get(t, h, "/api/v1/meta", &meta); meta["usageMaxMinutes"] != float64(7*24*60) || meta["nodeHistory"] != true {
		t.Errorf("%+v", meta)
	}

	// Prometheus 의 오류 글은 사용자에게 보이지 않는다.
	fail = true
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/api/v1/usage/nodes/history", nil))
	if rec.Code != 502 || strings.Contains(rec.Body.String(), "secret") {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}

	// Prometheus 가 없으면 노드 추이는 없고, 48시간까지만.
	_, plain := newTestServer(f)
	if code := get(t, plain, "/api/v1/usage/nodes/history", nil); code != 404 {
		t.Errorf("%d", code)
	}
}
