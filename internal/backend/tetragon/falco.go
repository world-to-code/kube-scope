package tetragon

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"time"
)

// Falco 연동: Falco 의 JSON 경보(json_output: true)를 Loki 에서 읽어 Tetragon 이벤트와 같은 모양(Event)으로 바꾼다.
// Tetragon 대신 Falco 를 쓰는 클러스터에서도 격리 경과·재연에 런타임 기록이 들어간다. 선택은 설치 값(integrations.falco)이다.
// 줄 모양: {"time": ..., "rule": ..., "priority": ..., "output": ..., "output_fields": {"k8s.ns.name", "k8s.pod.name", "container.name", "proc.cmdline", "proc.pcmdline", "user.uid", "fd.name", "evt.type"}}

const falcoMaxRange = 6 * time.Hour

// WithFalco 는 Falco 경보 스트림의 선택자를 정한다. 비우면 읽지 않는다.
func (c *Client) WithFalco(sel string) error {
	if sel == "" {
		c.falco = ""
		return nil
	}
	if !selector.MatchString(sel) {
		return fmt.Errorf("FALCO_LOKI_SELECTOR 는 {레이블=\"값\", ...} 꼴이어야 한다: %q", sel)
	}
	c.falco = sel
	return nil
}

// FalcoConfigured 는 Falco 경보를 읽도록 설정됐는지 알려 준다.
func (c *Client) FalcoConfigured() bool { return c != nil && c.falco != "" }

type falcoLine struct {
	Time     time.Time      `json:"time"`
	Rule     string         `json:"rule"`
	Priority string         `json:"priority"`
	Fields   map[string]any `json:"output_fields"`
}

func field(m map[string]any, keys ...string) string {
	for _, k := range keys {
		switch v := m[k].(type) {
		case string:
			return clip(v)
		case float64:
			return strconv.FormatInt(int64(v), 10)
		}
	}
	return ""
}

// ParseFalco 는 Falco 경보 줄 가운데 namespace/pod 의 것을 Event 로 바꾼다. 오래된 것부터.
func ParseFalco(lines []string, namespace, pod string) []Event {
	var out []Event
	for _, raw := range lines {
		var l falcoLine
		if json.Unmarshal([]byte(raw), &l) != nil || l.Rule == "" || l.Time.IsZero() || l.Fields == nil {
			continue
		}
		if field(l.Fields, "k8s.ns.name") != namespace || field(l.Fields, "k8s.pod.name") != pod {
			continue
		}
		e := Event{At: l.Time.UTC(), Policies: []string{clip(l.Rule)}, Action: "FALCO", Hook: field(l.Fields, "evt.type"),
			Process: field(l.Fields, "proc.cmdline", "proc.exepath", "proc.name"), Parent: field(l.Fields, "proc.pcmdline", "proc.pname"),
			Target: field(l.Fields, "fd.name"), Container: field(l.Fields, "container.name", "k8s.container.name"), Source: "falco", User: clip(l.Priority)}
		if u, err := strconv.ParseInt(field(l.Fields, "user.uid"), 10, 64); err == nil {
			e.UID = &u
		}
		out = append(out, e)
	}
	slices.SortStableFunc(out, func(a, b Event) int { return a.At.Compare(b.At) })
	return out
}

// Falco 는 [from, to] 에 namespace/pod 에서 난 Falco 경보를 준다.
func (c *Client) Falco(ctx context.Context, namespace, pod string, from, to time.Time) (Result, error) {
	if !c.FalcoConfigured() {
		return Result{}, nil
	}
	if !dnsName.MatchString(namespace) || !dnsName.MatchString(pod) {
		return Result{}, fmt.Errorf("이름이 올바르지 않다: %q/%q", namespace, pod)
	}
	if !from.Before(to) || to.Sub(from) > falcoMaxRange {
		return Result{}, fmt.Errorf("구간이 올바르지 않다: %s ~ %s", from, to)
	}
	lines, more, err := c.Lines(ctx, c.falco, []string{`"` + namespace + `"`, `"` + pod + `"`}, from, to)
	if err != nil {
		return Result{}, err
	}
	return Result{Events: ParseFalco(lines, namespace, pod), Truncated: more}, nil
}
