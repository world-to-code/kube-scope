package live

import (
	"context"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type fakeTerminalKube struct {
	mu      sync.Mutex
	pods    map[string]*corev1.Pod
	deleted []string
	runs    [][]string
}

func (k *fakeTerminalKube) Create(_ context.Context, p *corev1.Pod) (*corev1.Pod, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	c := p.DeepCopy()
	c.UID = types.UID("uid-" + p.Name)
	c.Status.Phase = corev1.PodRunning
	k.pods[p.Name] = c
	return c, nil
}
func (k *fakeTerminalKube) List(context.Context) ([]corev1.Pod, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	var out []corev1.Pod
	for _, p := range k.pods {
		out = append(out, *p)
	}
	return out, nil
}
func (k *fakeTerminalKube) Get(_ context.Context, name string) (*corev1.Pod, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if p, ok := k.pods[name]; ok {
		return p, nil
	}
	return nil, apierrors.NewNotFound(schema.GroupResource{Resource: "pods"}, name)
}
func (k *fakeTerminalKube) Delete(_ context.Context, name, _ string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	delete(k.pods, name)
	k.deleted = append(k.deleted, name)
	return nil
}
func (k *fakeTerminalKube) Run(_ context.Context, _ string, command []string, _ Terminal, _ bool) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.runs = append(k.runs, command)
	return nil
}

func terminalServer(t *testing.T, st *fakeStore) (*Server, *fakeTerminalKube) {
	t.Helper()
	kube := &fakeTerminalKube{pods: map[string]*corev1.Pod{}}
	s := New(st, nil, nil, nil, nil, nil, nil, "c1", "kubescope-users", slog.New(slog.NewTextHandler(io.Discard, nil)))
	cfg := TerminalConfig{Image: "alpine/k8s:1.35@sha256:" + strings.Repeat("a", 64), Namespace: "kubescope-terminal", ProxyURL: "https://live.kubescope.svc:8443"}
	s.WithTerminal(cfg, kube, &TerminalProxy{sessions: map[string]*termSession{}})
	if s.kubectl == nil {
		t.Fatal("켜지지 않았다")
	}
	return s, kube
}

func TestTerminalPodIsLockedDown(t *testing.T) {
	p := terminalPod(TerminalConfig{Image: "img@sha256:x", Namespace: "kubescope-terminal"}, user1, time.Now())
	c := p.Spec.Containers[0]
	switch {
	case p.Spec.AutomountServiceAccountToken == nil || *p.Spec.AutomountServiceAccountToken:
		t.Error("토큰을 넣으면 안 된다")
	case p.Spec.ActiveDeadlineSeconds == nil || *p.Spec.ActiveDeadlineSeconds > int64((8 * time.Hour).Seconds()):
		t.Error("수명 제한")
	case c.SecurityContext.ReadOnlyRootFilesystem == nil || !*c.SecurityContext.ReadOnlyRootFilesystem:
		t.Error("루트 파일시스템 읽기 전용")
	case c.SecurityContext.AllowPrivilegeEscalation == nil || *c.SecurityContext.AllowPrivilegeEscalation:
		t.Error("권한 상승")
	case p.Spec.HostNetwork || p.Spec.HostPID || p.Spec.NodeName != "":
		t.Error("노드에 닿으면 안 된다")
	case p.Annotations[terminalUserNote] != user1 || p.Labels[terminalUserLabel] != userHash(user1):
		t.Error("주인 표시")
	}
	for _, v := range p.Spec.Volumes {
		if v.EmptyDir == nil {
			t.Errorf("볼륨은 임시 디렉터리만: %s", v.Name)
		}
	}
}

func TestTerminalPodPerUser(t *testing.T) {
	st := &fakeStore{actor: store.Actor{ID: user1}}
	s, kube := terminalServer(t, st)
	ctx := context.Background()
	a, err := s.terminalPodFor(ctx, user1)
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.terminalPodFor(ctx, user1)
	if err != nil || b.Name != a.Name {
		t.Fatalf("다시 열면 같은 Pod: %v %s %s", err, a.Name, b.Name)
	}
	other, err := s.terminalPodFor(ctx, "22222222-2222-4222-8222-222222222222")
	if err != nil || other.Name == a.Name {
		t.Fatalf("다른 사람은 다른 Pod: %v", err)
	}
	// 수명이 얼마 남지 않은 Pod 는 지우고 새로 띄운다.
	kube.pods[a.Name].Annotations[nodeShellExpires] = time.Now().Add(10 * time.Minute).UTC().Format(time.RFC3339)
	c, err := s.terminalPodFor(ctx, user1)
	if err != nil || c.Name == a.Name {
		t.Fatalf("새 Pod: %v", err)
	}
	if len(kube.deleted) != 1 || kube.deleted[0] != a.Name {
		t.Errorf("지운 것 %v", kube.deleted)
	}
}

func TestTerminalTargetOnlyOwner(t *testing.T) {
	st := &fakeStore{actor: store.Actor{ID: user1}}
	s, _ := terminalServer(t, st)
	other := "22222222-2222-4222-8222-222222222222"
	pod, err := s.terminalPodFor(context.Background(), other)
	if err != nil {
		t.Fatal(err)
	}
	var ended string
	r := httptest.NewRequest("GET", "/", nil)
	_, ok := s.kubectlTarget(context.Background(), r, st.actor, execInput{Namespace: "kubescope-terminal", Name: pod.Name, UID: string(pod.UID), Container: terminalContainer}, "t1", func(v string) { ended = v })
	if ok || ended != "not_found" {
		t.Errorf("남의 작업 Pod 에 붙었다: %v %s", ok, ended)
	}
}

func TestCleanTerminals(t *testing.T) {
	st := &fakeStore{actor: store.Actor{ID: user1}}
	s, kube := terminalServer(t, st)
	now := time.Now()
	s.now = func() time.Time { return now }
	busy, _ := s.terminalPodFor(context.Background(), user1)
	idle, _ := s.terminalPodFor(context.Background(), "22222222-2222-4222-8222-222222222222")
	old := kube.pods[idle.Name]
	old.CreationTimestamp = metav1.NewTime(now.Add(-time.Hour))
	s.kubectl.begin(busy.Name)
	s.kubectl.mu.Lock()
	s.kubectl.used[idle.Name] = now.Add(-31 * time.Minute)
	s.kubectl.used[busy.Name] = now.Add(-2 * time.Hour)
	s.kubectl.mu.Unlock()
	s.cleanTerminals(context.Background())
	if _, ok := kube.pods[idle.Name]; ok {
		t.Error("세션 없이 30분 지난 Pod 가 남았다")
	}
	if _, ok := kube.pods[busy.Name]; !ok {
		t.Error("세션이 열린 Pod 를 지웠다")
	}
	// 처음 보는 Pod (live 가 다시 시작했다) 는 지금부터 센다.
	fresh, _ := kube.Create(context.Background(), terminalPod(s.kubectl.cfg, "33333333-3333-4333-8333-333333333333", now))
	s.cleanTerminals(context.Background())
	if _, ok := kube.pods[fresh.Name]; !ok {
		t.Error("처음 본 Pod 를 바로 지웠다")
	}
}

func TestTerminalCommandsAreFixed(t *testing.T) {
	for _, cmd := range [][]string{terminalShell("abc"), terminalWrite("abc"), terminalRemove("abc")} {
		if cmd[len(cmd)-1] != "abc" || cmd[0] != "sh" {
			t.Errorf("세션 ID 는 인자로만: %v", cmd)
		}
		if strings.Contains(cmd[2], "abc") {
			t.Errorf("스크립트에 값을 끼우지 않는다: %v", cmd)
		}
	}
}
