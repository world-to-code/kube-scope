package informer

import (
	"context"
	"errors"
	"github.com/world-to-code/kube-scope/internal/lens"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic/fake"
)

func TestUsable(t *testing.T) {
	apps := schema.GroupVersionResource{Group: "argoproj.io", Version: "v1alpha1", Resource: "applications"}
	cases := []struct {
		name    string
		list    *metav1.APIResourceList
		listErr error
		allow   map[string]bool
		authErr error
		want    bool
		why     string
	}{
		{"있고 권한도 있다", &metav1.APIResourceList{APIResources: []metav1.APIResource{{Name: "applications"}}}, nil, map[string]bool{"list": true, "watch": true}, nil, true, ""},
		{"그룹이 없다", nil, apierrors.NewNotFound(schema.GroupResource{}, ""), nil, nil, false, "API 서버에 없음"},
		{"그룹은 있고 종류가 없다", &metav1.APIResourceList{APIResources: []metav1.APIResource{{Name: "appprojects"}}}, nil, nil, nil, false, "API 서버에 없음"},
		{"watch 권한이 없다", &metav1.APIResourceList{APIResources: []metav1.APIResource{{Name: "applications"}}}, nil, map[string]bool{"list": true}, nil, false, "권한 없음 (watch)"},
		{"확인이 실패하면 본다", nil, errors.New("timeout"), nil, errors.New("timeout"), true, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			check := usable(
				func(string) (*metav1.APIResourceList, error) { return c.list, c.listErr },
				func(_ context.Context, _ schema.GroupVersionResource, verb string) (bool, error) {
					return c.allow[verb], c.authErr
				},
			)
			ok, why := check(apps)
			if ok != c.want || why != c.why {
				t.Errorf("got %v %q, want %v %q", ok, why, c.want, c.why)
			}
		})
	}
}

func TestFactorySkipsUnusable(t *testing.T) {
	f := NewFactory(fake.NewSimpleDynamicClient(runtime.NewScheme()), FactoryConfig{
		ExtraResources: []string{"applications.argoproj.io", "horizontalpodautoscalers.autoscaling"},
		Usable: func(gvr schema.GroupVersionResource) (bool, string) {
			return gvr.Group != "argoproj.io", "API 서버에 없음"
		},
	})
	if err := f.RegisterHandlers(&noopHandler{}); err != nil {
		t.Fatal(err)
	}
	if got := f.Skipped(); len(got) != 1 || got["applications.argoproj.io"] != "API 서버에 없음" {
		t.Errorf("건너뛴 것 %v", got)
	}
	for _, gvr := range f.RegisteredGVRs() {
		if gvr.Group == "argoproj.io" {
			t.Error("건너뛴 종류의 informer 를 만들었다")
		}
	}
}

func TestExpandExtras(t *testing.T) {
	got := expandExtras([]string{"namespaces", "all"})
	if len(got) != len(OptionalGVRs)+len(lens.All()) || got[0] != "namespaces" {
		t.Errorf("all: %d개, 처음 %q", len(got), got[0])
	}
}

// 렌즈는 서버가 주는 첫 판을 보고, 어느 판도 없으면 건너뛴다.
func TestFactoryLensVersion(t *testing.T) {
	f := NewFactory(fake.NewSimpleDynamicClient(runtime.NewScheme()), FactoryConfig{
		ExtraResources: []string{"virtualservices.networking.istio.io", "scaledobjects.keda.sh"},
		Usable: func(gvr schema.GroupVersionResource) (bool, string) {
			return gvr.Group == "networking.istio.io" && gvr.Version == "v1beta1", "API 서버에 없음"
		},
	})
	if err := f.RegisterHandlers(&noopHandler{}); err != nil {
		t.Fatal(err)
	}
	if got := f.Skipped(); len(got) != 1 || got["scaledobjects.keda.sh"] != "API 서버에 없음" {
		t.Errorf("건너뛴 것 %v", got)
	}
	found := false
	for _, gvr := range f.RegisteredGVRs() {
		if gvr.Resource == "virtualservices" {
			found = gvr.Version == "v1beta1"
		}
	}
	if !found {
		t.Error("v1 이 없으면 v1beta1 을 본다")
	}
}
