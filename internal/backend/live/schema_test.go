package live

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 실제 apps/v1 문서의 모양을 줄인 것: $ref 를 allOf 로 감싸고, 자기를 품는 스키마와 int-or-string, map, enum 이 있다.
const appsDoc = `{"components":{"schemas":{
 "io.k8s.api.apps.v1.Deployment":{"type":"object","description":"Deployment enables declarative updates for Pods and ReplicaSets.",
   "x-kubernetes-group-version-kind":[{"group":"apps","version":"v1","kind":"Deployment"}],
   "properties":{"apiVersion":{"type":"string"},"kind":{"type":"string"},
     "metadata":{"allOf":[{"$ref":"#/components/schemas/io.k8s.apimachinery.pkg.apis.meta.v1.ObjectMeta"}],"default":{},"description":"Standard object's metadata. More info: x"},
     "spec":{"allOf":[{"$ref":"#/components/schemas/io.k8s.api.apps.v1.DeploymentSpec"}]},
     "status":{"type":"object","properties":{"replicas":{"type":"integer"}}}}},
 "io.k8s.apimachinery.pkg.apis.meta.v1.ObjectMeta":{"type":"object","properties":{
     "labels":{"type":"object","additionalProperties":{"type":"string"},"description":"Map of string keys and values."},
     "name":{"type":"string"}}},
 "io.k8s.api.apps.v1.DeploymentSpec":{"type":"object","required":["selector","template"],"properties":{
     "replicas":{"type":"integer","format":"int32","description":"Number of desired pods. This is a pointer to distinguish between explicit zero and not specified. Defaults to 1."},
     "paused":{"type":"boolean"},
     "selector":{"type":"object"},
     "template":{"type":"object","properties":{"spec":{"type":"object","properties":{
        "containers":{"type":"array","items":{"allOf":[{"$ref":"#/components/schemas/io.k8s.api.core.v1.Container"}]}},
        "args":{"type":"array","items":{"type":"string"}}}}}},
     "strategy":{"type":"object","properties":{"type":{"type":"string","enum":["Recreate","RollingUpdate"]},
        "rollingUpdate":{"type":"object","properties":{"maxSurge":{"x-kubernetes-int-or-string":true,"allOf":[{"$ref":"#/components/schemas/io.k8s.apimachinery.pkg.util.intstr.IntOrString"}]}}}}},
     "loop":{"$ref":"#/components/schemas/Loop"},
     "extra":{"type":"object","x-kubernetes-preserve-unknown-fields":true,"properties":{"known":{"type":"string"}}}}},
 "io.k8s.api.core.v1.Container":{"type":"object","required":["name"],"properties":{"name":{"type":"string"},"image":{"type":"string"}}},
 "io.k8s.apimachinery.pkg.util.intstr.IntOrString":{"type":"string","format":"int-or-string"},
 "Loop":{"type":"object","properties":{"next":{"$ref":"#/components/schemas/Loop"},"v":{"type":"string"}}}
}}}`

func TestBuildSchema(t *testing.T) {
	var doc struct {
		Components struct {
			Schemas map[string]*schemaNode `json:"schemas"`
		} `json:"components"`
	}
	if err := json.Unmarshal([]byte(appsDoc), &doc); err != nil {
		t.Fatal(err)
	}
	f := buildSchema(doc.Components.Schemas, "io.k8s.api.apps.v1.Deployment")
	get := func(path ...string) *SchemaField {
		cur := f
		for _, p := range path {
			if cur == nil {
				return nil
			}
			cur = cur.F[p]
		}
		return cur
	}
	if f.T != "o" || get("status") != nil {
		t.Fatalf("최상위는 객체, status 는 뺀다: %+v", f)
	}
	if m := get("metadata"); m.D != "Standard object's metadata." {
		t.Errorf("바깥 설명의 첫 문장: %q", m.D)
	}
	if l := get("metadata", "labels"); l.T != "o" || l.F != nil {
		t.Errorf("additionalProperties 는 아무 키나 쓰는 map: %+v", l)
	}
	spec := get("spec")
	if !reflect.DeepEqual(spec.R, []string{"selector", "template"}) {
		t.Errorf("필수 칸: %v", spec.R)
	}
	if r := get("spec", "replicas"); r.T != "n" || r.D != "Number of desired pods." {
		t.Errorf("정수: %+v", r)
	}
	if p := get("spec", "paused"); p.T != "b" || len(p.V) != 2 {
		t.Errorf("참/거짓: %+v", p)
	}
	c := get("spec", "template", "spec", "containers")
	if c.T != "a" || c.F["image"] == nil || !reflect.DeepEqual(c.R, []string{"name"}) {
		t.Errorf("객체 목록: %+v", c)
	}
	if a := get("spec", "template", "spec", "args"); a.T != "l" {
		t.Errorf("값 목록: %+v", a)
	}
	if s := get("spec", "strategy", "type"); !reflect.DeepEqual(s.V, []string{"Recreate", "RollingUpdate"}) {
		t.Errorf("enum: %+v", s)
	}
	if m := get("spec", "strategy", "rollingUpdate", "maxSurge"); m.T != "s" {
		t.Errorf("int-or-string 은 문자열로: %+v", m)
	}
	if e := get("spec", "extra"); !e.U || e.F["known"] == nil {
		t.Errorf("다른 키도 받는 객체는 u: %+v", e)
	}
	if spec.U || get("metadata").U {
		t.Errorf("적힌 키만 받는 객체는 u 가 아니다")
	}
	if l := get("metadata", "labels"); !l.U {
		t.Errorf("map 은 u: %+v", l)
	}
	// 자기를 품는 스키마는 두 번째부터 내용 없는 객체
	if n := get("spec", "loop", "next"); n.T != "o" || n.F != nil {
		t.Errorf("되풀이 끊기: %+v", n)
	}
	if v := get("spec", "loop", "v"); v == nil || v.T != "s" {
		t.Errorf("되풀이 밖의 칸은 그대로: %+v", v)
	}
}

func TestFirstSentence(t *testing.T) {
	if got := firstSentence("A  b.\n More info: x. Y"); got != "A b." {
		t.Errorf("%q", got)
	}
	long := strings.Repeat("가", 300)
	if got := firstSentence(long); len([]rune(got)) != schemaDescMax || !strings.HasSuffix(got, "…") {
		t.Errorf("자르기: %d", len([]rune(got)))
	}
}

func TestSchemaTarget(t *testing.T) {
	cases := []struct {
		apiVersion, kind string
		group, version   string
		ok               bool
	}{
		{"v1", "Pod", "", "v1", true},
		{"apps/v1", "Deployment", "apps", "v1", true},
		{"monitoring.coreos.com/v1", "ServiceMonitor", "monitoring.coreos.com", "v1", true},
		{"autoscaling/v2beta2", "HorizontalPodAutoscaler", "autoscaling", "v2beta2", true},
		{"/v1", "Pod", "", "", false},
		{"apps/v1/../x", "Deployment", "", "", false},
		{"apps/V1", "Deployment", "", "", false},
		{"apps/v1", "deployment", "", "", false},
		{"apps/v1", "Deploy/../x", "", "", false},
		{"", "Pod", "", "", false},
	}
	for _, c := range cases {
		g, v, _, ok := schemaTarget(c.apiVersion, c.kind)
		if ok != c.ok || (ok && (g != c.group || v != c.version)) {
			t.Errorf("%s %s: %q %q %v", c.apiVersion, c.kind, g, v, ok)
		}
	}
}

func TestSchemaAPI(t *testing.T) {
	type call struct{ user, path string }
	var calls []call
	var fetchErr error
	fetch := func(_ context.Context, username, path string) ([]byte, error) {
		calls = append(calls, call{username, path})
		if fetchErr != nil {
			return nil, fetchErr
		}
		return []byte(appsDoc), nil
	}
	f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}}
	var logs bytes.Buffer
	log := slog.New(slog.NewTextHandler(&logs, nil))
	srv := New(f, nil, nil, nil, nil, nil, nil, "default", "kubescope-users", log).WithSchema(fetch)
	now := time.Date(2026, 12, 17, 0, 0, 0, 0, time.UTC)
	srv.schemas.now = func() time.Time { return now }
	mux := http.NewServeMux()
	srv.Routes(mux)
	h := auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux)
	get := func(query string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", Path+"schema?"+query, nil)
		r.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}

	w := get("apiVersion=apps/v1&kind=Deployment")
	if w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	var out schemaOutput
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.Kind != "Deployment" || out.APIVersion != "apps/v1" || out.Fields.F["spec"] == nil {
		t.Fatalf("%v %s", err, w.Body)
	}
	if want := []call{{"system:serviceaccount:kubescope-users:u-" + user1, "/openapi/v3/apis/apps/v1"}}; !reflect.DeepEqual(calls, want) {
		t.Errorf("묻는 사람의 신원으로 그룹·판 문서를 읽는다: %v", calls)
	}
	if cc := w.Header().Get("Cache-Control"); cc != "private, max-age=600" {
		t.Errorf("Cache-Control %q", cc)
	}

	// 같은 그룹·판은 ttl 안에서 다시 읽지 않는다. 문서에 없는 종류는 404.
	if w := get("apiVersion=apps/v1&kind=StatefulSet"); w.Code != 404 {
		t.Errorf("없는 종류 %d", w.Code)
	}
	if len(calls) != 1 {
		t.Errorf("다시 읽었다: %v", calls)
	}
	now = now.Add(schemaTTL + time.Second)
	if w := get("apiVersion=apps/v1&kind=Deployment"); w.Code != 200 || len(calls) != 2 {
		t.Errorf("ttl 뒤에는 다시 읽는다: %d %v", w.Code, calls)
	}

	// core 는 /openapi/v3/api/v1
	fetchErr = errors.New("SECRET")
	if w := get("apiVersion=v1&kind=Pod"); w.Code != 502 || strings.Contains(w.Body.String(), "SECRET") || calls[len(calls)-1].path != "/openapi/v3/api/v1" {
		t.Errorf("API 서버 오류 %d %s %v", w.Code, w.Body, calls)
	}
	if w := get("apiVersion=apps/v1&kind=../x"); w.Code != 400 {
		t.Errorf("틀린 입력 %d", w.Code)
	}
	f.session = store.ErrNotFound
	if w := get("apiVersion=apps/v1&kind=Deployment"); w.Code != 401 {
		t.Errorf("로그인하지 않음 %d", w.Code)
	}
}
