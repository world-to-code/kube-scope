package api

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func changeText(c ReachChange) string {
	name := func(r *ResourceRef) string {
		if r == nil {
			return "밖"
		}
		return r.Name
	}
	state := func(s ReachState) string { return strings.TrimSpace(s.Verdict + " " + strings.Join(s.Ports, ",")) }
	return name(c.From) + ">" + name(c.To) + ": " + state(c.Before) + " → " + state(c.After)
}

func postPreview(t *testing.T, f *fakeReader, text string) (int, ReachImpact, []PreviewPolicy, string) {
	t.Helper()
	_, h := newTestServer(f)
	body, _ := json.Marshal(map[string]string{"yaml": text})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/security/reach/preview", strings.NewReader(string(body))))
	var out struct {
		Policies []PreviewPolicy
		Impact   ReachImpact
	}
	raw := w.Body.String()
	_ = json.Unmarshal([]byte(raw), &out)
	return w.Code, out.Impact, out.Policies, raw
}

const denyDB = `
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: {name: db-in, namespace: pay}
spec:
  podSelector: {matchLabels: {app: db}}
  policyTypes: [Ingress]
  ingress:
    - from: [{namespaceSelector: {matchLabels: {team: store}}, podSelector: {matchLabels: {app: api}}}]
      ports: [{port: 5432}]
`

func TestReachPreview(t *testing.T) {
	code, impact, policies, raw := postPreview(t, &fakeReader{rows: reachRows(idle)}, "---\n"+denyDB)
	if code != 200 || len(policies) != 1 || policies[0].Replaces || impact.Workloads != 1 {
		t.Fatalf("%d %s", code, raw)
	}
	var got []string
	for _, c := range impact.Changes {
		got = append(got, changeText(c))
	}
	want := "밖>db: allow → deny|dns>db: allow → deny|web>db: allow → deny|api>db: allow → limited 5432/TCP"
	if strings.Join(got, "|") != want {
		t.Errorf("%s\n기대 %s", strings.Join(got, "|"), want)
	}

	// 같은 이름이 있으면 그것을 바꾼다: 원래 모두 막던 정책이라 5432 만 새로 열린다
	old := npol("pay", `{"podSelector":{"matchLabels":{"app":"db"}},"policyTypes":["Ingress"]}`)
	old.Name = "db-in"
	_, impact, policies, raw = postPreview(t, &fakeReader{rows: reachRows(old)}, denyDB)
	if len(policies) != 1 || !policies[0].Replaces || len(impact.Changes) != 1 || changeText(impact.Changes[0]) != "api>db: deny → limited 5432/TCP" {
		t.Errorf("%s", raw)
	}
}

func TestReachPreviewCilium(t *testing.T) {
	code, impact, _, raw := postPreview(t, &fakeReader{rows: reachRows(idle)}, `
apiVersion: cilium.io/v2
kind: CiliumClusterwideNetworkPolicy
metadata: {name: web-out}
spec:
  endpointSelector: {matchLabels: {app: web}}
  egress:
    - toFQDNs: [{matchName: github.com}]
      toPorts: [{ports: [{port: "443", protocol: TCP}]}]
`)
	if code != 200 || len(impact.Changes) != 4 {
		t.Fatalf("%d %s", code, raw)
	}
	last := changeText(impact.Changes[3])
	if last != "web>밖: allow → limited github.com 443/TCP" {
		t.Errorf("%s", last)
	}
}

func TestReachPreviewRejects(t *testing.T) {
	for name, c := range map[string][2]string{
		"빈 글":       {"# 없음", "정책이 없습니다"},
		"YAML 아님":   {"a: [", "읽을 수 없습니다"},
		"글 하나":      {"hello", "읽을 수 없습니다"},
		"다른 종류":     {"apiVersion: v1\nkind: Secret\nmetadata: {name: a, namespace: b}", "네트워크 정책만"},
		"다른 API":    {"apiVersion: crd.projectcalico.org/v1\nkind: NetworkPolicy\nmetadata: {name: a, namespace: b}", "네트워크 정책만"},
		"네임스페이스 없음": {strings.Replace(denyDB, ", namespace: pay", "", 1), "namespace"},
		"이름 없음":     {strings.Replace(denyDB, "name: db-in, ", "", 1), "name"},
		"두 번":       {denyDB + "\n---\n" + denyDB, "두 번"},
		"모양이 다름":    {strings.Replace(denyDB, "podSelector: {matchLabels: {app: db}}", "podSelector: wrong", 1), "규칙을 읽을 수 없습니다"},
		"너무 큼":      {strings.Repeat("#", maxPreviewBytes), "KiB"},
	} {
		if code, _, _, raw := postPreview(t, &fakeReader{rows: reachRows(idle)}, c[0]); code != 400 || !strings.Contains(raw, c[1]) {
			t.Errorf("%s: %d %s", name, code, raw)
		}
	}
	s, h := newTestServer(&fakeReader{})
	s.Authz = &fixedScope{scope: scopeOf(t, "Pod")}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/security/reach/preview", strings.NewReader(`{"yaml":"x"}`)))
	if w.Code != 403 {
		t.Errorf("정책을 볼 수 없는데 %d", w.Code)
	}
	for _, path := range []string{"/api/v1/security/policy-changes", "/api/v1/security/policy-changes/impact?uid=x&at=2020-01-01T00:00:00Z"} {
		if code := get(t, h, path, nil); code != 403 {
			t.Errorf("%s: %d", path, code)
		}
	}
}

func TestPolicyChanges(t *testing.T) {
	f := &fakeReader{}
	s, h := newTestServer(f)
	now := s.now().UTC().Truncate(time.Second)
	obs := func(ago time.Duration, change, spec string) store.ObservationRow {
		r := npol("pay", spec)
		r.UID, r.Name, r.ObservedAt = "np", "db-in", now.Add(-ago).Add(123*time.Millisecond)
		r.Deleted = change == "Deleted"
		return store.ObservationRow{ResourceRow: r, Change: change}
	}
	open := `{"podSelector":{"matchLabels":{"app":"db"}},"policyTypes":["Ingress"],"ingress":[{}]}`
	shut := `{"podSelector":{"matchLabels":{"app":"db"}},"policyTypes":["Ingress"]}`
	same := obs(3*time.Hour, "Updated", open)
	same.StatusJSON = json.RawMessage(strings.Replace(string(same.StatusJSON), `{"spec"`, `{"meta":{"labels":{"a":"b"}},"spec"`, 1))
	report := obs(time.Hour, "Created", shut)
	report.Kind, report.UID = "ValidatingPolicy", "vp"
	seen := obs(5*time.Hour, "Created", shut)
	seen.UID, seen.Snapshot = "snap", true
	f.policyObs = []store.ObservationRow{seen, obs(4*time.Hour, "Created", open), same, obs(2*time.Hour, "Updated", shut), report, obs(time.Minute, "Deleted", shut)}
	f.rows = reachRows(idle) // 구간이 시작할 때는 이 정책이 없었다

	var list struct{ Items []PolicyChange }
	if code := get(t, h, "/api/v1/security/policy-changes?namespace=pay", &list); code != 200 {
		t.Fatal(code)
	}
	var got []string
	for _, c := range list.Items {
		got = append(got, c.Change)
	}
	if strings.Join(got, " ") != "Deleted Updated Created" || string(list.Items[2].Before) != "null" || string(list.Items[0].After) != "null" {
		t.Fatalf("%v", got)
	}
	if get(t, h, "/api/v1/security/policy-changes?namespace=shop", &list); len(list.Items) != 0 {
		t.Errorf("다른 네임스페이스: %+v", list.Items)
	}

	// 바뀐 순간의 영향. 가짜 저장소는 시각을 가리지 않으므로 앞의 상태에 그 정책을 넣어 둔다.
	before := obs(4*time.Hour, "Created", open).ResourceRow
	at := now.Add(-2 * time.Hour).Add(123 * time.Millisecond)
	f.rows, f.policyObs = reachRows(idle, before), []store.ObservationRow{obs(2*time.Hour, "Updated", shut)}
	s, h = newTestServer(f)
	var impact ReachImpact
	if code := get(t, h, "/api/v1/security/policy-changes/impact?uid=np&at="+at.Format(time.RFC3339Nano), &impact); code != 200 {
		t.Fatal(code)
	}
	if impact.Workloads != 1 || len(impact.Changes) != 4 || impact.Changes[0].After.Verdict != reachDeny {
		t.Errorf("%+v", impact)
	}
	if code := get(t, h, "/api/v1/security/policy-changes/impact?uid=other&at="+at.Format(time.RFC3339Nano), nil); code != 404 {
		t.Errorf("없는 정책: %d", code)
	}
	if code := get(t, h, "/api/v1/security/policy-changes/impact?uid=np", nil); code != 400 {
		t.Errorf("시각 없음: %d", code)
	}
}
