package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/backend/tetragon"
)

func TestRuntimeJudged(t *testing.T) {
	at := t0.Add(-10 * time.Minute).Format(time.RFC3339Nano)
	line := `{"step": "flagged", "id": "s1", "namespace": "demo", "workload": "web", "pod": "web-1", "entry": "rce", "started": "` + at + `", "last": "` + at +
		`", "score": 1.0, "level": "critical", "flaggedAt": "` + at + `", "securityTest": false, "reasons": [{"code": "signal", "score": 0.5, "text": "kill", "match": "kill -9 7"}], "commands": ["kill -9 7"]}`
	var query string
	loki := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.Query().Get("query")
		b, _ := json.Marshal(map[string]any{"data": map[string]any{"result": []any{map[string]any{"values": [][2]string{{"1", line}}}}}})
		_, _ = w.Write(b)
	}))
	defer loki.Close()
	f := &fakeReader{rows: []store.ResourceRow{{UID: "p1", Kind: "Pod", Namespace: "demo", Name: "web-1", ObservedAt: t0}}}
	s, h := newTestServer(f)
	var got runtimeList
	if code := get(t, h, "/api/v1/security/runtime", &got); code != 200 || got.State != "not_configured" || len(got.Items) != 0 {
		t.Fatalf("Loki 없음: %d %+v", code, got)
	}
	c, err := tetragon.New(loki.URL, `{job="tetragon"}`)
	if err != nil {
		t.Fatal(err)
	}
	s.WithTetragon(c)
	if get(t, h, "/api/v1/security/runtime", &got); got.State != "not_configured" {
		t.Errorf("판단기 선택자가 없으면 읽지 않는다: %+v", got)
	}
	if err := c.WithJudge(`{container="judge"}`); err != nil {
		t.Fatal(err)
	}
	got = runtimeList{}
	if code := get(t, h, "/api/v1/security/runtime?namespace=demo", &got); code != 200 || got.State != "ok" || len(got.Items) != 1 {
		t.Fatalf("%d %+v", code, got)
	}
	it := got.Items[0]
	if it.Ref == nil || it.Ref.UID != "p1" || it.Level != "critical" || it.Reasons[0].Match != "kill -9 7" || len(it.Commands) != 1 {
		t.Errorf("%+v", it)
	}
	if query != `{container="judge"} |~ "\"step\": \"(flagged|updated)\"" |= "\"namespace\": \"demo\""` {
		t.Errorf("질의: %s", query)
	}
	if code := get(t, h, "/api/v1/security/runtime?from="+t0.Add(-8*24*time.Hour).Format(time.RFC3339), nil); code != 400 {
		t.Errorf("7일 넘는 범위: %d", code)
	}
	// 로그 권한이 없으면 명령줄이 든 판단을 빼고 수만 알린다
	none, err := store.NewScope(nil)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, "/api/v1/security/runtime", nil).WithContext(store.WithScope(context.Background(), none))
	res, err := s.runtimeJudged(r)
	if err != nil {
		t.Fatal(err)
	}
	if l := res.(runtimeList); len(l.Items) != 0 || l.Hidden != 1 {
		t.Errorf("권한 없음: %+v", l)
	}
}
