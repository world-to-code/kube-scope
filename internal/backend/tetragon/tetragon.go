// Package tetragon 은 Loki 에 쌓인 Tetragon 이벤트에서 파드 하나의 보안 이벤트를 읽는다.
//
// Tetragon 은 커널(eBPF)에서 프로세스 실행·파일 쓰기 같은 호출을 보고, 정책에 걸리면 기록하거나(Post) 막는다(Sigkill, Override).
// 그 이벤트(JSON 한 줄)를 표준 출력으로 내보내고, 로그 수집기가 Loki 에 넣는다고 가정한다. 어느 스트림인지는 설정(selector)으로 받는다.
// 질의는 이 패키지가 만든다: 사용자가 쓴 글은 넣지 않고, 파드 이름과 네임스페이스는 이름 규칙을 확인한 뒤 넣는다.
// Loki 가 돌려준 오류 글은 로그에만 남기고 사용자에게는 보이지 않는다.
package tetragon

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
	maxBody  = 16 << 20
	scanMax  = 2000 // 한 번에 읽는 최대 줄 수
	argsMax  = 300  // 명령줄은 이만큼에서 자른다
	maxRange = 6 * time.Hour
)

// ErrUnavailable 은 Loki 를 읽지 못했다는 뜻이다. 자세한 이유는 로그에만 있다.
var ErrUnavailable = errors.New("loki unavailable")

var (
	dnsName  = regexp.MustCompile(`^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$`)
	selector = regexp.MustCompile(`^\{[^{}]{1,400}\}$`)
)

// Client 는 Loki HTTP API 의 query_range 만 쓴다.
type Client struct {
	base     *url.URL
	selector string
	judge    string // 런타임 이상 판단 로그 스트림 (judged.go). 비면 읽지 않는다
	falco    string // Falco 경보 스트림 (falco.go). 비면 읽지 않는다
	audit    string // 쿠버네티스 감사 로그 스트림 (audit.go). 비면 읽지 않는다
	http     *http.Client
}

// New 는 Loki 주소와 Tetragon 이벤트 스트림의 선택자(예: {namespace="kube-system", container="export-stdout"})로 Client 를 만든다.
func New(raw, sel string) (*Client, error) {
	u, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("LOKI_URL 이 올바르지 않다: %q", raw)
	}
	// 비우면 Tetragon 이벤트는 읽지 않고 런타임 판단기 로그(WithJudge)만 읽는다
	if sel != "" && !selector.MatchString(sel) {
		return nil, fmt.Errorf("TETRAGON_LOKI_SELECTOR 는 {레이블=\"값\", ...} 꼴이어야 한다: %q", sel)
	}
	return &Client{base: u, selector: sel, http: &http.Client{Timeout: 15 * time.Second}}, nil
}

// Configured 는 Tetragon 이벤트를 읽도록 설정됐는지 알려 준다.
func (c *Client) Configured() bool { return c != nil && c.selector != "" }

// Event 는 실행 시도 하나다. 같은 시도에 정책 여러 개가 걸리면 하나로 합친다.
type Event struct {
	At        time.Time `json:"at"`
	Policies  []string  `json:"policies"`
	Action    string    `json:"action"`    // SIGKILL: 그 프로세스를 죽였다, OVERRIDE: 그 호출만 실패시켰다, POST: 기록만, EXEC: 실행됨(정책과 무관)
	Hook      string    `json:"hook"`      // 커널 함수
	Process   string    `json:"process"`   // 실행 파일과 인자
	Parent    string    `json:"parent"`    // 부모 프로세스와 인자
	Target    string    `json:"target"`    // 실행·쓰기·권한 변경하려던 파일
	Container string    `json:"container"` // 컨테이너 이름
	UID       *int64    `json:"uid"`       // 프로세스의 사용자 ID
	// Source 는 기록한 곳이다. 빈 값이면 tetragon, kubescope 면 KubeScope 터미널의 감사 기록 (Parent 는 "kubescope-terminal", User 는 친 사람)
	Source string `json:"source,omitempty"`
	User   string `json:"user,omitempty"`
}

// Result 는 파드 하나의 이벤트다. Truncated 면 읽는 줄 수 상한에 걸려 앞의 것이 빠졌을 수 있다.
type Result struct {
	Events    []Event `json:"events"`
	Truncated bool    `json:"truncated"`
}

type proc struct {
	ExecID    string `json:"exec_id"`
	Binary    string `json:"binary"`
	Arguments string `json:"arguments"`
	UID       *int64 `json:"uid"`
	Pod       *struct {
		Namespace string `json:"namespace"`
		Name      string `json:"name"`
		Container *struct {
			Name string `json:"name"`
		} `json:"container"`
	} `json:"pod"`
}

type hookEvent struct {
	Process  proc              `json:"process"`
	Parent   *proc             `json:"parent"`
	Function string            `json:"function_name"`
	Policy   string            `json:"policy_name"`
	Action   string            `json:"action"`
	Args     []json.RawMessage `json:"args"`
}

type line struct {
	Time   time.Time  `json:"time"`
	Kprobe *hookEvent `json:"process_kprobe"`
	LSM    *hookEvent `json:"process_lsm"`
	Exec   *hookEvent `json:"process_exec"`
}

// target 은 이벤트가 겨냥한 파일이다: 실행하려던 파일, 쓰려던 파일, 권한을 바꾸려던 파일.
func target(args []json.RawMessage) string {
	for _, raw := range args {
		var a map[string]json.RawMessage
		if json.Unmarshal(raw, &a) != nil {
			continue
		}
		for _, k := range []string{"linux_binprm_arg", "file_arg", "path_arg"} {
			var v struct {
				Path string `json:"path"`
			}
			if json.Unmarshal(a[k], &v) == nil && v.Path != "" {
				return clip(v.Path)
			}
		}
		// 정책이 문자열로 넘긴 대상 (예: security_bprm_check 의 파일 이름)
		var s string
		if json.Unmarshal(a["string_arg"], &s) == nil && s != "" {
			return clip(s)
		}
	}
	return ""
}

func command(p *proc) string {
	if p == nil {
		return ""
	}
	return clip(strings.TrimSpace(p.Binary + " " + p.Arguments))
}

func clip(s string) string {
	if len(s) > argsMax {
		s = s[:argsMax] + "…"
	}
	return strings.ToValidUTF8(s, "")
}

// Parse 는 Loki 가 준 줄들에서 namespace/pod 의 이벤트를 고른다. 시각 순.
func Parse(lines []string, namespace, pod string) []Event {
	type key struct{ exec, target string }
	seen := map[key]*Event{}
	var order []key
	for _, raw := range lines {
		var l line
		if json.Unmarshal([]byte(raw), &l) != nil {
			continue
		}
		ev, exec := l.Kprobe, false
		if ev == nil {
			ev = l.LSM
		}
		if ev == nil && l.Exec != nil {
			// 정책에 걸리지 않은 실행도 보인다: 공격자가 셸에서 무엇을 쳤는지가 여기 남는다
			ev, exec = l.Exec, true
		}
		if ev == nil || ev.Process.Pod == nil || ev.Process.Pod.Namespace != namespace || ev.Process.Pod.Name != pod {
			continue
		}
		k := key{ev.Process.ExecID, target(ev.Args)}
		action := strings.TrimPrefix(strings.TrimPrefix(ev.Action, "KPROBE_ACTION_"), "LSM_ACTION_")
		if exec {
			action, k.target = "EXEC", "exec"
		}
		if e, ok := seen[k]; ok {
			if ev.Policy != "" && !contains(e.Policies, ev.Policy) {
				e.Policies = append(e.Policies, ev.Policy)
				sort.Strings(e.Policies)
			}
			if rank(action) > rank(e.Action) {
				e.Action = action
			}
			if l.Time.Before(e.At) {
				e.At = l.Time
			}
			continue
		}
		e := &Event{At: l.Time.UTC(), Action: action, Hook: ev.Function, Process: command(&ev.Process), Parent: command(ev.Parent), Target: k.target, UID: ev.Process.UID}
		if exec {
			e.Target, e.Hook = "", "execve"
		}
		if ev.Policy != "" {
			e.Policies = []string{ev.Policy}
		}
		if ev.Process.Pod.Container != nil {
			e.Container = ev.Process.Pod.Container.Name
		}
		seen[k] = e
		order = append(order, k)
	}
	out := make([]Event, 0, len(order))
	for _, k := range order {
		out = append(out, *seen[k])
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

// rank: 막은 것을 기록만 한 것보다 앞에 둔다 (같은 시도에 기록용·차단용 정책이 함께 걸린다).
func rank(a string) int {
	switch a {
	case "SIGKILL":
		return 3
	case "OVERRIDE":
		return 2
	case "POST":
		return 1
	}
	return 0
}

func quote(s string) string { return strconv.Quote(s) }

// Pod 는 from~to 사이의 namespace/pod 이벤트를 읽는다.
func (c *Client) Pod(ctx context.Context, namespace, pod string, from, to time.Time) (Result, error) {
	if !dnsName.MatchString(namespace) || !dnsName.MatchString(pod) {
		return Result{}, fmt.Errorf("이름이 올바르지 않다: %q/%q", namespace, pod)
	}
	if !from.Before(to) || to.Sub(from) > maxRange {
		return Result{}, fmt.Errorf("구간이 올바르지 않다: %s ~ %s", from, to)
	}
	// 줄 거르기는 빠르게 좁히는 용도이고, 정확한 판정은 Parse 가 JSON 으로 한다.
	q := fmt.Sprintf(`%s |= %s |= %s`, c.selector, quote(`"name":"`+pod+`"`), quote(`"namespace":"`+namespace+`"`))
	lines, err := c.lines(ctx, q, from, to, "forward")
	if err != nil {
		return Result{}, err
	}
	return Result{Events: Parse(lines, namespace, pod), Truncated: len(lines) >= scanMax}, nil
}

// lines 는 LogQL q 의 from~to 줄을 scanMax 까지 읽는다.
func (c *Client) lines(ctx context.Context, q string, from, to time.Time, direction string) ([]string, error) {
	v := url.Values{}
	v.Set("query", q)
	v.Set("start", strconv.FormatInt(from.UnixNano(), 10))
	v.Set("end", strconv.FormatInt(to.UnixNano(), 10))
	v.Set("limit", strconv.Itoa(scanMax))
	v.Set("direction", direction)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base.String()+"/loki/api/v1/query_range?"+v.Encode(), nil)
	if err != nil {
		return nil, err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, maxBody))
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: %d %s", ErrUnavailable, res.StatusCode, strings.TrimSpace(string(body[:min(len(body), 300)])))
	}
	var out struct {
		Data struct {
			Result []struct {
				Values [][2]string `json:"values"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("%w: 응답 해석: %v", ErrUnavailable, err)
	}
	var lines []string
	for _, s := range out.Data.Result {
		for _, v := range s.Values {
			lines = append(lines, v[1])
		}
	}
	return lines, nil
}

// Lines 는 다른 연동(예: Hubble 흐름 내보내기)이 같은 Loki 에서 줄을 읽게 한다. sel 은 {레이블="값"} 꼴, contains 는 줄에 들어 있어야 하는 글.
// 오래된 것부터, 최대 2000줄. 두 번째 값이 참이면 상한에 걸렸다.
func (c *Client) Lines(ctx context.Context, sel string, contains []string, from, to time.Time) ([]string, bool, error) {
	if c == nil || c.base == nil {
		return nil, false, ErrUnavailable
	}
	if !selector.MatchString(sel) {
		return nil, false, fmt.Errorf("선택자는 {레이블=\"값\", ...} 꼴이어야 한다: %q", sel)
	}
	q := sel
	for _, s := range contains {
		q += " |= " + quote(s)
	}
	lines, err := c.lines(ctx, q, from, to, "forward")
	if err != nil {
		return nil, false, err
	}
	return lines, len(lines) >= scanMax, nil
}
