package live

import (
	"context"
	"fmt"
	"slices"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// ListObjects 는 username 의 신원으로 네임스페이스의 객체를 읽는다. selector 가 있으면 라벨로 거른다.
type ListObjects func(ctx context.Context, username string, r schema.GroupVersionResource, namespace, selector string, limit int64) ([]unstructured.Unstructured, error)

// ImpersonateList 는 요청마다 그 사용자를 대신하는 ListObjects 를 만든다.
func ImpersonateList(base *rest.Config) ListObjects {
	return func(ctx context.Context, username string, r schema.GroupVersionResource, namespace, selector string, limit int64) ([]unstructured.Unstructured, error) {
		cfg, err := configFor(base, username)
		if err != nil {
			return nil, err
		}
		c, err := dynamic.NewForConfig(cfg)
		if err != nil {
			return nil, fmt.Errorf("API 서버 클라이언트: %w", err)
		}
		list, err := c.Resource(r).Namespace(namespace).List(ctx, metav1.ListOptions{LabelSelector: selector, Limit: limit})
		if err != nil {
			return nil, err
		}
		return list.Items, nil
	}
}

// WithLister 는 바꾸기 전에 영향을 계산할 때 쓸 목록 읽기를 단다. 없으면 영향은 계산하지 않는다.
func (s *Server) WithLister(list ListObjects) *Server {
	s.list = list
	return s
}

var (
	servicesGVR = schema.GroupVersionResource{Version: "v1", Resource: "services"}
	podsGVR     = schema.GroupVersionResource{Version: "v1", Resource: "pods"}
)

// 영향을 계산할 때 읽는 수. 네임스페이스가 크면 일부만 본다 (More 로 알린다).
const (
	impactServices = 500
	impactPods     = 200
	impactNames    = 10
)

// Impact 는 만들거나 고치면 어디에 어떤 영향이 가는지다. 미리보기에서만 계산하고, 사용자의 권한으로 읽는다.
// 읽을 권한이 없는 것은 Unknown 에 적는다: 없다고 단정하지 않는다.
type Impact struct {
	Pods     *int64   `json:"pods,omitempty"`     // 새로 만들거나 바꿀 Pod 수
	Strategy string   `json:"strategy,omitempty"` // RollingUpdate, Recreate, OnDelete
	Services []string `json:"services,omitempty"` // 이 Pod 들로 통신을 보낼 Service
	Lost     []string `json:"lost,omitempty"`     // 고치면 이 Pod 들로 더는 보내지 않는 Service
	Selected []string `json:"selected,omitempty"` // Service 가 고를 Pod
	More     int      `json:"more,omitempty"`     // Selected 에 다 싣지 못한 수
	NoPods   bool     `json:"noPods,omitempty"`   // Service 가 고르는 Pod 가 하나도 없다
	Hidden   int      `json:"hidden,omitempty"`   // KubeScope 에서 볼 권한이 없어 이름을 뺀 것의 수
	Unknown  []string `json:"unknown,omitempty"`  // 권한이 없어 확인하지 못한 것: services, pods
}

var podTemplates = map[string]bool{"Deployment": true, "StatefulSet": true, "DaemonSet": true, "ReplicaSet": true, "Job": true}

// impact 는 before(고치기 전, 만들 때는 nil)와 after 를 비교해 영향을 계산한다. 계산할 것이 없으면 nil.
// current 는 지금 객체 전체다 (상태의 Pod 수를 읽는다). 만들 때는 nil.
// see 는 그 이름을 KubeScope 에서 볼 수 있는지다: 쿠버네티스가 읽게 해 줘도 KubeScope 에서 못 보는 것은 이름을 빼고 센다.
func (s *Server) impact(ctx context.Context, username, kind, namespace string, before, after map[string]any, current map[string]any, rolls bool, see func(resource, name string) bool) *Impact {
	if s.list == nil || namespace == "" {
		return nil
	}
	out := &Impact{}
	switch {
	case podTemplates[kind] || kind == "Pod":
		labelsOf := func(o map[string]any) map[string]string {
			if o == nil {
				return nil
			}
			if kind == "Pod" {
				l, _, _ := unstructured.NestedStringMap(o, "metadata", "labels")
				return l
			}
			l, _, _ := unstructured.NestedStringMap(o, "spec", "template", "metadata", "labels")
			return l
		}
		if podTemplates[kind] && kind != "Job" {
			out.Strategy = strategyOf(kind, after)
		}
		switch {
		case before == nil && kind == "Pod":
			n := int64(1)
			out.Pods = &n
		case before == nil && kind != "DaemonSet":
			out.Pods = replicasOf(kind, after)
		case before != nil && rolls && kind != "Job" && kind != "ReplicaSet":
			// 지금 떠 있는 Pod 가 바뀐다. 상태가 없으면 spec 의 수로 본다.
			if n, found, _ := unstructured.NestedInt64(current, "status", "replicas"); found {
				out.Pods = &n
			} else if kind == "DaemonSet" {
				if n, found, _ := unstructured.NestedInt64(current, "status", "desiredNumberScheduled"); found {
					out.Pods = &n
				}
			} else {
				out.Pods = replicasOf(kind, before)
			}
		}
		newLabels, oldLabels := labelsOf(after), labelsOf(before)
		if before != nil && sameLabels(newLabels, oldLabels) && out.Pods == nil {
			return nil // Pod 에 닿는 것이 바뀌지 않는다
		}
		services, err := s.list(ctx, username, servicesGVR, namespace, "", impactServices)
		if err != nil {
			out.Unknown = append(out.Unknown, "services")
			return out
		}
		for _, svc := range services {
			sel, _, _ := unstructured.NestedStringMap(svc.Object, "spec", "selector")
			if len(sel) == 0 {
				continue
			}
			set := labels.SelectorFromSet(sel)
			now, was := len(newLabels) > 0 && set.Matches(labels.Set(newLabels)), len(oldLabels) > 0 && set.Matches(labels.Set(oldLabels))
			if (now || was) && !see("services", svc.GetName()) {
				out.Hidden++
				continue
			}
			if now {
				out.Services = append(out.Services, svc.GetName())
			} else if was {
				out.Lost = append(out.Lost, svc.GetName())
			}
		}
	case kind == "Service":
		sel, _, _ := unstructured.NestedStringMap(after, "spec", "selector")
		if len(sel) == 0 {
			return nil // 고르는 Pod 가 없다 (직접 정한 Endpoints 등)
		}
		if before != nil {
			old, _, _ := unstructured.NestedStringMap(before, "spec", "selector")
			if sameLabels(old, sel) {
				return nil
			}
		}
		pods, err := s.list(ctx, username, podsGVR, namespace, labels.SelectorFromSet(sel).String(), impactPods)
		if err != nil {
			out.Unknown = append(out.Unknown, "pods")
			return out
		}
		for _, p := range pods {
			if !see("pods", p.GetName()) {
				out.Hidden++
				continue
			}
			if len(out.Selected) == impactNames {
				out.More++
				continue
			}
			out.Selected = append(out.Selected, p.GetName())
		}
		out.NoPods = len(pods) == 0
	default:
		return nil
	}
	slices.Sort(out.Services)
	slices.Sort(out.Lost)
	return out
}

func replicasOf(kind string, o map[string]any) *int64 {
	if kind == "Job" {
		n, found, _ := unstructured.NestedInt64(o, "spec", "parallelism")
		if !found {
			n = 1
		}
		return &n
	}
	n, found, _ := unstructured.NestedInt64(o, "spec", "replicas")
	if !found {
		n = 1 // API 서버의 기본값
	}
	return &n
}

func strategyOf(kind string, o map[string]any) string {
	field := "updateStrategy"
	if kind == "Deployment" {
		field = "strategy"
	}
	if kind == "ReplicaSet" {
		return "" // ReplicaSet 은 템플릿이 바뀌어도 있는 Pod 를 바꾸지 않는다
	}
	t, _, _ := unstructured.NestedString(o, "spec", field, "type")
	if t == "" {
		t = "RollingUpdate"
	}
	return t
}

func sameLabels(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if w, ok := b[k]; !ok || w != v {
			return false
		}
	}
	return true
}

// seer 는 영향에 이름을 실어도 되는지 묻는 함수다. 이름으로 받은 보기 권한만 본다:
// 워크로드로만 받은 Pod 는 이름 대신 수로 센다 (조심하는 쪽으로 틀린다). 상태를 못 읽으면 아무 이름도 싣지 않는다.
func (s *Server) seer(ctx context.Context, user, namespace string) func(resource, name string) bool {
	st, err := s.store.LoadAccess(ctx)
	if err != nil {
		return func(string, string) bool { return false }
	}
	return func(resource, name string) bool {
		return st.Can(user, access.ResourceView, access.Scope{Namespace: namespace, Resource: resource, Name: name})
	}
}
