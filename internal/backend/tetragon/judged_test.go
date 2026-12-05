package tetragon

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

func judgeLine1(id, ns, pod, level string, score float64, at string) string {
	return `{"at": "x", "step": "flagged", "id": "` + id + `", "namespace": "` + ns + `", "workload": "web", "pod": "` + pod + `", "entry": "rce",
 "started": "2026-12-05T14:38:35Z", "last": "` + at + `", "score": ` + strconv.FormatFloat(score, 'f', -1, 64) + `, "level": "` + level + `",
 "flaggedAt": "` + at + `", "securityTest": true,
 "reasons": [{"code": "rce", "score": 0.6, "text": "웹 서버가 셸을 띄움 (원격 실행)", "match": ""}], "commands": ["id", "kill -9 $p"]}`
}

func TestParseJudged(t *testing.T) {
	lines := []string{
		judgeLine1("s1", "demo", "web-1", "critical", 1, "2026-12-05T14:38:40Z"),
		judgeLine1("s1", "demo", "web-1", "anomalous", 0.6, "2026-12-05T14:38:35Z"),
		judgeLine1("s1", "demo", "web-1", "critical", 1, "2026-12-05T14:38:40Z"), // 판단기가 다시 떠서 한 번 더
		judgeLine1("s2", "kube-system", "x-1", "critical", 1, "2026-12-05T15:00:00Z"),
		// 판단 뒤 명령이 더 쌓임: 단계는 그대로, 명령이 늘어난 줄이 가장 최근
		`{"step": "updated", "updatedAt": "2026-12-05T14:39:30Z", "id": "s1", "namespace": "demo", "workload": "web", "pod": "web-1", "entry": "rce", "started": "2026-12-05T14:38:35Z",
 "last": "2026-12-05T14:39:30Z", "score": 1, "level": "critical", "flaggedAt": "2026-12-05T14:38:40Z", "reasons": [], "commands": ["id", "kill -9 $p", "history -c"]}`,
		`{"step": "baseline"}`, `not json`,
		judgeLine1("s3", "demo", `p" |= "x`, "critical", 1, "2026-12-05T15:00:00Z"),
	}
	got := ParseJudged(lines, "demo")
	if len(got) != 1 {
		t.Fatalf("%+v", got)
	}
	j := got[0]
	if j.Level != "critical" || j.Score != 1 || !j.FirstAt.Equal(time.Date(2026, 12, 5, 14, 38, 35, 0, time.UTC)) || j.FlaggedAt.Sub(j.FirstAt) != 5*time.Second || j.At.Sub(j.FirstAt) != 55*time.Second {
		t.Errorf("%+v", j)
	}
	if len(j.Commands) != 3 || j.Entry != "rce" {
		t.Errorf("%+v", j)
	}
	if all := ParseJudged(lines, ""); len(all) != 2 || all[0].Namespace != "kube-system" {
		t.Errorf("네임스페이스를 안 주면 모두, 최근 것부터: %+v", all)
	}
}

func TestJudged(t *testing.T) {
	var query, dir string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query, dir = r.URL.Query().Get("query"), r.URL.Query().Get("direction")
		_, _ = w.Write([]byte(`{"data":{"result":[{"values":[["1",` + quote(judgeLine1("s1", "demo", "web-1", "critical", 1, "2026-12-05T14:38:40Z")) + `]]}]}}`))
	}))
	defer srv.Close()
	c, err := New(srv.URL, `{namespace="kube-system", container="export-stdout"}`)
	if err != nil {
		t.Fatal(err)
	}
	from := time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)
	if js, _, err := c.Judged(context.Background(), "demo", from, from.Add(time.Hour)); err != nil || js != nil || c.JudgeConfigured() {
		t.Fatalf("설정 전에는 읽지 않는다: %v %v", js, err)
	}
	if err := c.WithJudge(`{namespace="mlops", container="judge"}`); err != nil {
		t.Fatal(err)
	}
	js, more, err := c.Judged(context.Background(), "demo", from, from.Add(24*time.Hour))
	if err != nil || len(js) != 1 || more {
		t.Fatalf("%+v %v", js, err)
	}
	if query != `{namespace="mlops", container="judge"} |~ "\"step\": \"(flagged|updated)\"" |= "\"namespace\": \"demo\""` || dir != "backward" {
		t.Errorf("질의: %s %s", query, dir)
	}
	if _, _, err := c.Judged(context.Background(), `demo" |~ ".*`, from, from.Add(time.Hour)); err == nil {
		t.Error("이름 규칙에 맞지 않는 네임스페이스")
	}
	if _, _, err := c.Judged(context.Background(), "", from, from.Add(8*24*time.Hour)); err == nil {
		t.Error("긴 구간")
	}
	if err := c.WithJudge("x"); err == nil {
		t.Error("선택자 확인")
	}
}
