package live

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const podSpec = `{
  "containers": [{"name": "app", "image": "web:1", "command": ["sh", "SECRET"], "args": ["--password=SECRET"],
    "env": [{"name": "A", "value": "SECRET"}, {"name": "B", "valueFrom": {"configMapKeyRef": {"name": "conf", "key": "k"}}}, {"name": "EMPTY", "value": ""}],
    "livenessProbe": {"httpGet": {"path": "/healthz?token=SECRET", "port": 80, "httpHeaders": [{"name": "Authorization", "value": "SECRET"}]}},
    "readinessProbe": {"exec": {"command": ["SECRET"]}}, "startupProbe": {"httpGet": {"path": "/plain"}},
    "lifecycle": {"postStart": {"exec": {"command": ["SECRET"]}}, "preStop": {"httpGet": {"path": "/x?SECRET"}}}}],
  "initContainers": [{"name": "init", "env": [{"name": "A", "value": "SECRET"}]}],
  "ephemeralContainers": [{"name": "debug", "args": ["SECRET"]}],
  "volumes": [{"name": "v", "csi": {"driver": "d", "volumeAttributes": {"k": "SECRET"}}}, {"name": "f", "flexVolume": {"options": {"k": "SECRET"}}}]}`

const meta = `"metadata": {"name": "x", "uid": "p1", "managedFields": [{"x": "SECRET"}], "annotations": {"keep": "kept", "kubectl.kubernetes.io/last-applied-configuration": "SECRET"}}`

func TestRedact(t *testing.T) {
	template := `{` + meta + `, "spec": ` + podSpec + `}`
	for name, doc := range map[string]string{
		"Pod":         `{` + meta + `, "spec": ` + podSpec + `}`,
		"Deployment":  `{` + meta + `, "spec": {"replicas": 2, "template": ` + template + `}}`,
		"StatefulSet": `{` + meta + `, "spec": {"template": ` + template + `, "volumeClaimTemplates": [{` + meta + `}]}}`,
		"CronJob":     `{` + meta + `, "spec": {"jobTemplate": {` + meta + `, "spec": {"template": ` + template + `}}}}`,
	} {
		t.Run(name, func(t *testing.T) {
			var obj map[string]any
			if err := json.Unmarshal([]byte(doc), &obj); err != nil {
				t.Fatal(err)
			}
			n := redact(obj)
			raw, _ := json.Marshal(obj)
			out := string(raw)
			if strings.Contains(out, "SECRET") || strings.Contains(out, "managedFields") || strings.Contains(out, "last-applied") {
				t.Errorf("남은 것이 있다: %s", out)
			}
			for _, want := range []string{"kept", "web:1", "configMapKeyRef", "/healthz?", `"/plain"`, `"value":""`} {
				if !strings.Contains(out, want) {
					t.Errorf("%s 가 없어졌다: %s", want, out)
				}
			}
			if n != 12 {
				t.Errorf("가린 수 %d", n)
			}
		})
	}
	// 모양이 다르거나 비어 있어도 멈추지 않는다.
	for _, doc := range []string{`{}`, `{"spec":null,"metadata":null}`, `{"spec":{"containers":"x","template":[],"volumes":[1,null]}}`,
		`{"spec":{"containers":[{"env":{},"args":"x","livenessProbe":1,"lifecycle":{"preStop":null}}]}}`} {
		var obj map[string]any
		if err := json.Unmarshal([]byte(doc), &obj); err != nil {
			t.Fatal(err)
		}
		if n := redact(obj); n != 0 {
			t.Errorf("%s: %d", doc, n)
		}
	}
}

func TestReadableKinds(t *testing.T) {
	for kind, r := range readable {
		if k, ok := store.KindResources[kind]; !ok || k.Cluster || k.Group != r.Group || k.Name != r.Resource {
			t.Errorf("%s: %+v 가 수집하는 종류와 다르다: %+v", kind, r, k)
		}
	}
	// 화면의 목록도 같아야 한다.
	web, err := os.ReadFile("../../../web/src/lib/yamlKinds.ts")
	if err != nil {
		t.Fatal(err)
	}
	shown := regexp.MustCompile(`"([A-Za-z]+)"`).FindAllStringSubmatch(string(web), -1)
	for _, m := range shown {
		if _, ok := readable[m[1]]; !ok {
			t.Errorf("화면에만 있는 종류: %s", m[1])
		}
	}
	if len(shown) != len(readable) {
		t.Errorf("화면의 종류 %d개, 서버의 종류 %d개", len(shown), len(readable))
	}
	for _, kind := range []string{"Secret", "ConfigMap", "Application", "Workflow", "Cluster", "ServiceAccount"} {
		if _, ok := readable[kind]; ok {
			t.Errorf("%s 를 읽을 수 있다", kind)
		}
	}
}

func TestObjectYAML(t *testing.T) {
	target := access.Scope{Namespace: "shop", Group: "apps", Resource: "deployments", Name: "web"}
	owned := access.Scope{Namespace: "shop", Group: "apps", Resource: "deployments", Owner: "apps/statefulsets/top"}
	yaml := []access.Grant{grant(access.ResourceYAML, target)}
	gr := schema.GroupResource{Group: "apps", Resource: "deployments"}
	const body = `{"kind":"Deployment","namespace":"shop","name":"web","uid":"p1"}`
	cases := []struct {
		name   string
		edit   func(f *fakeStore)
		grants []access.Grant
		body   string
		origin string
		uid    string
		kube   error
		status int
		read   bool
		audit  string
	}{
		{name: "둘 다 허용", grants: yaml, status: 200, read: true},
		{name: "최고 관리자도 RBAC 을 따른다", edit: func(f *fakeStore) { f.root = true }, kube: apierrors.NewForbidden(gr, "web", errors.New("SECRET")), status: 403, read: true, audit: "kubernetes_forbidden"},
		{name: "워크로드로 정한 권한", grants: []access.Grant{grant(access.ResourceYAML, owned)}, edit: func(f *fakeStore) { f.owners = map[string][]string{"p1": {"apps/statefulsets/top"}} }, status: 200, read: true},
		{name: "다른 워크로드", grants: []access.Grant{grant(access.ResourceYAML, owned)}, status: 404, audit: "not_found"},
		{name: "보기만 할 수 있다", grants: []access.Grant{grant(access.ResourceView, target)}, status: 403, audit: "forbidden"},
		{name: "권한 없음", status: 404, audit: "not_found"},
		{name: "같은 이름, 다른 종류의 권한", grants: yaml, body: strings.Replace(body, "Deployment", "StatefulSet", 1), status: 404, audit: "not_found"},
		{name: "다시 만들어진 객체", grants: yaml, uid: "p2", status: 404, read: true, audit: "-"},
		{name: "없는 객체", grants: yaml, kube: apierrors.NewNotFound(gr, "web"), status: 404, read: true, audit: "-"},
		{name: "API 서버 오류", grants: yaml, kube: errors.New("SECRET"), status: 502, read: true, audit: "-"},
		{name: "감사 기록 실패", grants: yaml, edit: func(f *fakeStore) { f.auditErr = errors.New("db") }, status: 500, read: true},
		{name: "Secret", edit: func(f *fakeStore) { f.root = true }, body: strings.Replace(body, "Deployment", "Secret", 1), status: 400, audit: "-"},
		{name: "ConfigMap", edit: func(f *fakeStore) { f.root = true }, body: strings.Replace(body, "Deployment", "ConfigMap", 1), status: 400, audit: "-"},
		{name: "이름에 *", grants: yaml, body: strings.Replace(body, `"web"`, `"*"`, 1), status: 400, audit: "-"},
		{name: "모르는 필드", grants: yaml, body: strings.Replace(body, "{", `{"user":"x",`, 1), status: 400, audit: "-"},
		{name: "다른 사이트의 요청", grants: yaml, origin: "https://evil.example.com", status: 403, audit: "-"},
		{name: "로그인하지 않음", grants: yaml, edit: func(f *fakeStore) { f.session = store.ErrNotFound }, status: 401, audit: "-"},
		{name: "등록되지 않았거나 사용 중지", grants: yaml, edit: func(f *fakeStore) { f.actorErr = store.ErrNotFound }, status: 403, audit: "-"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: c.grants}
			if c.edit != nil {
				c.edit(f)
			}
			read := ""
			get := func(_ context.Context, username string, r schema.GroupVersionResource, ns, name string) (*unstructured.Unstructured, error) {
				read = strings.Join([]string{username, r.String(), ns, name}, " ")
				if c.kube != nil {
					return nil, c.kube
				}
				var obj map[string]any
				if err := json.Unmarshal([]byte(`{`+meta+`, "spec": {"template": {"spec": `+podSpec+`}}}`), &obj); err != nil {
					t.Fatal(err)
				}
				u := &unstructured.Unstructured{Object: obj}
				if c.uid != "" {
					_ = unstructured.SetNestedField(obj, c.uid, "metadata", "uid")
				}
				return u, nil
			}
			var logs bytes.Buffer
			log := slog.New(slog.NewTextHandler(&logs, nil))
			mux := http.NewServeMux()
			New(f, nil, nil, get, nil, nil, nil, "default", "kubescope-users", log).Routes(mux)
			b, o := c.body, c.origin
			if b == "" {
				b = body
			}
			if o == "" {
				o = origin
			}
			r := httptest.NewRequest("POST", Path+"resources/yaml", strings.NewReader(b))
			r.Header.Set("Origin", o)
			r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
			w := httptest.NewRecorder()
			auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux).ServeHTTP(w, r)

			if w.Code != c.status {
				t.Fatalf("응답 %d, 기대 %d: %s", w.Code, c.status, w.Body)
			}
			if got := strings.Contains(w.Body.String(), "web:1"); got != (c.status == 200) {
				t.Errorf("객체가 응답에 있나 %v: %s", got, w.Body)
			}
			if all := w.Body.String() + logs.String() + strings.Join(f.audits, ""); strings.Contains(all, "SECRET") {
				t.Errorf("가릴 것이 나왔다: %s", all)
			}
			if (read != "") != c.read || c.read && read != "system:serviceaccount:kubescope-users:u-"+user1+" apps/v1, Resource=deployments shop web" {
				t.Errorf("API 서버 요청: %q", read)
			}
			if c.status == 200 && w.Header().Get("Cache-Control") != "no-store" {
				t.Error("응답을 저장할 수 있다")
			}
			if c.audit == "-" {
				if len(f.audits) != 0 {
					t.Errorf("감사 기록: %v", f.audits)
				}
			} else if len(f.audits) != 1 || !strings.HasSuffix(f.audits[0], "|"+c.audit) {
				t.Errorf("감사 기록: %v, 기대 %q", f.audits, c.audit)
			}
		})
	}
}

func TestImpersonateObjectsNeedsUser(t *testing.T) {
	if _, err := ImpersonateObjects(&rest.Config{})(context.Background(), "", readable["Pod"], "a", "b"); err == nil {
		t.Error("대신하지 않고 요청했다")
	}
}
