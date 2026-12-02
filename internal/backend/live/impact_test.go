package live

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func svc(name string, sel map[string]any) unstructured.Unstructured {
	return unstructured.Unstructured{Object: map[string]any{"metadata": map[string]any{"name": name}, "spec": map[string]any{"selector": sel}}}
}

func deploy(labels map[string]any, replicas int64, strategy string) map[string]any {
	spec := map[string]any{"replicas": replicas, "template": map[string]any{"metadata": map[string]any{"labels": labels}}}
	if strategy != "" {
		spec["strategy"] = map[string]any{"type": strategy}
	}
	return map[string]any{"spec": spec}
}

func TestImpact(t *testing.T) {
	ctx := context.Background()
	services := []unstructured.Unstructured{svc("web", map[string]any{"app": "web"}), svc("canary", map[string]any{"app": "web", "track": "canary"}), svc("none", nil)}
	var asked []string
	s := &Server{list: func(_ context.Context, username string, r schema.GroupVersionResource, ns, selector string, _ int64) ([]unstructured.Unstructured, error) {
		asked = append(asked, username+" "+r.Resource+" "+ns+" "+selector)
		if r.Resource == "pods" {
			if selector == "app=gone" {
				return nil, nil
			}
			return []unstructured.Unstructured{{Object: map[string]any{"metadata": map[string]any{"name": "web-1"}}}}, nil
		}
		return services, nil
	}}
	n := func(v int64) *int64 { return &v }
	all := func(string, string) bool { return true }

	// 만들기: Pod 3개, 이 Pod 를 고르는 Service.
	got := s.impact(ctx, "u", "Deployment", "shop", nil, deploy(map[string]any{"app": "web"}, 3, ""), nil, false, all)
	if want := (&Impact{Pods: n(3), Strategy: "RollingUpdate", Services: []string{"web"}}); !reflect.DeepEqual(got, want) {
		t.Errorf("만들기: %+v", got)
	}
	// 라벨을 바꾸면 고르던 Service 를 잃는다. Recreate 는 멈춤이 있다.
	current := map[string]any{"status": map[string]any{"replicas": int64(4)}}
	got = s.impact(ctx, "u", "Deployment", "shop", deploy(map[string]any{"app": "web", "track": "canary"}, 4, "Recreate"), deploy(map[string]any{"app": "api"}, 4, "Recreate"), current, true, all)
	if want := (&Impact{Pods: n(4), Strategy: "Recreate", Lost: []string{"canary", "web"}}); !reflect.DeepEqual(got, want) {
		t.Errorf("라벨 바꾸기: %+v", got)
	}
	// Pod 에 닿지 않는 수정은 계산하지 않는다.
	if got := s.impact(ctx, "u", "Deployment", "shop", deploy(map[string]any{"app": "web"}, 2, ""), deploy(map[string]any{"app": "web"}, 2, ""), current, false, all); got != nil {
		t.Errorf("닿지 않는 수정: %+v", got)
	}
	// Service 는 고를 Pod 를 사용자의 권한으로 찾는다.
	asked = nil
	got = s.impact(ctx, "u", "Service", "shop", nil, map[string]any{"spec": map[string]any{"selector": map[string]any{"app": "web"}}}, nil, false, all)
	if want := (&Impact{Selected: []string{"web-1"}}); !reflect.DeepEqual(got, want) || !reflect.DeepEqual(asked, []string{"u pods shop app=web"}) {
		t.Errorf("Service: %+v %v", got, asked)
	}
	got = s.impact(ctx, "u", "Service", "shop", nil, map[string]any{"spec": map[string]any{"selector": map[string]any{"app": "gone"}}}, nil, false, all)
	if !got.NoPods {
		t.Errorf("고를 Pod 가 없다: %+v", got)
	}
	// KubeScope 에서 볼 수 없는 것은 이름을 빼고 센다.
	got = s.impact(ctx, "u", "Deployment", "shop", nil, deploy(map[string]any{"app": "web"}, 1, ""), nil, false, func(_, name string) bool { return name != "web" })
	if got.Hidden != 1 || len(got.Services) != 0 {
		t.Errorf("볼 수 없는 Service: %+v", got)
	}
	// 읽을 권한이 없으면 모른다고 한다.
	s.list = func(context.Context, string, schema.GroupVersionResource, string, string, int64) ([]unstructured.Unstructured, error) {
		return nil, errors.New("forbidden")
	}
	got = s.impact(ctx, "u", "Pod", "shop", nil, map[string]any{"metadata": map[string]any{"labels": map[string]any{"app": "web"}}}, nil, false, all)
	if want := (&Impact{Pods: n(1), Unknown: []string{"services"}}); !reflect.DeepEqual(got, want) {
		t.Errorf("권한 없음: %+v", got)
	}
	// 목록 읽기가 없으면 계산하지 않는다.
	if (&Server{}).impact(ctx, "u", "Pod", "shop", nil, map[string]any{}, nil, false, all) != nil {
		t.Error("목록 읽기가 없는데 계산했다")
	}
}
