package tetragon

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const audit = `{"process_kprobe":{"process":{"exec_id":"e1","binary":"/usr/bin/bash","arguments":"-c \"id; sudo -l\"","uid":33,"pod":{"namespace":"demo","name":"p1","container":{"name":"php"}}},"parent":{"binary":"/usr/sbin/php-fpm","arguments":"-F"},"function_name":"security_bprm_check","policy_name":"webshell-audit","action":"KPROBE_ACTION_POST","args":[{"linux_binprm_arg":{"path":"/usr/bin/bash"}}]},"node_name":"n1","time":"2026-12-04T01:41:00.500Z"}`
const block = `{"process_kprobe":{"process":{"exec_id":"e1","binary":"/usr/bin/bash","arguments":"-c \"id; sudo -l\"","uid":33,"pod":{"namespace":"demo","name":"p1","container":{"name":"php"}}},"parent":{"binary":"/usr/sbin/php-fpm","arguments":"-F"},"function_name":"security_bprm_check","policy_name":"privesc-block","action":"KPROBE_ACTION_SIGKILL","args":[{"linux_binprm_arg":{"path":"/usr/bin/bash"}}]},"time":"2026-12-04T01:41:00.400Z"}`
const other = `{"process_kprobe":{"process":{"exec_id":"e2","binary":"/bin/sh","pod":{"namespace":"demo","name":"p10"}},"policy_name":"x","action":"KPROBE_ACTION_SIGKILL"},"time":"2026-12-04T01:42:00Z"}`
const tamper = `{"process_lsm":{"process":{"exec_id":"e3","binary":"/usr/sbin/php-fpm","pod":{"namespace":"demo","name":"p1"}},"function_name":"file_permission","policy_name":"webroot-tamper-block","action":"LSM_ACTION_OVERRIDE","args":[{"file_arg":{"path":"/var/www/html/x.php"}}]},"time":"2026-12-04T01:43:00Z"}`

func TestParse(t *testing.T) {
	got := Parse([]string{audit, block, other, "not json", tamper}, "demo", "p1")
	if len(got) != 2 {
		t.Fatalf("%+v", got)
	}
	e := got[0]
	if e.Action != "SIGKILL" || strings.Join(e.Policies, ",") != "privesc-block,webshell-audit" || e.Process != `/usr/bin/bash -c "id; sudo -l"` ||
		e.Parent != "/usr/sbin/php-fpm -F" || e.Target != "/usr/bin/bash" || e.Container != "php" || e.UID == nil || *e.UID != 33 ||
		!e.At.Equal(time.Date(2026, 12, 4, 1, 41, 0, 400e6, time.UTC)) {
		t.Errorf("합친 시도: %+v", e)
	}
	if got[1].Action != "OVERRIDE" || got[1].Target != "/var/www/html/x.php" {
		t.Errorf("파일 쓰기 거부: %+v", got[1])
	}
}

func TestPod(t *testing.T) {
	var query string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.Query().Get("query")
		_, _ = w.Write([]byte(`{"data":{"result":[{"values":[["1",` + quote(block) + `]]}]}}`))
	}))
	defer srv.Close()
	c, err := New(srv.URL, `{namespace="kube-system", container="export-stdout"}`)
	if err != nil {
		t.Fatal(err)
	}
	from := time.Date(2026, 12, 4, 0, 0, 0, 0, time.UTC)
	r, err := c.Pod(context.Background(), "demo", "p1", from, from.Add(2*time.Hour))
	if err != nil || len(r.Events) != 1 || r.Truncated {
		t.Fatalf("%+v %v", r, err)
	}
	if query != `{namespace="kube-system", container="export-stdout"} |= "\"name\":\"p1\"" |= "\"namespace\":\"demo\""` {
		t.Errorf("질의: %s", query)
	}
	if _, err := c.Pod(context.Background(), "demo", `p1" |~ ".*`, from, from.Add(time.Hour)); err == nil {
		t.Error("이름 규칙에 맞지 않는 파드를 질의에 넣었다")
	}
	if _, err := c.Pod(context.Background(), "demo", "p1", from, from.Add(7*time.Hour)); err == nil {
		t.Error("긴 구간")
	}
	if _, err := New(srv.URL, `x`); err == nil {
		t.Error("선택자 확인")
	}
}

// 실제 모양: privesc 정책은 대상을 string_arg 로 넘기고, 셸에서 친 명령은 process_exec 로 남는다.
func TestParseExecAndStringArg(t *testing.T) {
	pod := `"pod":{"namespace":"demo","name":"p1","container":{"name":"php"}}`
	lines := []string{
		`{"process_exec":{"process":{"exec_id":"x1","binary":"/usr/bin/bash","arguments":"",` + pod + `},"parent":{"binary":"/usr/bin/sh"}},"time":"2026-12-03T16:54:36Z"}`,
		`{"process_kprobe":{"process":{"exec_id":"x1","binary":"/usr/bin/bash",` + pod + `},"parent":{"binary":"/usr/bin/bash"},"policy_name":"privesc-audit","action":"KPROBE_ACTION_POST","args":[{"string_arg":"/usr/bin/su"}]},"time":"2026-12-03T16:54:41Z"}`,
		`{"process_kprobe":{"process":{"exec_id":"x1","binary":"/usr/bin/bash",` + pod + `},"parent":{"binary":"/usr/bin/bash"},"policy_name":"privesc-block","action":"KPROBE_ACTION_SIGKILL","args":[{"string_arg":"/usr/bin/su"}]},"time":"2026-12-03T16:54:41Z"}`,
		`{"process_exec":{"process":{"exec_id":"x2","binary":"/usr/bin/rm","arguments":"-rf /",` + pod + `},"parent":{"binary":"/usr/bin/bash"}},"time":"2026-12-03T16:54:55Z"}`,
	}
	got := Parse(lines, "demo", "p1")
	if len(got) != 3 {
		t.Fatalf("%+v", got)
	}
	if got[0].Action != "EXEC" || got[0].Process != "/usr/bin/bash" || got[0].Target != "" || got[0].Container != "php" {
		t.Errorf("셸 실행: %+v", got[0])
	}
	if got[1].Action != "SIGKILL" || got[1].Target != "/usr/bin/su" || len(got[1].Policies) != 2 {
		t.Errorf("막힌 su: %+v", got[1])
	}
	if got[2].Action != "EXEC" || got[2].Process != "/usr/bin/rm -rf /" {
		t.Errorf("rm: %+v", got[2])
	}
}
