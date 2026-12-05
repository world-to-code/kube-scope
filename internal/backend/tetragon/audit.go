package tetragon

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"time"
)

// 쿠버네티스 감사 로그 연동: API 서버의 감사 기록(audit.k8s.io/v1 Event, 줄마다 JSON)을 Loki 에서 읽어
// 파드에 들어간 exec·attach 를 누가, 무슨 명령으로, 어디서 했는지 Event 로 바꾼다.
// 보안 도구가 없어도 KubeScope 밖(kubectl exec, 다른 대시보드)에서 들어온 셸이 격리 경과에 남는다. 선택은 설치 값(integrations.audit)이다.
// 감사 정책이 pods/exec 를 Metadata 수준 이상으로 남겨야 한다 (명령은 requestURI 의 command= 에 있다).

const auditMaxRange = 6 * time.Hour

// WithAudit 는 감사 로그 스트림의 선택자를 정한다. 비우면 읽지 않는다.
func (c *Client) WithAudit(sel string) error {
	if sel == "" {
		c.audit = ""
		return nil
	}
	if !selector.MatchString(sel) {
		return fmt.Errorf("AUDIT_LOKI_SELECTOR 는 {레이블=\"값\", ...} 꼴이어야 한다: %q", sel)
	}
	c.audit = sel
	return nil
}

// AuditConfigured 는 감사 로그를 읽도록 설정됐는지 알려 준다.
func (c *Client) AuditConfigured() bool { return c != nil && c.audit != "" }

type auditUser struct {
	Username string `json:"username"`
}

type auditLine struct {
	Kind       string     `json:"kind"`
	AuditID    string     `json:"auditID"`
	Stage      string     `json:"stage"`
	RequestURI string     `json:"requestURI"`
	User       auditUser  `json:"user"`
	Imperson   *auditUser `json:"impersonatedUser"`
	SourceIPs  []string   `json:"sourceIPs"`
	UserAgent  string     `json:"userAgent"`
	ObjectRef  struct {
		Resource    string `json:"resource"`
		Namespace   string `json:"namespace"`
		Name        string `json:"name"`
		Subresource string `json:"subresource"`
	} `json:"objectRef"`
	Status *struct {
		Code int `json:"code"`
	} `json:"responseStatus"`
	Received time.Time `json:"requestReceivedTimestamp"`
}

// ParseAudit 는 감사 로그 줄 가운데 namespace/pod 에 들어간 exec·attach 를 Event 로 바꾼다. 오래된 것부터.
// 한 요청이 단계(stage)마다 여러 줄이라 auditID 로 하나만 남긴다. 거절된 요청(4xx·5xx)은 뺀다.
func ParseAudit(lines []string, namespace, pod string) []Event {
	seen := map[string]bool{}
	var out []Event
	for _, raw := range lines {
		var l auditLine
		if json.Unmarshal([]byte(raw), &l) != nil || l.Kind != "Event" || l.Received.IsZero() {
			continue
		}
		o := l.ObjectRef
		if o.Resource != "pods" || (o.Subresource != "exec" && o.Subresource != "attach") || o.Namespace != namespace || o.Name != pod {
			continue
		}
		if l.Status != nil && l.Status.Code >= 400 {
			continue
		}
		if l.AuditID != "" {
			if seen[l.AuditID] {
				continue
			}
			seen[l.AuditID] = true
		}
		who := l.User.Username
		if l.Imperson != nil && l.Imperson.Username != "" {
			who = l.Imperson.Username
		}
		var cmd []string
		var container string
		if u, err := url.Parse(l.RequestURI); err == nil {
			q := u.Query()
			cmd, container = q["command"], q.Get("container")
		}
		via := "kubectl " + o.Subresource
		if ua := l.UserAgent; ua != "" && !strings.HasPrefix(ua, "kubectl") {
			via = o.Subresource + " · " + strings.SplitN(ua, " ", 2)[0]
		}
		if len(l.SourceIPs) > 0 {
			via += " · " + l.SourceIPs[0]
		}
		process := strings.Join(cmd, " ")
		if o.Subresource == "attach" {
			process = "(실행 중인 프로세스에 붙음)"
		}
		out = append(out, Event{At: l.Received.UTC(), Action: "EXEC", Process: clip(process), Parent: "k8s-" + o.Subresource, Target: clip(via),
			Container: clip(container), Source: "audit", User: clip(who)})
	}
	slices.SortStableFunc(out, func(a, b Event) int { return a.At.Compare(b.At) })
	return out
}

// Audit 는 [from, to] 에 namespace/pod 에 들어간 exec·attach 를 감사 로그에서 준다.
func (c *Client) Audit(ctx context.Context, namespace, pod string, from, to time.Time) (Result, error) {
	if !c.AuditConfigured() {
		return Result{}, nil
	}
	if !dnsName.MatchString(namespace) || !dnsName.MatchString(pod) {
		return Result{}, fmt.Errorf("이름이 올바르지 않다: %q/%q", namespace, pod)
	}
	if !from.Before(to) || to.Sub(from) > auditMaxRange {
		return Result{}, fmt.Errorf("구간이 올바르지 않다: %s ~ %s", from, to)
	}
	lines, more, err := c.Lines(ctx, c.audit, []string{`"` + namespace + `"`, `"` + pod + `"`, `"exec"`}, from, to)
	if err != nil {
		return Result{}, err
	}
	// attach 는 위 거르개("exec")에 안 걸리므로 따로 읽지 않는다: attach 는 드물고, 읽는 줄 수를 늘리지 않으려고.
	return Result{Events: ParseAudit(lines, namespace, pod), Truncated: more}, nil
}
