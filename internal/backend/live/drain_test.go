package live

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func nodePod(uid, ns, name, ownerKind, status string) store.ResourceRow {
	r := store.ResourceRow{UID: uid, Kind: "Pod", Namespace: ns, Name: name, StatusJSON: json.RawMessage(status)}
	if ownerKind != "" {
		r.OwnerRefs = []store.OwnerRef{{Kind: ownerKind, Name: "o-" + name, UID: "o-" + uid, Controller: true}}
	}
	return r
}

// 노드를 비울 때 Pod 를 kubectl drain 과 같은 기준으로 나누고, 고른 것만 쫓아낸다.
// 미리 보기는 바꾸지 않고, 볼 권한이 없는 Pod 는 이름 없이 센다.
func TestDrainNode(t *testing.T) {
	running := `{"status":{"phase":"Running"}}`
	pods := []store.ResourceRow{
		nodePod("p-web", "shop", "web-1", "ReplicaSet", running),
		nodePod("p-db", "shop", "db-0", "StatefulSet", running),
		nodePod("p-ds", "shop", "agent-x", "DaemonSet", running),
		nodePod("p-static", "shop", "etcd-n1", "Node", running),
		nodePod("p-done", "shop", "job-1", "Job", `{"status":{"phase":"Succeeded"}}`),
		nodePod("p-bare", "shop", "debug", "", running),
		nodePod("p-cache", "shop", "cache-1", "ReplicaSet", `{"status":{"phase":"Running"},"spec":{"volumes":[{"type":"emptyDir"}]}}`),
		nodePod("p-secret", "bank", "pay-1", "ReplicaSet", running),
	}
	n1 := access.Scope{Resource: "nodes", Name: "n1"}
	drain := grant(access.NodeDrain, n1)
	drain.Expires = time.Now().Add(time.Hour)
	view := grant(access.ResourceView, access.Scope{Namespace: "shop", Resource: "pods", Name: access.Any})
	view.ID = "view"
	pdb := apierrors.NewTooManyRequests("Cannot evict pod as it would violate the pod's disruption budget.", 0)
	cases := []struct {
		name     string
		body     string
		grants   []access.Grant
		cordoned bool
		failOn   map[string]error
		status   int
		patches  []string
		evicted  []string
		results  map[string]string
		hidden   map[string]int
		audits   []string
	}{
		{name: "미리 보기: 바꾸지 않고 dry-run 으로 막히는 것을 본다", body: `{"name":"n1","uid":"n-1","preview":true}`, grants: []access.Grant{drain, view},
			failOn: map[string]error{"db-0": pdb}, status: 200, patches: []string{"dry"},
			evicted: []string{"dry web-1", "dry db-0", "dry pay-1"},
			results: map[string]string{"web-1": "ok", "db-0": "blocked", "debug": "skipped", "cache-1": "skipped"},
			hidden:  map[string]int{"ok": 1}},
		{name: "실행: 멈추고, 고른 것까지 쫓아내고, Pod 마다 남긴다", body: `{"name":"n1","uid":"n-1","unmanaged":true,"localData":true}`, grants: []access.Grant{drain, view},
			status: 200, patches: []string{"dry", "run"},
			evicted: []string{"run web-1", "run db-0", "run debug", "run cache-1", "run pay-1"},
			results: map[string]string{"web-1": "ok", "debug": "ok", "cache-1": "ok"}, hidden: map[string]int{"ok": 1},
			audits: []string{"started|", "done|ok", "done|ok", "done|ok", "done|ok", "done|ok", "done|"}},
		{name: "이미 멈춘 노드는 다시 멈추지 않는다", body: `{"name":"n1","uid":"n-1"}`, grants: []access.Grant{drain, view}, cordoned: true,
			failOn: map[string]error{"web-1": errors.New("SECRET")}, status: 200,
			evicted: []string{"run web-1", "run db-0", "run pay-1"},
			results: map[string]string{"web-1": "error"}, hidden: map[string]int{"ok": 1},
			audits: []string{"started|", "unknown|error", "done|ok", "done|ok", "done|"}},
		{name: "cordon 만 받았다", body: `{"name":"n1","uid":"n-1"}`, grants: []access.Grant{func() access.Grant {
			g := grant(access.NodeCordon, n1)
			g.Expires = time.Now().Add(time.Hour)
			return g
		}()},
			status: 403, audits: []string{"denied|forbidden"}},
		{name: "다른 노드", body: `{"name":"n2","uid":"n-1"}`, grants: []access.Grant{drain}, status: 404, audits: []string{"denied|not_found"}},
		{name: "모르는 필드", body: `{"name":"n1","uid":"n-1","force":true}`, grants: []access.Grant{drain}, status: 400},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: tc.grants, nodePods: map[string][]store.ResourceRow{"n1": pods}}
			get := func(_ context.Context, _ string, _ schema.GroupVersionResource, _, name string) (*unstructured.Unstructured, error) {
				return &unstructured.Unstructured{Object: map[string]any{"spec": map[string]any{"unschedulable": tc.cordoned}, "metadata": map[string]any{"name": name, "uid": "n-1"}}}, nil
			}
			var patches, evicted []string
			patch := func(_ context.Context, _ string, _ schema.GroupVersionResource, _, _, _ string, _ []byte, dryRun bool) error {
				patches = append(patches, map[bool]string{true: "dry", false: "run"}[dryRun])
				return nil
			}
			evict := func(_ context.Context, username, ns, name, uid string, dryRun bool) error {
				if username != "system:serviceaccount:kubescope-users:u-"+user1 || uid == "" || ns == "" {
					t.Errorf("쫓아낸 신원·대상 %s %s %s", username, ns, uid)
				}
				evicted = append(evicted, map[bool]string{true: "dry", false: "run"}[dryRun]+" "+name)
				return tc.failOn[name]
			}
			log := slog.New(slog.NewTextHandler(io.Discard, nil))
			srv := New(f, nil, nil, get, patch, nil, nil, "default", "kubescope-users", log).WithEvict(evict)
			mux := http.NewServeMux()
			srv.Routes(mux)
			req := httptest.NewRequest("POST", Path+"nodes/drain", strings.NewReader(tc.body))
			req.Header.Set("Origin", origin)
			req.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
			w := httptest.NewRecorder()
			auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux).ServeHTTP(w, req)
			if w.Code != tc.status {
				t.Fatalf("응답 %d, 기대 %d: %s", w.Code, tc.status, w.Body)
			}
			if !slices.Equal(patches, tc.patches) {
				t.Errorf("노드 변경 %v, 기대 %v", patches, tc.patches)
			}
			if !slices.Equal(evicted, tc.evicted) {
				t.Errorf("쫓아낸 것 %v, 기대 %v", evicted, tc.evicted)
			}
			if got, want := strings.Join(f.audits, ","), strings.Join(tc.audits, ","); got != want {
				t.Errorf("감사 기록 %q, 기대 %q", got, want)
			}
			if strings.Contains(w.Body.String(), "SECRET") || strings.Contains(w.Body.String(), "pay-1") {
				t.Errorf("오류 내용이나 볼 수 없는 이름이 나왔다: %s", w.Body)
			}
			if tc.status != 200 {
				return
			}
			var out drainOutput
			if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
			got := map[string]drainPod{}
			for _, p := range out.Pods {
				got[p.Name] = p
			}
			if got["agent-x"].Group != drainDaemonSet || got["etcd-n1"].Group != drainStatic || got["job-1"].Group != drainFinished ||
				!got["debug"].Unmanaged || !got["cache-1"].LocalData || got["web-1"].Owner != "ReplicaSet o-web-1" {
				t.Errorf("나누기: %+v", out.Pods)
			}
			for name, want := range tc.results {
				if got[name].Result != want {
					t.Errorf("%s: %q, 기대 %q", name, got[name].Result, want)
				}
			}
			if len(out.Hidden) != len(tc.hidden) || out.Hidden["ok"] != tc.hidden["ok"] {
				t.Errorf("숨긴 것 %v", out.Hidden)
			}
			if out.Applied == strings.Contains(tc.body, "preview") || out.Unschedulable != tc.cordoned {
				t.Errorf("%+v", out)
			}
		})
	}
}
