package binder

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	ktest "k8s.io/client-go/testing"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	user1 = "11111111-1111-4111-8111-111111111111"
	user2 = "22222222-2222-4222-8222-222222222222"
)

var logsRole = access.RoleView // 보기 권한 하나에 연결하는 역할 하나

type fakeStore struct {
	grants  []access.Grant
	loadErr error
	saveErr error
	onLoad  func()
	saved   map[access.Binding]string
	syncErr error
	results []string // 남긴 결과: 이유와 거두지 못한 수
}

func (f *fakeStore) LoadAccess(context.Context) (*access.State, error) {
	if f.onLoad != nil {
		f.onLoad()
	}
	return access.NewState(time.Now(), []access.Unit{{ID: "top"}}, []access.User{{ID: user1, Unit: "top"}, {ID: user2, Unit: "top"}}, nil, nil, f.grants), f.loadErr
}

func (f *fakeStore) SaveBindings(_ context.Context, states map[access.Binding]string) error {
	f.saved = states
	return f.saveErr
}

func (f *fakeStore) SaveSync(ctx context.Context, problem string, unrevoked int) error {
	f.results = append(f.results, fmt.Sprintf("%s %d", problem, unrevoked))
	return errors.Join(f.syncErr, ctx.Err())
}

func logs(user, ns string) access.Grant {
	return access.Grant{ID: user + ns, User: user, Permission: access.ResourceView, Scope: access.Scope{Namespace: ns, Resource: "pods", Name: access.Any}}
}

func binding(user, ns string) access.Binding {
	return access.Binding{User: user, Namespace: ns, Role: logsRole}
}

func build(st Store, objects ...runtime.Object) (*Binder, *fake.Clientset) {
	kube := fake.NewClientset(objects...)
	return New(st, kube, "kubescope-users", slog.New(slog.NewTextHandler(io.Discard, nil))), kube
}

func made(t *testing.T, v access.Binding) *rbacv1.RoleBinding {
	t.Helper()
	b, _ := build(nil)
	rb, err := b.want(v)
	if err != nil {
		t.Fatal(err)
	}
	rb.UID = types.UID("uid-" + v.User)
	return rb
}

// writes 는 API 서버에 보낸 변경이다.
func writes(kube *fake.Clientset) []string {
	var out []string
	for _, a := range kube.Actions() {
		switch v := a.(type) {
		case ktest.CreateAction:
			rb, _ := v.GetObject().(metav1.Object)
			out = append(out, "create "+a.GetNamespace()+" "+rb.GetName())
		case ktest.DeleteAction:
			out = append(out, "delete "+a.GetNamespace()+" "+v.GetName())
		default:
			if a.GetVerb() != "list" {
				out = append(out, a.GetVerb())
			}
		}
	}
	return out
}

func TestSync(t *testing.T) {
	st := &fakeStore{grants: []access.Grant{logs(user1, "shop")}}
	stale := made(t, binding(user2, "shop"))
	b, kube := build(st, stale)
	if err := b.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	// 거두는 것이 먼저다.
	if got := writes(kube); !slices.Equal(got, []string{"delete shop " + logsRole + ".u-" + user2, "create shop " + logsRole + ".u-" + user1}) {
		t.Errorf("%v", got)
	}
	for _, a := range kube.Actions() {
		if d, ok := a.(ktest.DeleteActionImpl); ok && (d.DeleteOptions.Preconditions == nil || *d.DeleteOptions.Preconditions.UID != stale.UID) {
			t.Error("UID 를 정하지 않고 지웠다")
		}
	}
	if len(st.saved) != 1 || st.saved[binding(user1, "shop")] != store.BindingApplied {
		t.Errorf("상태: %v", st.saved)
	}
	rb, err := kube.RbacV1().RoleBindings("shop").Get(context.Background(), logsRole+".u-"+user1, metav1.GetOptions{})
	if err != nil || rb.RoleRef.Name != logsRole || rb.RoleRef.Kind != "ClusterRole" || len(rb.Subjects) != 1 ||
		rb.Subjects[0] != (rbacv1.Subject{Kind: "ServiceAccount", Name: "u-" + user1, Namespace: "kubescope-users"}) || rb.Labels[managedLabel] != manager {
		t.Errorf("%+v %v", rb, err)
	}
	// 이미 맞으면 아무것도 바꾸지 않는다.
	kube.ClearActions()
	if err := b.Sync(context.Background()); err != nil || len(writes(kube)) != 0 {
		t.Errorf("%v %v", err, writes(kube))
	}
	// 누가 지우면 다시 만들고, 권한을 거두면 지운다.
	if err := kube.RbacV1().RoleBindings("shop").Delete(context.Background(), rb.Name, metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	kube.ClearActions()
	if err := b.Sync(context.Background()); err != nil || !slices.Equal(writes(kube), []string{"create shop " + rb.Name}) {
		t.Errorf("%v %v", err, writes(kube))
	}
	st.grants = nil
	kube.ClearActions()
	if err := b.Sync(context.Background()); err != nil || !slices.Equal(writes(kube), []string{"delete shop " + rb.Name}) || len(st.saved) != 0 {
		t.Errorf("%v %v %v", err, writes(kube), st.saved)
	}
}

// 노드 권한은 ClusterRoleBinding 하나로 연결하고, 거두면 지운다. 노드 역할이 아닌 ClusterRoleBinding 은 표시가 있어도 건드리지 않는다.
func TestSyncClusterWide(t *testing.T) {
	node := access.Grant{ID: "n", User: user1, Permission: access.NodeCordon, Scope: access.Scope{Resource: "nodes", Name: "n1"}, Expires: time.Now().Add(time.Hour)}
	st := &fakeStore{grants: []access.Grant{node}}
	other := &rbacv1.ClusterRoleBinding{
		ObjectMeta: metav1.ObjectMeta{Name: access.RoleView + ".u-" + user2, Labels: map[string]string{managedLabel: manager}},
		RoleRef:    rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: "ClusterRole", Name: access.RoleView},
		Subjects:   []rbacv1.Subject{{Kind: rbacv1.ServiceAccountKind, Name: "u-" + user2, Namespace: "kubescope-users"}},
	}
	b, kube := build(st, other)
	if err := b.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	name := access.RoleNodeCordon + ".u-" + user1
	if got := writes(kube); !slices.Equal(got, []string{"create  " + name}) {
		t.Errorf("%v", got)
	}
	crb, err := kube.RbacV1().ClusterRoleBindings().Get(context.Background(), name, metav1.GetOptions{})
	if err != nil || crb.RoleRef.Name != access.RoleNodeCordon || crb.Subjects[0].Name != "u-"+user1 {
		t.Fatalf("%+v %v", crb, err)
	}
	if st.saved[access.Binding{User: user1, Role: access.RoleNodeCordon}] != store.BindingApplied {
		t.Errorf("상태: %v", st.saved)
	}
	kube.ClearActions()
	if err := b.Sync(context.Background()); err != nil || len(writes(kube)) != 0 {
		t.Errorf("이미 맞음: %v %v", err, writes(kube))
	}
	st.grants = nil
	kube.ClearActions()
	if err := b.Sync(context.Background()); err != nil || !slices.Equal(writes(kube), []string{"delete  " + name}) {
		t.Errorf("거둠: %v %v", err, writes(kube))
	}
	if _, err := kube.RbacV1().ClusterRoleBindings().Get(context.Background(), other.Name, metav1.GetOptions{}); err != nil {
		t.Error("노드 역할이 아닌 것을 지웠다")
	}
}

func TestSyncLeavesOthersAlone(t *testing.T) {
	var objects []runtime.Object
	for i, edit := range []func(rb *rbacv1.RoleBinding){
		func(rb *rbacv1.RoleBinding) { rb.Labels = nil },
		func(rb *rbacv1.RoleBinding) { rb.Name = "other" },
		func(rb *rbacv1.RoleBinding) { rb.Name = logsRole + "." + user2 },
		func(rb *rbacv1.RoleBinding) { rb.RoleRef.Name = "cluster-admin" },
		func(rb *rbacv1.RoleBinding) { rb.RoleRef.Kind = "Role" },
		func(rb *rbacv1.RoleBinding) { rb.Subjects[0].Name = "u-" + user1 },
		func(rb *rbacv1.RoleBinding) { rb.Subjects[0].Namespace = "bank" },
		func(rb *rbacv1.RoleBinding) { rb.Subjects = append(rb.Subjects, rb.Subjects[0]) },
		func(rb *rbacv1.RoleBinding) { rb.Subjects = nil },
	} {
		rb := made(t, binding(user2, "ns"+string(rune('a'+i))))
		edit(rb)
		objects = append(objects, rb)
	}
	b, kube := build(&fakeStore{}, objects...)
	if err := b.Sync(context.Background()); err != nil || len(writes(kube)) != 0 {
		t.Errorf("%v %v", err, writes(kube))
	}
	// 있어야 하는 것과 이름만 같으면 덮어쓰지 않고 알린다.
	fakeOne := made(t, binding(user1, "shop"))
	fakeOne.RoleRef.Name = "cluster-admin"
	st := &fakeStore{grants: []access.Grant{logs(user1, "shop")}}
	b, kube = build(st, fakeOne)
	if err := b.Sync(context.Background()); err != nil || st.saved[binding(user1, "shop")] != store.BindingConflict {
		t.Errorf("%v %v", err, st.saved)
	}
	if rb, err := kube.RbacV1().RoleBindings("shop").Get(context.Background(), fakeOne.Name, metav1.GetOptions{}); err != nil || rb.RoleRef.Name != "cluster-admin" {
		t.Errorf("%+v %v", rb, err)
	}
}

func TestSyncFailures(t *testing.T) {
	ctx := context.Background()
	stale := made(t, binding(user2, "shop"))
	// 어느 한쪽을 읽지 못하면 아무것도 바꾸지 않는다.
	st := &fakeStore{loadErr: errors.New("db")}
	b, kube := build(st, stale)
	if err := b.Sync(ctx); err == nil || len(writes(kube)) != 0 || st.saved != nil {
		t.Errorf("DB 오류: %v %v", err, writes(kube))
	}
	st = &fakeStore{grants: []access.Grant{logs(user1, "shop")}}
	b, kube = build(st, stale)
	kube.PrependReactor("list", "rolebindings", func(ktest.Action) (bool, runtime.Object, error) { return true, nil, errors.New("x") })
	if err := b.Sync(ctx); err == nil || len(writes(kube)) != 0 || st.saved != nil {
		t.Errorf("목록 오류: %v %v", err, writes(kube))
	}

	b, kube = build(&fakeStore{}, stale)
	kube.PrependReactor("list", "namespaces", func(ktest.Action) (bool, runtime.Object, error) { return true, nil, errors.New("x") })
	if err := b.Sync(ctx); err == nil || len(writes(kube)) != 0 {
		t.Errorf("네임스페이스 목록 오류: %v %v", err, writes(kube))
	}

	// 거두지 못한 것이 있으면 오류지만 나머지는 계속하고, 다음 번에 다시 한다.
	b, kube = build(st, stale)
	broken := true
	kube.PrependReactor("delete", "rolebindings", func(ktest.Action) (bool, runtime.Object, error) { return broken, nil, errors.New("x") })
	if err := b.Sync(ctx); err == nil || st.saved[binding(user1, "shop")] != store.BindingApplied {
		t.Errorf("거두기 실패: %v %v", err, st.saved)
	}
	broken = false
	kube.ClearActions()
	if err := b.Sync(ctx); err != nil || !slices.Equal(writes(kube), []string{"delete shop " + stale.Name}) {
		t.Errorf("다시 거두기: %v %v", err, writes(kube))
	}

	gr := rbacv1.Resource("rolebindings")
	for want, kerr := range map[string]error{
		store.BindingDenied:   apierrors.NewForbidden(gr, "x", nil),
		store.BindingMissing:  apierrors.NewNotFound(gr, "x"),
		store.BindingConflict: apierrors.NewAlreadyExists(gr, "x"),
		store.BindingError:    errors.New("x"),
	} {
		b, kube = build(st)
		kube.PrependReactor("create", "rolebindings", func(ktest.Action) (bool, runtime.Object, error) { return true, nil, kerr })
		if err := b.Sync(ctx); err != nil || st.saved[binding(user1, "shop")] != want {
			t.Errorf("%s: %v %v", want, err, st.saved)
		}
	}
}

// 맞춘 결과를 남긴다. 남기지 못해도 거두는 일은 한다.
func TestSyncResult(t *testing.T) {
	ctx := context.Background()
	stale := made(t, binding(user2, "shop"))
	fail := func(verb, resource string) func(*fake.Clientset) {
		return func(kube *fake.Clientset) {
			kube.PrependReactor(verb, resource, func(ktest.Action) (bool, runtime.Object, error) { return true, nil, errors.New("x") })
		}
	}
	for _, c := range []struct {
		name  string
		st    *fakeStore
		setup func(*fake.Clientset)
		want  string
	}{
		{"성공", &fakeStore{}, nil, " 0"},
		{"바인딩 목록", &fakeStore{}, fail("list", "rolebindings"), "read 0"},
		{"네임스페이스 목록", &fakeStore{}, fail("list", "namespaces"), "read 0"},
		{"권한 읽기", &fakeStore{loadErr: errors.New("db")}, nil, "db 0"},
		{"상태 저장", &fakeStore{saveErr: errors.New("db")}, nil, "db 0"},
		{"거두기", &fakeStore{}, fail("delete", "rolebindings"), "revoke 1"},
		{"거두기와 상태 저장", &fakeStore{saveErr: errors.New("db")}, fail("delete", "rolebindings"), "revoke 1"},
	} {
		b, kube := build(c.st, stale)
		if c.setup != nil {
			c.setup(kube)
		}
		if err := b.Sync(ctx); (err == nil) != (c.want == " 0") || !slices.Equal(c.st.results, []string{c.want}) {
			t.Errorf("%s: %v %q", c.name, err, c.st.results)
		}
	}

	st := &fakeStore{syncErr: errors.New("db")}
	b, kube := build(st, stale)
	if err := b.Sync(ctx); err == nil || len(writes(kube)) != 1 {
		t.Errorf("결과를 남기지 못했을 때: %v %v", err, writes(kube))
	}
	// 끄는 중이면 실패로 남기지 않는다.
	stopped, cancel := context.WithCancel(ctx)
	st = &fakeStore{onLoad: cancel}
	b, _ = build(st)
	if _ = b.Sync(stopped); len(st.results) != 0 {
		t.Errorf("끄는 중: %q", st.results)
	}
}

// 목록을 읽은 뒤에 거둔 권한을 다시 만들지 않는다.
func TestSyncReadsGrantsLast(t *testing.T) {
	st := &fakeStore{grants: []access.Grant{logs(user1, "shop")}}
	b, kube := build(st)
	listed := false
	st.onLoad = func() { listed = len(kube.Actions()) == 3 && len(writes(kube)) == 0 } // RoleBinding, ClusterRoleBinding, 네임스페이스 목록
	if err := b.Sync(context.Background()); err != nil || !listed {
		t.Errorf("권한을 목록보다 먼저 읽었다: %v", err)
	}
}

// 패턴은 있는 네임스페이스마다 연결하고, 새로 생긴 것도 따라간다. 시스템 네임스페이스와 지우는 중인 것은 뺀다.
func TestSyncPattern(t *testing.T) {
	ctx := context.Background()
	ns := func(name string) *corev1.Namespace {
		return &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: name}}
	}
	gone := ns("gone")
	gone.DeletionTimestamp, gone.Finalizers = &metav1.Time{Time: time.Now()}, []string{"x"}
	st := &fakeStore{grants: []access.Grant{logs(user1, access.Any)}}
	b, kube := build(st, ns("shop"), ns("kube-system"), ns("kubescope"), gone)
	name := logsRole + ".u-" + user1
	if err := b.Sync(ctx); err != nil || !slices.Equal(writes(kube), []string{"create shop " + name}) {
		t.Errorf("%v %v", err, writes(kube))
	}
	if _, err := kube.CoreV1().Namespaces().Create(ctx, ns("bank"), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	kube.ClearActions()
	if err := b.Sync(ctx); err != nil || !slices.Equal(writes(kube), []string{"create bank " + name}) || len(st.saved) != 2 {
		t.Errorf("%v %v %v", err, writes(kube), st.saved)
	}
	st.grants = nil
	kube.ClearActions()
	if err := b.Sync(ctx); err != nil || len(writes(kube)) != 2 || len(st.saved) != 0 {
		t.Errorf("%v %v", err, writes(kube))
	}
}

// 보호하는 네임스페이스의 다른 역할은 정책이 최고 관리자 표시를 확인한다. 표시를 먼저 만들어야 한 번에 맞춰진다.
func TestSyncCreatesRootMarkerFirst(t *testing.T) {
	st := &rootStore{}
	b, kube := build(st, &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "kube-system"}})
	for i := 0; i < 5; i++ { // map 순서는 매번 다르다
		kube.ClearActions()
		for _, rb := range must(kube.RbacV1().RoleBindings("kube-system").List(context.Background(), metav1.ListOptions{})).Items {
			_ = kube.RbacV1().RoleBindings("kube-system").Delete(context.Background(), rb.Name, metav1.DeleteOptions{})
		}
		kube.ClearActions()
		if err := b.Sync(context.Background()); err != nil {
			t.Fatal(err)
		}
		got := writes(kube)
		if len(got) < 2 || got[0] != "create kube-system "+access.RoleRoot+".u-"+user1 {
			t.Fatalf("표시가 먼저가 아니다: %v", got)
		}
	}
}

type rootStore struct{ fakeStore }

func (f *rootStore) LoadAccess(context.Context) (*access.State, error) {
	return access.NewState(time.Now(), []access.Unit{{ID: "top"}}, []access.User{{ID: user1, Unit: "top", Root: true}}, nil, nil, nil), nil
}

func must[T any](v T, err error) T {
	if err != nil {
		panic(err)
	}
	return v
}

// ClusterRoleBinding 을 다룰 권한이 아직 없으면(관리기의 권한 파일을 적용하기 전) 노드 역할만 막혔다고 적고
// 네임스페이스의 바인딩은 그대로 맞춘다. 실패로 알리면 새 버전이 준비되지 못해 배포가 멈춘다.
func TestSyncWithoutClusterRBAC(t *testing.T) {
	node := access.Grant{ID: "n", User: user1, Permission: access.NodeCordon, Scope: access.Scope{Resource: "nodes", Name: "n1"}, Expires: time.Now().Add(time.Hour)}
	view := access.Grant{ID: "v", User: user1, Permission: access.ResourceView, Scope: access.Scope{Namespace: "shop", Resource: "pods", Name: "*"}}
	st := &fakeStore{grants: []access.Grant{node, view}}
	b, kube := build(st)
	kube.PrependReactor("*", "clusterrolebindings", func(ktest.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(rbacv1.Resource("clusterrolebindings"), "", errors.New("RBAC"))
	})
	if err := b.Sync(context.Background()); err != nil {
		t.Fatalf("실패로 알렸다: %v", err)
	}
	if got := writes(kube); len(got) != 1 || !strings.HasPrefix(got[0], "create shop "+access.RoleView) {
		t.Errorf("%v", got)
	}
	if st.saved[access.Binding{User: user1, Role: access.RoleNodeCordon}] != store.BindingDenied {
		t.Errorf("상태: %v", st.saved)
	}
}
