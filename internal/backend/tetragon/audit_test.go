package tetragon

import "testing"

func TestParseAudit(t *testing.T) {
	ex := func(id, stage, ns, pod string, code int, ua string) string {
		return `{"kind":"Event","apiVersion":"audit.k8s.io/v1","level":"Metadata","auditID":"` + id + `","stage":"` + stage + `",` +
			`"requestURI":"/api/v1/namespaces/` + ns + `/pods/` + pod + `/exec?command=sh&command=-c&command=id&container=web&stdin=true&tty=true",` +
			`"verb":"create","user":{"username":"kim@example.com"},"sourceIPs":["10.0.0.7"],"userAgent":"` + ua + `",` +
			`"objectRef":{"resource":"pods","namespace":"` + ns + `","name":"` + pod + `","subresource":"exec","apiVersion":"v1"},` +
			`"responseStatus":{"code":` + itoa(code) + `},"requestReceivedTimestamp":"2026-12-06T01:00:0` + id + `Z"}`
	}
	lines := []string{
		ex("1", "ResponseStarted", "demo", "web-1", 101, "kubectl/v1.33.0 (linux/amd64)"),
		ex("1", "ResponseComplete", "demo", "web-1", 101, "kubectl/v1.33.0 (linux/amd64)"), // 같은 요청의 다음 단계
		ex("2", "ResponseComplete", "demo", "web-1", 403, "kubectl/v1.33.0"),               // 거절됨
		ex("3", "ResponseStarted", "demo", "web-10", 101, "kubectl/v1.33.0"),               // 다른 파드
		ex("4", "ResponseStarted", "demo", "web-1", 101, "k9s/0.40 (linux)"),
		`{"kind":"Event","objectRef":{"resource":"pods","namespace":"demo","name":"web-1"},"requestReceivedTimestamp":"2026-12-06T01:00:05Z"}`, // exec 아님
		`not json`,
	}
	got := ParseAudit(lines, "demo", "web-1")
	if len(got) != 2 {
		t.Fatalf("%+v", got)
	}
	e := got[0]
	if e.Process != "sh -c id" || e.Container != "web" || e.User != "kim@example.com" || e.Source != "audit" || e.Parent != "k8s-exec" || e.Target != "kubectl exec · 10.0.0.7" {
		t.Fatalf("%+v", e)
	}
	if got[1].Target != "exec · k9s/0.40 · 10.0.0.7" {
		t.Fatalf("%+v", got[1])
	}
}

func itoa(n int) string {
	s := ""
	for ; n > 0; n /= 10 {
		s = string(rune('0'+n%10)) + s
	}
	return s
}
