package tetragon

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
)

// 런타임 이상 판단(kube-chatops 의 runtime-judge)이 파드 안 세션의 단계를 올릴 때 남기는 로그 한 줄을 읽는다.
// 판단기는 Tetragon 기록으로 세션(밖에서 들어온 셸, 웹 서버가 띄운 셸)마다 점수를 매기고, 0.5 이상이면 이상, 0.8 이상이면 심각으로 올린다.
// 줄 모양: {"at": ..., "step": "flagged", "id": 세션, "namespace", "workload", "pod", "entry", "score", "level", "flaggedAt", "reasons": [...], "commands": [...]}

const (
	judgeMaxRange = 7 * 24 * time.Hour
	maxCommands   = 20
	maxReasons    = 12
)

// Reason 은 점수를 올린 신호 하나다.
type Reason struct {
	Code  string  `json:"code"`
	Score float64 `json:"score"`
	Text  string  `json:"text"`
	Match string  `json:"match"`
}

// Judgement 는 세션 하나의 마지막 판단이다. 같은 세션이 이상 → 심각으로 오르거나 판단 뒤 신호·명령이 더 쌓이면(updated)
// 가장 최근 줄을 남기고, 처음 오른 시각을 FirstAt, 지금 단계로 오른 시각을 FlaggedAt, 가장 최근 줄의 시각을 At 에 둔다.
type Judgement struct {
	Session      string    `json:"session"`
	Namespace    string    `json:"namespace"`
	Pod          string    `json:"pod"`
	Workload     string    `json:"workload"`
	Entry        string    `json:"entry"` // exec: 밖에서 들어온 셸, rce: 웹 서버가 띄운 셸
	Level        string    `json:"level"` // anomalous | critical
	Score        float64   `json:"score"`
	FirstAt      time.Time `json:"firstAt"`
	FlaggedAt    time.Time `json:"flaggedAt"`
	At           time.Time `json:"at"`
	Started      time.Time `json:"started"`
	Last         time.Time `json:"last"`
	SecurityTest bool      `json:"securityTest"`
	Reasons      []Reason  `json:"reasons"`
	Commands     []string  `json:"commands"`
}

type judgeLine struct {
	Step         string    `json:"step"`
	ID           string    `json:"id"`
	Namespace    string    `json:"namespace"`
	Workload     string    `json:"workload"`
	Pod          string    `json:"pod"`
	Entry        string    `json:"entry"`
	Started      time.Time `json:"started"`
	Last         time.Time `json:"last"`
	Score        float64   `json:"score"`
	Level        string    `json:"level"`
	FlaggedAt    time.Time `json:"flaggedAt"`
	UpdatedAt    time.Time `json:"updatedAt"` // step=updated: 판단 뒤 신호·명령이 더 쌓였을 때 (단계는 그대로)
	SecurityTest bool      `json:"securityTest"`
	Reasons      []Reason  `json:"reasons"`
	Commands     []string  `json:"commands"`
}

// WithJudge 는 판단기 로그 스트림의 선택자(예: {namespace="mlops", container="judge"})를 정한다. 비우면 판단을 읽지 않는다.
func (c *Client) WithJudge(sel string) error {
	if sel == "" {
		c.judge = ""
		return nil
	}
	if !selector.MatchString(sel) {
		return fmt.Errorf("RUNTIME_JUDGE_LOKI_SELECTOR 는 {레이블=\"값\", ...} 꼴이어야 한다: %q", sel)
	}
	c.judge = sel
	return nil
}

// JudgeConfigured 는 판단기 로그를 읽도록 설정됐는지 알려 준다.
func (c *Client) JudgeConfigured() bool { return c != nil && c.judge != "" }

// Judged 는 from~to 에 단계가 오른 세션을 최근 것부터 돌려준다. namespace 를 주면 그 네임스페이스의 세션만.
// 두 번째 값이 참이면 읽는 줄 수 상한에 걸려 오래된 것이 빠졌을 수 있다.
func (c *Client) Judged(ctx context.Context, namespace string, from, to time.Time) ([]Judgement, bool, error) {
	if c.judge == "" {
		return nil, false, nil
	}
	if namespace != "" && !dnsName.MatchString(namespace) {
		return nil, false, fmt.Errorf("이름이 올바르지 않다: %q", namespace)
	}
	if !from.Before(to) || to.Sub(from) > judgeMaxRange {
		return nil, false, fmt.Errorf("구간이 올바르지 않다: %s ~ %s", from, to)
	}
	q := fmt.Sprintf(`%s |~ %s`, c.judge, quote(`"step": "(flagged|updated)"`))
	if namespace != "" {
		q += " |= " + quote(`"namespace": "`+namespace+`"`)
	}
	lines, err := c.lines(ctx, q, from, to, "backward")
	if err != nil {
		return nil, false, err
	}
	return ParseJudged(lines, namespace), len(lines) >= scanMax, nil
}

// ParseJudged 는 판단기 로그 줄에서 세션마다 마지막 판단을 만든다. 판단기가 다시 뜨면 같은 단계를 한 번 더 남기므로 세션·단계로 합친다.
func ParseJudged(lines []string, namespace string) []Judgement {
	by := map[string]*Judgement{}
	for _, raw := range lines {
		var l judgeLine
		if json.Unmarshal([]byte(raw), &l) != nil || (l.Step != "flagged" && l.Step != "updated") || l.ID == "" || l.Pod == "" {
			continue
		}
		if (namespace != "" && l.Namespace != namespace) || !dnsName.MatchString(l.Namespace) || !dnsName.MatchString(l.Pod) {
			continue
		}
		flagged, at := l.FlaggedAt.UTC(), l.FlaggedAt.UTC()
		if l.Step == "updated" && !l.UpdatedAt.IsZero() {
			at = l.UpdatedAt.UTC()
		}
		j := by[l.ID]
		if j == nil {
			j = &Judgement{Session: clip(l.ID), Namespace: l.Namespace, Pod: l.Pod, FirstAt: flagged}
			by[l.ID] = j
		}
		if flagged.Before(j.FirstAt) {
			j.FirstAt = flagged
		}
		if !j.At.IsZero() && (at.Before(j.At) || (at.Equal(j.At) && rankLevel(l.Level) <= rankLevel(j.Level))) {
			continue
		}
		j.Workload, j.Entry, j.Level, j.Score, j.At, j.FlaggedAt = clip(l.Workload), l.Entry, l.Level, l.Score, at, flagged
		j.Started, j.Last, j.SecurityTest = l.Started.UTC(), l.Last.UTC(), l.SecurityTest
		j.Reasons = j.Reasons[:0]
		for _, r := range l.Reasons[:min(len(l.Reasons), maxReasons)] {
			j.Reasons = append(j.Reasons, Reason{Code: clip(r.Code), Score: r.Score, Text: clip(r.Text), Match: clip(r.Match)})
		}
		j.Commands = j.Commands[:0]
		cmds := l.Commands[max(0, len(l.Commands)-maxCommands):]
		for _, c := range cmds {
			j.Commands = append(j.Commands, clip(c))
		}
	}
	out := make([]Judgement, 0, len(by))
	for _, j := range by {
		out = append(out, *j)
	}
	slices.SortFunc(out, func(a, b Judgement) int {
		if c := b.At.Compare(a.At); c != 0 {
			return c
		}
		return strings.Compare(a.Session, b.Session)
	})
	return out
}

func rankLevel(l string) int {
	switch l {
	case "critical":
		return 2
	case "anomalous":
		return 1
	}
	return 0
}
