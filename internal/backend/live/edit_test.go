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
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	kjson "k8s.io/apimachinery/pkg/util/json"
	"k8s.io/apimachinery/pkg/util/validation/field"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/auth"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const editObject = `{"apiVersion":"apps/v1","kind":"Deployment",
"metadata":{"name":"web","namespace":"shop","uid":"d1","resourceVersion":"7","generation":3,"labels":{"app":"web"},
 "annotations":{"note":"a","kubectl.kubernetes.io/last-applied-configuration":"SECRET-applied"},
 "managedFields":[{"manager":"x"}]},
"spec":{"replicas":2,"template":{"metadata":{"creationTimestamp":null,"labels":{"app":"web"}},"spec":{
 "containers":[
  {"name":"app","image":"app:1","command":["sh","-c","SECRET-cmd"],"env":[{"name":"A","value":"SECRET-a"},{"name":"B","value":"SECRET-b"}],"resources":{"limits":{"cpu":"1"}}},
  {"name":"side","image":"side:1","args":["SECRET-arg"],"ports":[{"containerPort":80},{"containerPort":81}]}],
 "volumes":[{"name":"tmp","emptyDir":{}}]}}},
"status":{"replicas":2}}`

func parse(t *testing.T, s string) map[string]any {
	t.Helper()
	var out map[string]any
	if err := kjson.Unmarshal([]byte(s), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func text(t *testing.T, v any) string {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// shownObject 는 화면이 받는, 가린 객체의 JSON 이다.
func shownObject(t *testing.T, raw string) string {
	obj := parse(t, raw)
	redact(obj)
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(obj); err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(b.String())
}

func TestRestore(t *testing.T) {
	const appEnv = `[{"name":"A","value":"<가림>"},{"name":"B","value":"<가림>"}]`
	cases := []struct {
		name     string
		old, new string // 가린 객체에서 바꿀 글
		want     []string
		not      []string
		err      error
	}{
		{name: "이미지만", old: `"app:1"`, new: `"app:2"`, want: []string{`"app:2"`, "SECRET-a", "SECRET-b", "SECRET-cmd", "SECRET-arg", "SECRET-applied"}},
		{name: "환경 변수 하나를 새 값으로", old: `"A","value":"<가림>"`, new: `"A","value":"new"`, want: []string{`"A","value":"new"`, `"B","value":"SECRET-b"`}, not: []string{"SECRET-a\""}},
		{name: "환경 변수 순서를 바꿔도 이름을 따라간다", old: appEnv, new: `[{"name":"B","value":"<가림>"},{"name":"A","value":"<가림>"}]`, want: []string{`[{"name":"B","value":"SECRET-b"},{"name":"A","value":"SECRET-a"}]`}},
		{name: "환경 변수 지우기", old: appEnv, new: `[{"name":"B","value":"<가림>"}]`, want: []string{`"env":[{"name":"B","value":"SECRET-b"}]`}, not: []string{`"SECRET-a"`}},
		{name: "환경 변수 더하기", old: appEnv, new: `[{"name":"C","value":"c"},{"name":"A","value":"<가림>"},{"name":"B","value":"<가림>"}]`, want: []string{`[{"name":"C","value":"c"},{"name":"A","value":"SECRET-a"},{"name":"B","value":"SECRET-b"}]`}},
		{name: "명령을 통째로 새로", old: `"command":["<가림>"]`, new: `"command":["run"]`, want: []string{`"command":["run"]`, "SECRET-arg"}, not: []string{"SECRET-cmd"}},
		{name: "이름 없는 목록에서 하나 지우기", old: `[{"containerPort":80},{"containerPort":81}]`, new: `[{"containerPort":81}]`, want: []string{`"ports":[{"containerPort":81}]`, "SECRET-arg"}},
		{name: "빈 값은 남긴다", old: `"spec":{"replicas":2`, new: `"spec":{"replicas":3`, want: []string{`"emptyDir":{}`, `"replicas":3`}},

		{name: "환경 변수 이름을 바꾸면 값을 옮길 수 없다", old: `"A","value":"<가림>"`, new: `"X","value":"<가림>"`, err: errMasked},
		{name: "환경 변수를 다른 컨테이너로", old: `"image":"side:1"`, new: `"image":"side:1","env":[{"name":"A","value":"<가림>"}]`, err: errMasked},
		{name: "컨테이너 이름 바꾸기", old: `"name":"app"`, new: `"name":"app2"`, err: errMasked},
		{name: "같은 이름이 둘", old: appEnv, new: `[{"name":"A","value":"<가림>"},{"name":"A","value":"<가림>"}]`, err: errMasked},
		{name: "라벨로", old: `"labels":{"app":"web"},"name"`, new: `"labels":{"app":"<가림>"},"name"`, err: errMasked},
		{name: "라벨 이름으로", old: `"labels":{"app":"web"},"name"`, new: `"labels":{"<가림>":"web"},"name"`, err: errMasked},
		{name: "환경 변수 값의 일부로", old: `"A","value":"<가림>"`, new: `"A","value":"x<가림>"`, err: errMasked},
		{name: "명령에 덧붙이기", old: `"args":["<가림>"]`, new: `"args":["<가림>","x"]`, err: errMasked},
		{name: "명령을 다른 자리로", old: `"args":["<가림>"]`, new: `"command":["<가림>"]`, err: errMasked},
		{name: "숨긴 어노테이션 덮어쓰기", old: `"note":"a"`, new: `"note":"a","kubectl.kubernetes.io/last-applied-configuration":"x"`, err: errHidden},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			shown := shownObject(t, editObject)
			if strings.Count(shown, c.old) != 1 {
				t.Fatalf("바꿀 글이 %d번 나온다: %s", strings.Count(shown, c.old), shown)
			}
			obj := parse(t, editObject)
			got, err := restore(part(parse(t, shown)), part(parse(t, strings.Replace(shown, c.old, c.new, 1))), part(obj))
			if !errors.Is(err, c.err) {
				t.Fatalf("오류 %v, 기대 %v", err, c.err)
			}
			if err != nil {
				return
			}
			s := text(t, got)
			if strings.Contains(s, "가림") {
				t.Errorf("가린 글이 그대로 저장된다: %s", s)
			}
			for _, w := range c.want {
				if !strings.Contains(s, w) {
					t.Errorf("%s 가 없다: %s", w, s)
				}
			}
			for _, n := range c.not {
				if strings.Contains(s, n) {
					t.Errorf("%s 가 남았다: %s", n, s)
				}
			}
			if !same(obj, parse(t, editObject)) {
				t.Error("읽은 객체를 바꿨다")
			}
		})
	}
}

func TestMergeDiff(t *testing.T) {
	from := parse(t, `{"a":1,"b":{"c":1,"d":2},"e":[1,2],"same":{"x":1}}`)
	to := parse(t, `{"b":{"c":1,"d":3,"n":{}},"e":[2],"same":{"x":1}}`)
	if got := text(t, mergeDiff(from, to)); got != `{"a":null,"b":{"d":3,"n":{}},"e":[2]}` {
		t.Error(got)
	}
}

func TestCompare(t *testing.T) {
	for _, c := range []struct{ before, after, want string }{
		{`{"c":[{"name":"a","image":"1"}]}`, `{"c":[{"name":"a","image":"2"}]}`, "c[a].image"},
		{`{"c":[{"name":"a"}]}`, `{"c":[{"name":"a"},{"name":"b"}]}`, "c[b]"},
		{`{"c":[{"name":"a"},{"name":"b"}]}`, `{"c":[{"name":"b"}]}`, "c[a]"},
		{`{"c":[{"name":"a"},{"name":"b"}]}`, `{"c":[{"name":"b"},{"name":"a"}]}`, "c"},
		{`{"c":[{"name":"a"}]}`, `{"c":[{"name":"b"},{"name":"a"}]}`, "c"},
		{`{"m":{"x/y":"1"}}`, `{"m":{"x/y":"2"}}`, `m["x/y"]`},
		{`{"p":[1]}`, `{"p":[2]}`, "p"},
		{`{"a":1}`, `{"b":1}`, "a,b"},
	} {
		var got []string
		compare("", parse(t, c.before), parse(t, c.after), func(f fieldChange) { got = append(got, f.Path) })
		if strings.Join(got, ",") != c.want {
			t.Errorf("%s -> %s: %v, 기대 %s", c.before, c.after, got, c.want)
		}
	}
}

func TestEditResource(t *testing.T) {
	web := access.Scope{Namespace: "shop", Group: "apps", Resource: "deployments", Name: "web"}
	g := grant(access.ResourcePatch, web)
	g.Expires = time.Now().Add(time.Hour)
	allowed := []access.Grant{g}
	gr := schema.GroupResource{Group: "apps", Resource: "deployments"}
	forbidden := apierrors.NewForbidden(gr, "web", errors.New("SECRET"))
	policy := apierrors.NewForbidden(gr, "web", errors.New("ValidatingAdmissionPolicy 'kubescope-users-changes' SECRET"))
	invalid := apierrors.NewInvalid(schema.GroupKind{Group: "apps", Kind: "Deployment"}, "web", field.ErrorList{field.Invalid(field.NewPath("spec", "replicas"), "SECRET", "SECRET")})
	shown := shownObject(t, editObject)
	const oldImage, newImage = `"image":"app:1"`, `"image":"app:2"`
	edit := func(old, repl string) string { return strings.Replace(shown, old, repl, 1) }
	image := edit(oldImage, newImage)
	both := []string{"dry", "run"}
	root := func(f *fakeStore, _ map[string]any) { f.root = true }
	cases := []struct {
		name   string
		edit   func(f *fakeStore, obj map[string]any)
		grants []access.Grant
		object string // 고친 것. 없으면 이미지만 바꾼다
		extra  string
		kind   string
		read   error
		dry    error
		run    error
		status int
		calls  []string
		audits []string
		says   string
	}{
		{name: "수정", grants: allowed, status: 200, calls: both, audits: []string{"started|", "done|"}, says: `"applied":true`},
		{name: "미리보기", grants: allowed, extra: `"preview":true,`, status: 200, calls: []string{"dry"}, says: `containers[app].image`},
		{name: "최고 관리자는 받지 않아도 된다", edit: root, status: 200, calls: both, audits: []string{"started|", "done|"}},
		{name: "최고 관리자도 RBAC 을 따른다", edit: root, dry: forbidden, status: 403, calls: []string{"dry"}, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "YAML 보기만 있다", grants: []access.Grant{grant(access.ResourceYAML, web)}, status: 403, audits: []string{"denied|forbidden"}},
		{name: "권한이 없다", status: 404, audits: []string{"denied|not_found"}},
		{name: "상태만 바뀐 것은 괜찮다", grants: allowed, status: 200, calls: both, audits: []string{"started|", "done|"}, edit: func(_ *fakeStore, o map[string]any) {
			o["status"] = map[string]any{"replicas": int64(9)}
			o["metadata"].(map[string]any)["generation"] = int64(99)
		}},
		{name: "그 사이에 spec 이 바뀌었다", grants: allowed, status: 409, edit: func(_ *fakeStore, o map[string]any) { o["spec"].(map[string]any)["replicas"] = int64(5) }},
		{name: "다시 만들어진 객체", grants: allowed, status: 404, edit: func(_ *fakeStore, o map[string]any) { o["metadata"].(map[string]any)["uid"] = "d2" }},
		{name: "바뀐 것이 없다", grants: allowed, object: shown, status: 409},
		{name: "이름 바꾸기", grants: allowed, object: edit(`"name":"web"`, `"name":"other"`), status: 422},
		{name: "finalizer 더하기", grants: allowed, object: edit(`"name":"web"`, `"finalizers":["x/y"],"name":"web"`), status: 422},
		{name: "status 바꾸기", grants: allowed, object: edit(`"status":{"replicas":2}`, `"status":{"replicas":3}`), status: 422},
		{name: "가린 값을 옮긴다", grants: allowed, object: edit(`"image":"side:1"`, `"image":"<가림>"`), status: 422},
		{name: "읽을 RBAC 이 없다", grants: allowed, read: forbidden, status: 403, audits: []string{"denied|kubernetes_forbidden"}},
		{name: "정책이 막는다", grants: allowed, dry: policy, status: 403, calls: []string{"dry"}, audits: []string{"denied|policy_denied"}},
		{name: "API 서버가 받지 않으면 필드만 알린다", grants: allowed, dry: invalid, status: 422, calls: []string{"dry"}, says: "spec.replicas"},
		{name: "모르는 필드", grants: allowed, dry: apierrors.NewBadRequest(`unknown field "SECRET"`), status: 422, calls: []string{"dry"}},
		{name: "실행할 때 바뀌었다", grants: allowed, run: apierrors.NewConflict(gr, "web", errors.New("SECRET")), status: 409, calls: both, audits: []string{"started|", "failed|changed"}},
		{name: "답을 받지 못했다", grants: allowed, run: context.DeadlineExceeded, status: 502, calls: both, audits: []string{"started|", "unknown|unknown_result"}},
		{name: "시도를 남기지 못하면 바꾸지 않는다", grants: allowed, status: 500, calls: []string{"dry"}, audits: []string{"started|"}, edit: func(f *fakeStore, _ map[string]any) { f.auditFail = "started" }},
		{name: "Pod", grants: allowed, kind: "Pod", status: 400},
		{name: "ConfigMap", grants: allowed, kind: "ConfigMap", status: 400},
		{name: "모르는 입력", grants: allowed, extra: `"force":true,`, status: 400},
		{name: "객체가 null", grants: allowed, object: "null", status: 400},
		{name: "너무 크다", grants: allowed, object: edit(`"note":"a"`, `"note":"`+strings.Repeat("a", maxEdit)+`"`), status: 400},
		{name: "로그인하지 않음", grants: allowed, edit: func(f *fakeStore, _ map[string]any) { f.session = store.ErrNotFound }, status: 401},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeStore{actor: store.Actor{ID: user1, Name: "u"}, grants: c.grants}
			obj := parse(t, editObject)
			if c.edit != nil {
				c.edit(f, obj)
			}
			who := "system:serviceaccount:kubescope-users:u-" + user1
			var calls []string
			var logs bytes.Buffer
			log := slog.New(slog.NewTextHandler(&logs, nil))
			mux := http.NewServeMux()
			New(f, nil, nil, func(_ context.Context, username string, _ schema.GroupVersionResource, _, _ string) (*unstructured.Unstructured, error) {
				if username != who {
					t.Errorf("읽은 신원 %s", username)
				}
				return &unstructured.Unstructured{Object: runtime.DeepCopyJSON(obj)}, c.read
			}, func(_ context.Context, username string, r schema.GroupVersionResource, ns, name, sub string, patch []byte, dryRun bool) error {
				if username != who || r.Resource != "deployments" || ns != "shop" || name != "web" || sub != "" {
					t.Errorf("바꾼 대상 %s %s %s/%s %s", username, r.Resource, ns, name, sub)
				}
				var p map[string]any
				if err := json.Unmarshal(patch, &p); err != nil || text(t, p["metadata"]) != `{"resourceVersion":"7","uid":"d1"}` ||
					!strings.Contains(string(patch), "SECRET-cmd") || strings.Contains(string(patch), "가림") || strings.Contains(string(patch), "SECRET-applied") || strings.Contains(string(patch), "replicas") {
					t.Errorf("patch %v %s", err, patch)
				}
				if dryRun {
					calls = append(calls, "dry")
					return c.dry
				}
				calls = append(calls, "run")
				return c.run
			}, nil, nil, "default", "kubescope-users", log).Routes(mux)
			object, kind := c.object, c.kind
			if object == "" {
				object = image
			}
			if kind == "" {
				kind = "Deployment"
			}
			body := `{` + c.extra + `"kind":"` + kind + `","namespace":"shop","name":"web","uid":"d1","base":` + shown + `,"object":` + object + `}`
			req := httptest.NewRequest("POST", Path+"resources/edit", strings.NewReader(body))
			req.Header.Set("Origin", origin)
			req.AddCookie(&http.Cookie{Name: "__Host-kubescope", Value: "s"})
			w := httptest.NewRecorder()
			auth.New(auth.Config{Issuer: store.LocalIssuer, PublicURL: origin}, f, log).Protect(mux).ServeHTTP(w, req)
			if w.Code != c.status || !strings.Contains(w.Body.String(), c.says) {
				t.Fatalf("응답 %d, 기대 %d %q: %s", w.Code, c.status, c.says, w.Body)
			}
			if got, want := strings.Join(calls, ","), strings.Join(c.calls, ","); got != want {
				t.Errorf("보낸 변경 %q, 기대 %q", got, want)
			}
			if got, want := strings.Join(f.audits, ","), strings.Join(c.audits, ","); got != want {
				t.Errorf("감사 기록 %q, 기대 %q", got, want)
			}
			if all := w.Body.String() + logs.String(); strings.Contains(all, "SECRET") {
				t.Errorf("가린 값이나 오류 문장이 나왔다: %s", all)
			}
			if c.status == 200 {
				var out editOutput
				if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || len(out.Changes) != 1 || !out.Rolls || out.Changes[0].Before != "app:1" || out.Changes[0].After != "app:2" {
					t.Errorf("%v %s", err, w.Body)
				}
			}
		})
	}
}

func TestBadFields(t *testing.T) {
	err := &apierrors.StatusError{ErrStatus: metav1.Status{Details: &metav1.StatusDetails{Causes: []metav1.StatusCause{{Field: "patch"}, {Field: "spec.a", Message: "SECRET"}, {Field: "spec.a"}, {Field: ""}, {Field: strings.Repeat("x", 201)}}}}}
	if got := badFields(err); len(got) != 1 || got[0] != "spec.a" {
		t.Error(got)
	}
	// 실제 API 서버처럼 객체 전체가 앞에 오고, 객체 안에 비슷한 글이 있어도 마지막 것만 본다.
	strict := apierrors.NewInvalid(schema.GroupKind{Group: "apps", Kind: "Deployment"}, "web", field.ErrorList{field.Invalid(field.NewPath("patch"),
		`{"env":"SECRET strict decoding error: unknown field \"SECRET\""}`, `strict decoding error: unknown field "spec.replicaz", unknown field "spec.template.spec.containers[0].imag"`)})
	if got := strings.Join(badFields(strict), ","); got != "spec.replicaz,spec.template.spec.containers[0].imag" {
		t.Error(got)
	}
	if status, code, msg := editError(strict); status != 422 || code != "rejected" || strings.Contains(msg, "SECRET") || !strings.Contains(msg, "spec.replicaz") {
		t.Error(status, code, msg)
	}
}

// 서버, 정책, 화면이 고칠 수 있는 종류가 같아야 한다.
func TestEditableKinds(t *testing.T) {
	policy, err := os.ReadFile("../../../deploy/kubescope-live/changes-policy.yaml")
	if err != nil {
		t.Fatal(err)
	}
	web, err := os.ReadFile("../../../web/src/lib/changeKinds.ts")
	if err != nil {
		t.Fatal(err)
	}
	list := regexp.MustCompile(`(?s)in \['apps/deployments'.*?\]`).FindString(string(policy))
	shown := regexp.MustCompile(`(?s)EDIT_KINDS.*?\]`).FindString(string(web))
	for kind, r := range readable {
		if strings.Contains(list, "'"+r.Group+"/"+r.Resource+"'") != editable[kind] || strings.Contains(shown, `"`+kind+`"`) != editable[kind] {
			t.Errorf("%s 가 다르다", kind)
		}
	}
	if n, m := len(regexp.MustCompile(`'[^']+'`).FindAllString(list, -1)), len(regexp.MustCompile(`"[A-Za-z]+"`).FindAllString(shown, -1)); n != len(editable) || m != len(editable) {
		t.Errorf("정책 %d개, 화면 %d개, 서버 %d개", n, m, len(editable))
	}
}
