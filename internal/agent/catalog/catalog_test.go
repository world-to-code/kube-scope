package catalog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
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
	return &Collector{
		ExcludeNamespaces: []string{"skip"},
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
