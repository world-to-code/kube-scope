// Package binder 는 KubeScope 에서 준 쿠버네티스 권한과 실제 RoleBinding 을 맞춘다.
// 네임스페이스가 없는 리소스(노드)의 역할은 ClusterRoleBinding 으로 맞춘다 (access.ClusterWide).
//
// 이벤트를 따라가지 않고 매번 전부 비교한다. 그래서 실패하거나 꺼져 있던 동안의 변경도 다음 번에 맞춰진다.
// 만들고 지우기만 하며, 무엇을 할 수 있는지는 deploy/kubescope-access 의 정책이 한 번 더 좁힌다.
package binder

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/kubeid"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	managedLabel = "app.kubernetes.io/managed-by"
	manager      = "kubescope-access"
	syncTimeout  = time.Minute
	saveTimeout  = 5 * time.Second
)

// Store 는 있어야 하는 것을 읽고 확인한 상태를 남긴다.
type Store interface {
	LoadAccess(ctx context.Context) (*access.State, error)
	SaveBindings(ctx context.Context, states map[access.Binding]string) error
	SaveSync(ctx context.Context, problem string, unrevoked int) error
}

// Binder 는 관리기다.
type Binder struct {
	store         Store
	kube          kubernetes.Interface
	identities    string
	log           *slog.Logger
	last          map[access.Binding]string // 바뀐 것만 로그에 남기려고 기억한다
	warnedCluster bool                      // ClusterRoleBinding 권한이 없다고 한 번 알렸다
	warnedDenied  map[string]bool           // 거부된 이유를 한 번 알린 바인딩
}

func New(st Store, kube kubernetes.Interface, identities string, log *slog.Logger) *Binder {
	return &Binder{store: st, kube: kube, identities: identities, log: log}
}

// want 는 b 를 나타내는 RoleBinding 이다. 이름이 정해져 있어서 다시 시도해도 하나만 생긴다.
func (b *Binder) want(v access.Binding) (*rbacv1.RoleBinding, error) {
	username, err := kubeid.Username(b.identities, v.User)
	if err != nil {
		return nil, err
	}
	name := username[strings.LastIndex(username, ":")+1:]
	return &rbacv1.RoleBinding{
		ObjectMeta: metav1.ObjectMeta{Namespace: v.Namespace, Name: v.Role + "." + name, Labels: map[string]string{managedLabel: manager}},
		RoleRef:    rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: "ClusterRole", Name: v.Role},
		Subjects:   []rbacv1.Subject{{Kind: rbacv1.ServiceAccountKind, Name: name, Namespace: b.identities}},
	}, nil
}

// read 는 관리기가 만든 바인딩이면 그것이 나타내는 값을 준다. 하나라도 다르면 아니다.
// ClusterRoleBinding 은 Namespace 를 비워 넘긴다. 노드 역할이 아니면 관리기가 만든 것이 아니다.
func (b *Binder) read(rb rbacv1.RoleBinding) (access.Binding, bool) {
	role, name, _ := strings.Cut(rb.Name, ".")
	v := access.Binding{User: strings.TrimPrefix(name, "u-"), Namespace: rb.Namespace, Role: role}
	want, err := b.want(v)
	return v, err == nil && (rb.Namespace == "") == access.ClusterWide(role) && want.Name == rb.Name && rb.Labels[managedLabel] == manager && rb.RoleRef == want.RoleRef &&
		len(rb.Subjects) == 1 && rb.Subjects[0] == want.Subjects[0]
}

// list 는 관리기가 만든 표시가 있는 RoleBinding 과 ClusterRoleBinding 이다. ClusterRoleBinding 은 네임스페이스가 빈 RoleBinding 으로 바꿔 담는다.
// ClusterRoleBinding 을 읽을 권한이 없으면(관리기의 권한 파일을 아직 적용하지 않았다) cluster 는 false 이고 RoleBinding 만 준다.
func (b *Binder) list(ctx context.Context) (out []rbacv1.RoleBinding, cluster bool, err error) {
	opts := metav1.ListOptions{LabelSelector: managedLabel + "=" + manager}
	list, err := b.kube.RbacV1().RoleBindings(metav1.NamespaceAll).List(ctx, opts)
	if err != nil {
		return nil, false, err
	}
	out = list.Items
	crbs, err := b.kube.RbacV1().ClusterRoleBindings().List(ctx, opts)
	if apierrors.IsForbidden(err) {
		return out, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	for _, c := range crbs.Items {
		out = append(out, rbacv1.RoleBinding{ObjectMeta: c.ObjectMeta, RoleRef: c.RoleRef, Subjects: c.Subjects})
	}
	return out, true, nil
}

func (b *Binder) remove(ctx context.Context, rb rbacv1.RoleBinding) error {
	opts := metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &rb.UID}}
	if rb.Namespace == "" {
		return b.kube.RbacV1().ClusterRoleBindings().Delete(ctx, rb.Name, opts)
	}
	return b.kube.RbacV1().RoleBindings(rb.Namespace).Delete(ctx, rb.Name, opts)
}

// Sync 는 한 번 맞춘다. 있어야 하는 것이나 실제로 있는 것을 읽지 못하면 아무것도 바꾸지 않는다.
// 하나가 실패해도 나머지는 계속한다. 오류가 있으면 다음 번에 다시 한다.
// 결과는 따로 남긴다. 남기지 못해도 맞추는 일은 이미 끝났고, 다음 번에도 그대로 한다.
func (b *Binder) Sync(ctx context.Context) error {
	problem, unrevoked, err := b.sync(ctx)
	if ctx.Err() != nil { // 끄는 중이다. 실패가 아니다
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, saveTimeout) // 맞추다가 시간을 다 썼어도 남긴다
	defer cancel()
	return errors.Join(err, b.store.SaveSync(ctx, problem, unrevoked))
}

func (b *Binder) sync(ctx context.Context) (problem string, unrevoked int, err error) {
	ctx, cancel := context.WithTimeout(ctx, syncTimeout)
	defer cancel()
	list, cluster, err := b.list(ctx)
	if err != nil {
		return store.SyncRead, 0, fmt.Errorf("바인딩 목록: %s", reason(err))
	}
	namespaces, err := b.kube.CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
	if err != nil {
		return store.SyncRead, 0, fmt.Errorf("네임스페이스 목록: %s", reason(err))
	}
	var active []string
	for _, ns := range namespaces.Items {
		if ns.DeletionTimestamp == nil { // 지우는 중이면 만들 수 없다
			active = append(active, ns.Name)
		}
	}
	// 목록보다 나중에 읽는다. 먼저 읽으면 그 사이에 거둔 권한을 다시 만들 수 있다.
	st, err := b.store.LoadAccess(ctx)
	if err != nil {
		return store.SyncDB, 0, err
	}
	states := map[access.Binding]string{}
	for _, v := range st.Bindings(active) {
		states[v] = ""
		// 클러스터 전체 바인딩을 다룰 권한이 없으면 노드 역할만 막혔다고 적고 나머지는 그대로 맞춘다.
		// 여기서 멈추면 새 버전이 준비되지 못해 배포가 멈추고, 네임스페이스의 권한도 맞추지 못한다.
		if !cluster && v.Namespace == "" {
			states[v] = store.BindingDenied
		}
	}
	if !cluster && !b.warnedCluster {
		b.warnedCluster = true
		b.log.Warn("ClusterRoleBinding 을 읽을 권한이 없어 노드 역할은 연결하지 않는다. deploy/kubescope-access/manager.yaml 과 policy.yaml 을 적용한다")
	}

	// 거두는 것을 먼저 한다.
	for _, rb := range list {
		v, ours := b.read(rb)
		if !ours {
			b.log.Warn("표시만 같은 바인딩은 건드리지 않는다", "namespace", rb.Namespace, "name", rb.Name)
			continue
		}
		if _, ok := states[v]; ok {
			states[v] = store.BindingApplied
			continue
		}
		// UID 를 정해서, 그 사이에 지우고 다시 만든 것은 지우지 않는다.
		err := b.remove(ctx, rb)
		if err != nil && !apierrors.IsNotFound(err) {
			unrevoked++
			b.log.Error("바인딩을 거두지 못했다", "namespace", rb.Namespace, "name", rb.Name, "reason", reason(err))
			continue
		}
		b.log.Info("바인딩을 거뒀다", "namespace", rb.Namespace, "name", rb.Name)
	}
	// 최고 관리자 표시를 먼저 만든다. 보호하는 네임스페이스의 다른 역할은 정책(policy.yaml)이 이 표시를 확인한다.
	// 표시가 권한 확인에 보이기 전에 다른 것을 만들다 거절되면 다음 맞추기에서 다시 만든다.
	for _, marker := range []bool{true, false} {
		for v, state := range states {
			if (v.Role == access.RoleRoot) != marker {
				continue
			}
			if state == "" {
				states[v] = b.create(ctx, v)
			}
			if states[v] != b.last[v] {
				b.log.Info("바인딩 상태", "user", v.User, "namespace", v.Namespace, "role", v.Role, "state", states[v])
			}
		}
	}
	b.last = states
	err = b.store.SaveBindings(ctx, states)
	if unrevoked > 0 { // 저장도 실패했으면 이것을 알린다. 거둔 권한이 남는 것이 더 큰 문제다
		return store.SyncRevoke, unrevoked, errors.Join(fmt.Errorf("거두지 못한 바인딩 %d개", unrevoked), err)
	}
	if err != nil {
		return store.SyncDB, 0, err
	}
	return "", 0, nil
}

func (b *Binder) create(ctx context.Context, v access.Binding) string {
	rb, err := b.want(v)
	if err != nil {
		return store.BindingError
	}
	if v.Namespace == "" {
		_, err = b.kube.RbacV1().ClusterRoleBindings().Create(ctx, &rbacv1.ClusterRoleBinding{ObjectMeta: rb.ObjectMeta, RoleRef: rb.RoleRef, Subjects: rb.Subjects}, metav1.CreateOptions{})
	} else {
		_, err = b.kube.RbacV1().RoleBindings(v.Namespace).Create(ctx, rb, metav1.CreateOptions{})
	}
	switch {
	case err == nil:
		return store.BindingApplied
	case apierrors.IsAlreadyExists(err): // 목록에 없었거나 내용이 다르다. 덮어쓰지 않는다
		return store.BindingConflict
	case apierrors.IsNotFound(err):
		return store.BindingMissing
	case apierrors.IsForbidden(err), apierrors.IsInvalid(err): // 정책은 Invalid 로 거부한다
		if key := v.Namespace + "/" + rb.Name; !b.warnedDenied[key] { // 다시 시도할 때마다 남기지 않는다
			if b.warnedDenied == nil {
				b.warnedDenied = map[string]bool{}
			}
			b.warnedDenied[key] = true
			b.log.Warn("바인딩이 거부됐다", "namespace", v.Namespace, "name", rb.Name, "message", err.Error())
		}
		return store.BindingDenied
	}
	b.log.Error("바인딩을 만들지 못했다", "namespace", v.Namespace, "name", rb.Name, "reason", reason(err))
	return store.BindingError
}

func reason(err error) string {
	if r := apierrors.ReasonForError(err); r != metav1.StatusReasonUnknown {
		return string(r)
	}
	return fmt.Sprintf("%T", err)
}
