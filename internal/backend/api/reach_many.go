package api

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 여러 곳을 한꺼번에: 네임스페이스끼리의 통신 표와, 주소 여러 개를 워크로드마다 시험한 결과.

const (
	maxTestSources = 20
	maxTestTargets = 10
	maxTestRows    = 300
)

// ReachCell 은 두 묶음 사이의 워크로드 쌍을 판정마다 센 것이다. 나머지는 막힌 것이다.
type ReachCell struct {
	Pairs   int `json:"pairs"`
	Open    int `json:"open"`    // 모든 포트가 통한다
	Limited int `json:"limited"` // 정해진 포트만 통하거나 Pod 마다 다르다
	Unknown int `json:"unknown"`
}

func (c *ReachCell) add(verdict string) {
	c.Pairs++
	switch verdict {
	case reachAllow:
		c.Open++
	case reachLimited, reachMixed:
		c.Limited++
	case reachUnknown:
		c.Unknown++
	}
}

// ReachRow 는 표의 한 줄이다. Out·In 은 ReachMatrix.Namespaces 와 차례가 같다.
type ReachRow struct {
	Target     ResourceRef   `json:"target"`
	Workloads  int           `json:"workloads"`
	Out        []ReachCell   `json:"out"`
	In         []ReachCell   `json:"in"`
	OutsideOut *ReachOutside `json:"outsideOut"`
	OutsideIn  *ReachOutside `json:"outsideIn"`
}

// ReachMatrix 는 네임스페이스(또는 한 네임스페이스의 워크로드)마다 어느 네임스페이스와 통하는지다.
type ReachMatrix struct {
	At         time.Time  `json:"at"`
	Collected  bool       `json:"collected"`
	Namespaces []string   `json:"namespaces"`
	Rows       []ReachRow `json:"rows"`
}

// ReachMatrix 는 namespace 가 nil 이면 줄이 네임스페이스, 아니면 그 안의 워크로드다.
func (s *State) ReachMatrix(namespace *string) ReachMatrix {
	m := newReachModel(s)
	groups := m.groups()
	out := ReachMatrix{At: s.At, Collected: m.collected, Namespaces: []string{}, Rows: []ReachRow{}}
	column := map[string]int{}
	for _, g := range groups { // 네임스페이스 차례로 늘어서 있다
		if _, ok := column[g.target.Namespace]; !ok {
			column[g.target.Namespace] = len(out.Namespaces)
			out.Namespaces = append(out.Namespaces, g.target.Namespace)
		}
	}
	row := func(target ResourceRef, whole *reachGroup) *ReachRow {
		n := len(out.Namespaces)
		out.Rows = append(out.Rows, ReachRow{Target: target, Out: make([]ReachCell, n), In: make([]ReachCell, n),
			OutsideOut: m.groupOutside(whole, false), OutsideIn: m.groupOutside(whole, true)})
		return &out.Rows[len(out.Rows)-1]
	}
	if namespace != nil {
		for _, g := range groups {
			if g.target.Namespace != *namespace {
				continue
			}
			r := row(g.target, g)
			r.Workloads = 1
			for _, o := range groups {
				if o != g {
					i := column[o.target.Namespace]
					r.Out[i].add(m.groupBetween(g, o, nil).verdict)
					r.In[i].add(m.groupBetween(o, g, nil).verdict)
				}
			}
		}
		return out
	}
	for _, ns := range out.Namespaces {
		whole := namespaceGroup(groups, ns)
		row(whole.target, whole)
	}
	for _, g := range groups {
		i := column[g.target.Namespace]
		out.Rows[i].Workloads++
		for _, o := range groups {
			if o != g {
				j, v := column[o.target.Namespace], m.groupBetween(g, o, nil).verdict
				out.Rows[i].Out[j].add(v)
				out.Rows[j].In[i].add(v)
			}
		}
	}
	return out
}

func (s *Server) reachMatrix(r *http.Request) (any, error) {
	st, err := s.reachState(r)
	if err != nil {
		return nil, err
	}
	return st.ReachMatrix(parseNamespace(r)), nil
}

// ── 주소 시험 ─────────────────────────────────────────────────────────────────

// ReachTestCell 은 워크로드 하나에서 주소 하나로 보내는 요청의 판정이다.
type ReachTestCell struct {
	Verdict string     `json:"verdict"`
	Stop    *ReachStep `json:"stop"` // 판정을 정한 관문. 막히지 않았으면 null
}

// ReachTestRow 는 보내는 워크로드 하나다. After 는 정책을 같이 보냈을 때만 있다.
type ReachTestRow struct {
	From   ResourceRef     `json:"from"`
	Pods   int             `json:"pods"`
	Before []ReachTestCell `json:"before"`
	After  []ReachTestCell `json:"after"`
}

// ReachTest 는 주소 여러 개를 워크로드마다 시험한 결과다.
type ReachTest struct {
	At      time.Time      `json:"at"`
	Targets []ReachTo      `json:"targets"` // 물어본 차례
	Rows    []ReachTestRow `json:"rows"`
	Omitted int            `json:"omitted"` // 워크로드가 많아 싣지 못한 수
	// 정책을 같이 보냈을 때
	Policies []PreviewPolicy `json:"policies"`
	Impact   *ReachImpact    `json:"impact"`
}

func testCell(c ReachCheck) ReachTestCell {
	out := ReachTestCell{Verdict: c.Verdict}
	if c.Verdict == reachAllow {
		return out
	}
	for _, want := range []string{c.Verdict, reachDeny, reachUnknown, reachLimited} { // mixed 처럼 관문과 다를 수 있다
		if i := slices.IndexFunc(c.Steps, func(s ReachStep) bool { return s.Verdict == want }); i >= 0 {
			out.Stop = &c.Steps[i]
			return out
		}
	}
	return out
}

func (s *Server) reachTest(r *http.Request) (any, error) {
	var in struct {
		From    []string      `json:"from"` // ns:이름 이면 그 네임스페이스의 워크로드마다, 아니면 워크로드나 Pod 의 uid
		Targets []reachTarget `json:"targets"`
		YAML    string        `json:"yaml"`
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxPreviewBytes+1))
	if err != nil {
		return nil, badRequest("요청을 읽을 수 없습니다")
	}
	if len(raw) > maxPreviewBytes || json.Unmarshal(raw, &in) != nil {
		return nil, badRequest("요청은 %dKiB 안의 JSON 이어야 한다", maxPreviewBytes>>10)
	}
	if len(in.Targets) == 0 || len(in.Targets) > maxTestTargets {
		return nil, badRequest("받는 곳은 1개부터 %d개까지 넣을 수 있습니다", maxTestTargets)
	}
	for i := range in.Targets {
		if err := in.Targets[i].check(); err != nil {
			return nil, err
		}
	}
	st, err := s.reachState(r)
	if err != nil {
		return nil, err
	}
	m := newReachModel(st)
	groups := m.groups()
	if len(in.From) == 0 || len(in.From) > maxTestSources {
		return nil, badRequest("보내는 곳은 1개부터 %d개까지 넣을 수 있습니다", maxTestSources)
	}
	var from []*reachGroup
	for _, uid := range in.From {
		picked := []*reachGroup{m.find(groups, uid)}
		if ns, ok := strings.CutPrefix(uid, namespacePrefix); ok {
			picked = slices.DeleteFunc(slices.Clone(groups), func(g *reachGroup) bool { return g.target.Namespace != ns })
		}
		if len(picked) == 0 || picked[0] == nil {
			return nil, &apiError{http.StatusNotFound, "not_found", "보내는 워크로드를 찾을 수 없습니다"}
		}
		for _, g := range picked { // 네임스페이스와 그 안의 워크로드를 같이 고를 수 있다
			if !slices.ContainsFunc(from, func(o *reachGroup) bool { return o.target.UID == g.target.UID }) {
				from = append(from, g)
			}
		}
	}
	out := ReachTest{At: st.At, Targets: []ReachTo{}, Rows: []ReachTestRow{}}
	if n := len(from) - maxTestRows; n > 0 {
		from, out.Omitted = from[:maxTestRows], n
	}
	var later *reachModel
	if strings.TrimSpace(in.YAML) != "" {
		next, err := parsePolicies(in.YAML)
		if err != nil {
			return nil, err
		}
		var after, changed []store.ResourceRow
		after, changed, out.Policies = applyPolicies(st.security, next)
		impact := m.impact(st.security, after, changed)
		later, out.Impact = m.with(after), &impact
	}
	for i, g := range from {
		row := ReachTestRow{From: g.target, Pods: len(g.pods), Before: []ReachTestCell{}}
		for _, t := range in.Targets {
			c := m.check(g, groups, t.Host, t.Port, t.Protocol)
			if i == 0 {
				out.Targets = append(out.Targets, c.To)
			}
			row.Before = append(row.Before, testCell(c))
			if later != nil {
				row.After = append(row.After, testCell(later.check(g, groups, t.Host, t.Port, t.Protocol)))
			}
		}
		out.Rows = append(out.Rows, row)
	}
	return out, nil
}
