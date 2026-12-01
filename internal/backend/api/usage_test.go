package api

import (
	"testing"
	"time"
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
