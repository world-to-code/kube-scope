package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
)

func TestParseTableKeepsOnlyKnownColumns(t *testing.T) {
	_, columns, items, err := parseTable([]byte(`{"kind":"Table","columnDefinitions":[{"name":"Name"},{"name":"Ready"},{"name":"Secret"},{"name":"URL"},{"name":"Message"},{"name":"Status"},{"name":"Replicas"}],
		"rows":[{"cells":["a","True","hidden","http://hidden","hidden",{"hidden":1},3],"object":{"metadata":{"name":"a","namespace":"n","uid":"u","creationTimestamp":"2026-11-01T00:00:00Z","annotations":{"k":"hidden"}}}},
		{"cells":["b","user:pass@hidden","","","","line\nhidden",null],"object":{"metadata":{"name":"b"}}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(columns, ","); got != "Ready,Status,Replicas" {
		t.Errorf("열: %s", got)
	}
	raw, _ := json.Marshal(items)
	if strings.Contains(string(raw), "hidden") {
		t.Errorf("남으면 안 되는 값: %s", raw)
	}
	if len(items) != 2 || items[0].Cells["Ready"] != "True" || items[0].Cells["Replicas"] != "3" || items[0].CreatedAt.IsZero() {
		t.Errorf("항목: %s", raw)
	}
	if _, _, _, err := parseTable([]byte(`{"kind":"SecretList","items":[]}`)); err == nil {
		t.Error("표가 아닌 응답은 받지 않아야 한다")
	}
}

func res(name, kind string, verbs ...string) metav1.APIResource {
	return metav1.APIResource{Name: name, Kind: kind, Verbs: verbs}
}

func fake(t *testing.T) (*Collector, *[]flusher.Catalog, *[]string) {
	sent, fetched := &[]flusher.Catalog{}, &[]string{}
	ex, bad := NewExcluder([]string{"generators.external-secrets.io"}) // 설정으로 뺀 그룹
	if bad != nil {
		t.Fatal(bad)
	}
	return &Collector{
		ExcludeNamespaces: []string{"skip"},
		Exclude:           ex,
		Log:               slog.New(slog.NewTextHandler(io.Discard, nil)),
		Send: func(_ context.Context, b flusher.Batch) error {
			*sent = append(*sent, *b.Catalog)
			return nil
		},
		discover: func() ([]*metav1.APIResourceList, error) {
			return []*metav1.APIResourceList{
				{GroupVersion: "v1", APIResources: []metav1.APIResource{res("pods", "Pod", "list"), res("pods/log", "Pod", "get"), res("secrets", "Secret", "list"), res("bindings", "Binding", "create"), res("namespaces", "Namespace", "list")}},
				{GroupVersion: "rbac.authorization.k8s.io/v1", APIResources: []metav1.APIResource{res("roles", "Role", "list")}},
				{GroupVersion: "generators.external-secrets.io/v1alpha1", APIResources: []metav1.APIResource{res("passwords", "Password", "list")}},
				{GroupVersion: "x.io/v1", APIResources: []metav1.APIResource{res("broken", "Broken", "list"), res("nope", "Nope", "list")}},
			}, nil
		},
		allowed: func(_ context.Context, k flusher.CatalogKind) (bool, error) { return k.Resource != "nope", nil },
		fetch: func(_ context.Context, k flusher.CatalogKind, cursor string) ([]byte, error) {
			*fetched = append(*fetched, k.Resource+":"+cursor)
			row := func(ns, name string) string {
				return fmt.Sprintf(`{"cells":[],"object":{"metadata":{"namespace":%q,"name":%q}}}`, ns, name)
			}
			switch {
			case k.Resource == "broken":
				return nil, errors.New("410 Gone")
			case k.Resource == "namespaces":
				return []byte(`{"kind":"Table","rows":[` + row("", "a") + "," + row("", "skip") + `]}`), nil
			case cursor == "":
				return []byte(`{"kind":"Table","metadata":{"continue":"next"},"rows":[` + row("a", "p1") + "," + row("skip", "p2") + `]}`), nil
			}
			return []byte(`{"kind":"Table","rows":[` + row("b", "p3") + `]}`), nil
		},
	}, sent, fetched
}

func TestScanPagesAndNeverReadsExcludedKinds(t *testing.T) {
	c, sent, fetched := fake(t)
	kinds, objects, failed, err := c.Scan(context.Background(), time.Unix(1, 0))
	if err != nil || kinds != 7 || objects != 3 || failed != 1 {
		t.Fatalf("kinds=%d objects=%d failed=%d err=%v", kinds, objects, failed, err)
	}
	if got := strings.Join(*fetched, " "); got != "namespaces: pods: pods:next broken:" {
		t.Errorf("읽은 것: %s", got)
	}
	access := map[string]string{}
	for _, k := range (*sent)[0].Kinds {
		access[k.Resource] = k.Access
	}
	for r, want := range map[string]string{"pods": AccessAllowed, "secrets": AccessExcluded, "roles": AccessExcluded, "passwords": AccessExcluded, "nope": AccessDenied} {
		if access[r] != want {
			t.Errorf("%s: %q, want %q", r, access[r], want)
		}
	}
	var pages []string
	for _, m := range (*sent)[1:] {
		for _, it := range m.Page.Items {
			pages = append(pages, fmt.Sprintf("%s/%s/%s done=%v", m.Page.Resource, it.Namespace, it.Name, m.Page.Done))
		}
	}
	if got := strings.Join(pages, "; "); got != "namespaces//a done=true; pods/a/p1 done=false; pods/b/p3 done=true" {
		t.Errorf("보낸 것: %s", got)
	}
	if !(*sent)[0].Complete {
		t.Error("discovery 가 성공하면 complete 여야 한다")
	}
}

// Secret, RBAC, 사용량은 설정으로도 다시 넣을 수 없고, 나머지는 설정으로 뺄 수 있다.
func TestExcluder(t *testing.T) {
	e, bad := NewExcluder([]string{" Example.IO ", "/configmaps", "apps/deployments", "", "a/b/c", "/"})
	if strings.Join(bad, ",") != "a/b/c,/" {
		t.Errorf("잘못된 값: %v", bad)
	}
	for _, c := range []struct {
		group, resource string
		want            bool
	}{
		{"", "secrets", true}, {"rbac.authorization.k8s.io", "roles", true}, {"metrics.k8s.io", "pods", true}, {"", "events", true},
		{"example.io", "widgets", true}, {"", "configmaps", true}, {"apps", "deployments", true},
		{"apps", "statefulsets", false}, {"external-secrets.io", "externalsecrets", false}, {"", "pods", false}, {"bitnami.com", "sealedsecrets", false},
	} {
		if got := e.Excluded(c.group, c.resource); got != c.want {
			t.Errorf("%s/%s: %v", c.group, c.resource, got)
		}
	}
	none, _ := NewExcluder(nil)
	if !none.Excluded("", "secrets") || none.Excluded("external-secrets.io", "externalsecrets") {
		t.Error("기본값이 틀렸다")
	}
}

func TestPartialDiscoveryIsNotComplete(t *testing.T) {
	c, sent, _ := fake(t)
	full := c.discover
	c.discover = func() ([]*metav1.APIResourceList, error) {
		l, _ := full()
		return l, errors.New("metrics.k8s.io 응답 없음")
	}
	if _, _, _, err := c.Scan(context.Background(), time.Unix(1, 0)); err != nil || (*sent)[0].Complete {
		t.Errorf("일부만 왔으면 complete 가 아니어야 한다: %v", err)
	}
	c.discover = func() ([]*metav1.APIResourceList, error) { return nil, errors.New("연결 안 됨") }
	if _, _, _, err := c.Scan(context.Background(), time.Unix(1, 0)); err == nil {
		t.Error("아무것도 못 받았으면 실패여야 한다")
	}
}

// 만든 역할은 읽는 종류의 list 만 주고, Secret, RBAC, 뺀 종류, 하위 리소스는 주지 않는다.
func TestRole(t *testing.T) {
	c, _, _ := fake(t)
	lists, _ := c.discover()
	role := Role(lists, c.Exclude, "kubescope-agent-catalog")
	for _, want := range [][2]string{{"", "pods"}, {"", "namespaces"}, {"x.io", "broken"}, {"x.io", "nope"}} {
		if !Grants(role, want[0], want[1]) {
			t.Errorf("%v 가 없다", want)
		}
	}
	for _, not := range [][2]string{{"", "secrets"}, {"rbac.authorization.k8s.io", "roles"}, {"generators.external-secrets.io", "passwords"}, {"", "bindings"}, {"", "pods/log"}} {
		if Grants(role, not[0], not[1]) {
			t.Errorf("%v 를 준다", not)
		}
	}
	for _, r := range role.Rules {
		if !slices.Equal(r.Verbs, []string{"list"}) || slices.Contains(r.Resources, "*") || slices.Contains(r.APIGroups, "*") {
			t.Errorf("규칙이 넓다: %+v", r)
		}
	}
}

// 마지막으로 쓴 도구와 시각은 managedFields 에서, status 갱신은 빼고 가장 늦은 것.
func TestParseTableChangedBy(t *testing.T) {
	_, _, items, err := parseTable([]byte(`{"kind":"Table","columnDefinitions":[{"name":"Name"}],"rows":[
	{"cells":["a"],"object":{"metadata":{"name":"a","uid":"u1","creationTimestamp":"2026-12-01T00:00:00Z","managedFields":[
		{"manager":"helm","operation":"Update","time":"2026-12-01T00:00:00Z"},
		{"manager":"argocd-controller","operation":"Apply","time":"2026-12-05T10:00:00Z"},
		{"manager":"prometheus-operator","operation":"Update","subresource":"status","time":"2026-12-06T00:00:00Z"}]}}},
	{"cells":["b"],"object":{"metadata":{"name":"b","uid":"u2","creationTimestamp":"2026-12-01T00:00:00Z"}}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if items[0].ChangedBy != "argocd-controller" || !items[0].ChangedAt.Equal(time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("%+v", items[0])
	}
	if items[1].ChangedBy != "" || !items[1].ChangedAt.IsZero() {
		t.Fatalf("%+v", items[1])
	}
}

func TestParseTableInstaller(t *testing.T) {
	row := func(annotations string) string {
		return `{"cells":["a"],"object":{"metadata":{"name":"a","annotations":` + annotations + `}}}`
	}
	_, _, items, err := parseTable([]byte(`{"kind":"Table","columnDefinitions":[{"name":"Name"}],"rows":[` + strings.Join([]string{
		row(`{"argocd.argoproj.io/tracking-id":"cert-manager:apiextensions.k8s.io/CustomResourceDefinition:cert-manager/x","meta.helm.sh/release-name":"cm","meta.helm.sh/release-namespace":"cert-manager"}`),
		row(`{"meta.helm.sh/release-name":"kyverno","meta.helm.sh/release-namespace":"kyverno"}`),
		row(`{"argocd.argoproj.io/tracking-id":"bad name <x>:a/b:c/d"}`),
		row(`null`),
	}, ",") + `]}`))
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"argo:cert-manager", "helm:kyverno/kyverno", "", ""} {
		if items[i].Installer != want {
			t.Errorf("%d: %q, 기대 %q", i, items[i].Installer, want)
		}
	}
}
