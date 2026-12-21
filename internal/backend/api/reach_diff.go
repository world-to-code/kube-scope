package api

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	yamlv3 "gopkg.in/yaml.v3"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8sschema "k8s.io/apimachinery/pkg/runtime/schema"
	"sigs.k8s.io/yaml"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 정책이 바뀌면 통신이 어떻게 달라지는지: 지난 변경의 영향과, 아직 적용하지 않은 정책의 영향을 같은 계산으로 본다.
// 저장하거나 클러스터에 보내는 것은 없다.

const (
	maxPairChanges    = 1000
	maxPolicyChanges  = 100
	maxPolicyObs      = 5000
	maxPreviewBytes   = 128 << 10
	maxPreviewObjects = 10
	policyChangeDays  = 7
)

// networkPolicyGVR 은 통신 판정에 쓰는 정책의 종류다.
var networkPolicyGVR = map[string]k8sschema.GroupVersionResource{
	"NetworkPolicy":                  {Group: "networking.k8s.io", Version: "v1", Resource: "networkpolicies"},
	"CiliumNetworkPolicy":            {Group: "cilium.io", Version: "v2", Resource: "ciliumnetworkpolicies"},
	"CiliumClusterwideNetworkPolicy": {Group: "cilium.io", Version: "v2", Resource: "ciliumclusterwidenetworkpolicies"},
}

// ReachState 는 한 방향의 판정과 통하는 포트다.
type ReachState struct {
	Verdict string   `json:"verdict"`
	Ports   []string `json:"ports"`
	Except  []string `json:"except"`
}

func (a ReachState) equal(b ReachState) bool {
	return a.Verdict == b.Verdict && slices.Equal(a.Ports, b.Ports) && slices.Equal(a.Except, b.Except)
}

// ReachChange 는 판정이 달라진 통신 하나다. From 이나 To 가 nil 이면 클러스터 밖이다.
type ReachChange struct {
	From   *ResourceRef `json:"from"`
	To     *ResourceRef `json:"to"`
	Before ReachState   `json:"before"`
	After  ReachState   `json:"after"`
}

// ReachImpact 는 정책이 바뀌어 달라진 통신이다.
type ReachImpact struct {
	Workloads int           `json:"workloads"` // 바뀐 정책이 고르는 워크로드 수
	Changes   []ReachChange `json:"changes"`
	Omitted   int           `json:"omitted"`
}

// with 는 정책만 바꾼 모델이다. Pod 와 라벨은 같이 쓴다.
func (m *reachModel) with(policies []store.ResourceRow) *reachModel {
	next := *m
	next.collected, next.rules, next.unread, next.selected = true, nil, nil, nil // 비교하는 정책이 적어도 하나 있으므로 수집은 되고 있다
	for _, r := range policies {
		if networkPolicyGVR[r.Kind].Resource == "" {
			continue
		}
		if rules, ok := reachRules(r); ok {
			next.rules = append(next.rules, rules...)
			next.cilium = next.cilium || r.Kind != "NetworkPolicy"
		} else {
			next.unread = append(next.unread, r)
		}
	}
	return &next
}

// touches 는 정책이 이 워크로드의 Pod 를 고를 수 있는지다.
func (m *reachModel) touches(policies []store.ResourceRow, g *reachGroup) bool {
	only := m.with(policies)
	for _, p := range g.variants {
		rules, _, restricted := only.selecting(p, true)
		if len(rules) > 0 || restricted != matchNo {
			return true
		}
	}
	return false
}

func pairState(r pairResult) ReachState {
	return ReachState{Verdict: r.verdict, Ports: portStrings(r.ports), Except: portStrings(r.except)}
}

func outsideState(o *ReachOutside) ReachState {
	out := ReachState{Verdict: o.Verdict, Ports: []string{}, Except: []string{}}
	for _, i := range o.Items { // 바깥은 허용한 주소를 적는다
		s := i.Address
		if len(i.Ports) > 0 {
			s += " " + strings.Join(i.Ports, ",")
		}
		out.Ports = append(out.Ports, s)
	}
	slices.Sort(out.Ports)
	return out
}

// impact 는 정책 목록이 before 에서 after 로 바뀔 때 달라지는 통신이다. changed 는 두 목록에서 다른 정책(앞뒤 모두)이다.
func (m *reachModel) impact(before, after, changed []store.ResourceRow) ReachImpact {
	old, now := m.with(before), m.with(after)
	groups := m.groups()
	out := ReachImpact{Changes: []ReachChange{}}
	hit := map[string]bool{}
	for _, g := range groups {
		if m.touches(changed, g) {
			hit[g.target.UID] = true
		}
	}
	out.Workloads = len(hit)
	add := func(from, to *ResourceRef, a, b ReachState) {
		if a.equal(b) {
			return
		}
		out.Changes = append(out.Changes, ReachChange{From: from, To: to, Before: a, After: b})
	}
	for _, g := range groups {
		if !hit[g.target.UID] {
			continue
		}
		add(&g.target, nil, outsideState(old.outside(g.variants[0], false)), outsideState(now.outside(g.variants[0], false)))
		add(nil, &g.target, outsideState(old.outside(g.variants[0], true)), outsideState(now.outside(g.variants[0], true)))
		for _, o := range groups {
			if o.target.UID == g.target.UID {
				continue
			}
			add(&g.target, &o.target, pairState(old.groupBetween(g, o, nil)), pairState(now.groupBetween(g, o, nil)))
			if !hit[o.target.UID] { // 둘 다 걸리면 상대 차례에 센다
				add(&o.target, &g.target, pairState(old.groupBetween(o, g, nil)), pairState(now.groupBetween(o, g, nil)))
			}
		}
	}
	rank := func(c ReachChange) int { // 새로 막힌 것부터, 그다음 새로 열린 것
		switch {
		case c.After.Verdict == reachDeny:
			return 0
		case c.Before.Verdict == reachDeny:
			return 1
		}
		return 2
	}
	slices.SortStableFunc(out.Changes, func(a, b ReachChange) int { return rank(a) - rank(b) })
	if n := len(out.Changes) - maxPairChanges; n > 0 {
		out.Changes, out.Omitted = out.Changes[:maxPairChanges], n
	}
	return out
}

// ── 지난 변경 ─────────────────────────────────────────────────────────────────

// PolicyChange 는 네트워크 정책이 만들어지거나 바뀌거나 지워진 것 하나다.
type PolicyChange struct {
	At     time.Time       `json:"at"`
	Change string          `json:"change"` // Created, Updated, Deleted
	Policy ResourceRef     `json:"policy"`
	Before json.RawMessage `json:"before"` // 규칙. 없었거나 읽을 수 없으면 null
	After  json.RawMessage `json:"after"`

	old, new *store.ResourceRow
}

func ruleText(r *store.ResourceRow) json.RawMessage {
	if r == nil || r.Truncated || len(r.StatusJSON) == 0 {
		return json.RawMessage("null")
	}
	return policyDetail(r.StatusJSON)
}

// policyChanges 는 (from, to] 에 규칙이 달라진 네트워크 정책을 오래된 순서로 준다. 라벨만 바뀐 것은 뺀다.
func (s *Server) policyChanges(ctx context.Context, from, to time.Time) ([]PolicyChange, bool, error) {
	from = from.Truncate(time.Second) // 상태 캐시가 초 단위다
	base, err := s.state(ctx, from)
	if err != nil {
		return nil, false, err
	}
	last := map[string]store.ResourceRow{}
	for _, r := range base.security {
		last[r.UID] = r
	}
	obs, err := s.store.PolicyObservations(ctx, s.cl(ctx), nil, from, to, maxPolicyObs)
	if err != nil {
		return nil, false, err
	}
	var out []PolicyChange
	for _, o := range obs {
		if networkPolicyGVR[o.Kind].Resource == "" || !o.ObservedAt.After(from) {
			continue
		}
		row := o.ResourceRow
		prev, had := last[o.UID]
		c := PolicyChange{At: o.ObservedAt.UTC(), Policy: refOf(row)}
		switch {
		case o.Deleted && !had:
			continue
		case o.Deleted:
			c.Change, c.old = "Deleted", &prev
			delete(last, o.UID)
		default:
			c.new = &row
			last[o.UID] = row
			if c.Change = "Created"; had {
				if c.Change, c.old = "Updated", &prev; row.Truncated == prev.Truncated && bytes.Equal(ruleText(&prev), ruleText(&row)) {
					continue
				}
			} else if o.Snapshot { // 에이전트가 멈춘 사이에 생겼거나 수집을 처음 켠 것이라 만든 때를 모른다
				continue
			}
		}
		c.Before, c.After = ruleText(c.old), ruleText(c.new)
		out = append(out, c)
	}
	return out, len(obs) == maxPolicyObs, nil
}

// reachHistory 는 지난 정책까지 볼 수 있는지 확인한다.
func reachHistory(r *http.Request) error {
	scope := store.ScopeFrom(r.Context())
	need := append([]string{"Pod"}, store.SecurityGateKinds...)
	if !scope.SeesAll(store.View, need...) || !scope.SeesAll(store.History, need...) {
		return &apiError{http.StatusForbidden, "forbidden", "정책 변경 기록은 Pod와 모든 정책의 이력을 클러스터 전체에서 볼 수 있어야 열립니다"}
	}
	return nil
}

func (s *Server) policyChangeList(r *http.Request) (any, error) {
	to, err := s.parseAt(r)
	if err != nil {
		return nil, err
	}
	if err := reachHistory(r); err != nil {
		return nil, err
	}
	from := to.AddDate(0, 0, -policyChangeDays)
	all, cut, err := s.policyChanges(r.Context(), from, to)
	if err != nil {
		return nil, err
	}
	if ns := parseNamespace(r); ns != nil { // 클러스터 전체 정책은 어느 네임스페이스에서나 본다
		all = slices.DeleteFunc(all, func(c PolicyChange) bool { return c.Policy.Namespace != *ns && c.Policy.Namespace != "" })
	}
	slices.Reverse(all)
	if len(all) > maxPolicyChanges {
		all, cut = all[:maxPolicyChanges], true
	}
	return map[string]any{"from": from, "to": to, "items": append([]PolicyChange{}, all...), "truncated": cut}, nil
}

func (s *Server) policyChangeImpact(r *http.Request) (any, error) {
	at, err := parseTime(r, "at")
	if err != nil {
		return nil, err
	}
	uid := r.URL.Query().Get("uid")
	if at.IsZero() || uid == "" || at.After(s.now()) {
		return nil, badRequest("uid 와 지난 시각 at 이 있어야 한다")
	}
	if err := reachHistory(r); err != nil {
		return nil, err
	}
	all, _, err := s.policyChanges(r.Context(), at.Add(-time.Second), at)
	if err != nil {
		return nil, err
	}
	i := slices.IndexFunc(all, func(c PolicyChange) bool { return c.Policy.UID == uid && c.At.Equal(at) })
	if i < 0 {
		return nil, &apiError{http.StatusNotFound, "not_found", "그 시각의 정책 변경을 찾을 수 없습니다"}
	}
	st, err := s.state(r.Context(), at)
	if err != nil {
		return nil, err
	}
	rest := slices.DeleteFunc(slices.Clone(st.security), func(p store.ResourceRow) bool { return p.UID == uid })
	before, after := slices.Clone(rest), rest
	var changed []store.ResourceRow
	if o := all[i].old; o != nil {
		before, changed = append(before, *o), append(changed, *o)
	}
	if n := all[i].new; n != nil {
		after, changed = append(after, *n), append(changed, *n)
	}
	return newReachModel(st).impact(before, after, changed), nil
}

// ── 적용하기 전에 보기 ─────────────────────────────────────────────────────────

// PreviewPolicy 는 미리 본 정책 하나다.
type PreviewPolicy struct {
	Kind      string `json:"kind"`
	Namespace string `json:"namespace"`
	Name      string `json:"name"`
	Replaces  bool   `json:"replaces"` // 같은 이름의 정책이 있어 그것을 바꾸는 것으로 계산했다
}

// parsePolicies 는 YAML 에서 네트워크 정책을 꺼내, 에이전트가 수집하는 것과 같은 모양으로 바꾼다.
func parsePolicies(text string) ([]store.ResourceRow, error) {
	var out []store.ResourceRow
	dec := yamlv3.NewDecoder(strings.NewReader(text))
	for {
		var doc yamlv3.Node
		err := dec.Decode(&doc)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, badRequest("YAML 을 읽을 수 없습니다: %v", err)
		}
		raw, err := yamlv3.Marshal(&doc)
		if err != nil {
			return nil, badRequest("YAML 을 읽을 수 없습니다: %v", err)
		}
		if t := strings.TrimSpace(string(raw)); t == "" || t == "null" {
			continue
		}
		body := map[string]any{}
		if err := yaml.Unmarshal(raw, &body); err != nil {
			return nil, badRequest("YAML 을 읽을 수 없습니다: %v", err)
		}
		obj := &unstructured.Unstructured{Object: body}
		gvr, ok := networkPolicyGVR[obj.GetKind()]
		if !ok || obj.GetAPIVersion() != gvr.GroupVersion().String() {
			return nil, badRequest("네트워크 정책만 볼 수 있습니다: NetworkPolicy(networking.k8s.io/v1), CiliumNetworkPolicy·CiliumClusterwideNetworkPolicy(cilium.io/v2)")
		}
		ns := obj.GetNamespace()
		switch clusterWide := obj.GetKind() == "CiliumClusterwideNetworkPolicy"; {
		case obj.GetName() == "":
			return nil, badRequest("metadata.name 이 없습니다")
		case clusterWide:
			ns = ""
		case ns == "":
			return nil, badRequest("%s: metadata.namespace 가 없습니다", obj.GetName())
		}
		if len(out) == maxPreviewObjects {
			return nil, badRequest("정책은 한 번에 %d개까지 볼 수 있습니다", maxPreviewObjects)
		}
		js, err := json.Marshal(normalizer.ExtractorFor(gvr)(obj))
		if err != nil {
			return nil, err
		}
		row := store.ResourceRow{UID: "preview/" + obj.GetKind() + "/" + ns + "/" + obj.GetName(), Kind: obj.GetKind(), Namespace: ns, Name: obj.GetName(), StatusJSON: js}
		if _, ok := reachRules(row); !ok {
			return nil, badRequest("%s: 규칙을 읽을 수 없습니다. 칸의 이름과 모양을 확인하세요", obj.GetName())
		}
		if slices.ContainsFunc(out, func(x store.ResourceRow) bool { return x.UID == row.UID }) {
			return nil, badRequest("%s: 같은 정책이 두 번 있습니다", obj.GetName())
		}
		out = append(out, row)
	}
	if len(out) == 0 {
		return nil, badRequest("정책이 없습니다")
	}
	return out, nil
}

func (s *Server) reachPreview(r *http.Request) (any, error) {
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxPreviewBytes+1))
	if err != nil {
		return nil, badRequest("요청을 읽을 수 없습니다")
	}
	var in struct {
		YAML string `json:"yaml"`
	}
	if len(raw) > maxPreviewBytes || json.Unmarshal(raw, &in) != nil {
		return nil, badRequest("yaml 을 %dKiB 안으로 보내야 한다", maxPreviewBytes>>10)
	}
	// 권한을 먼저 본다. 읽을 수 없는 사람에게는 YAML 도 풀지 않는다.
	st, err := s.reachState(r)
	if err != nil {
		return nil, err
	}
	next, err := parsePolicies(in.YAML)
	if err != nil {
		return nil, err
	}
	after, changed, policies := applyPolicies(st.security, next)
	return map[string]any{"at": st.At, "policies": policies, "impact": newReachModel(st).impact(st.security, after, changed)}, nil
}

// applyPolicies 는 next 를 적용한 뒤의 정책 목록이다. 같은 이름의 정책은 바꾼다. changed 는 다른 정책(앞뒤 모두)이다.
func applyPolicies(before, next []store.ResourceRow) (after, changed []store.ResourceRow, policies []PreviewPolicy) {
	after, changed = slices.Clone(before), slices.Clone(next)
	policies = make([]PreviewPolicy, 0, len(next))
	for _, n := range next {
		i := slices.IndexFunc(after, func(p store.ResourceRow) bool {
			return p.Kind == n.Kind && p.Namespace == n.Namespace && p.Name == n.Name
		})
		if i >= 0 {
			changed = append(changed, after[i])
			after[i] = n
		} else {
			after = append(after, n)
		}
		policies = append(policies, PreviewPolicy{Kind: n.Kind, Namespace: n.Namespace, Name: n.Name, Replaces: i >= 0})
	}
	slices.SortFunc(policies, func(a, b PreviewPolicy) int {
		return cmp.Or(strings.Compare(a.Namespace, b.Namespace), strings.Compare(a.Name, b.Name))
	})
	return after, changed, policies
}
