package informer

import (
	"context"
	"time"

	authv1 "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"
	authclient "k8s.io/client-go/kubernetes/typed/authorization/v1"
	"k8s.io/client-go/rest"
)

// UsableCheck 은 FactoryConfig.Usable 에 넣는 확인이다. 종류가 API 서버에 있고, 에이전트가 클러스터 전체를
// list·watch 할 수 있어야 본다. 확인 자체가 실패하면(API 서버 오류) 보는 쪽으로 둔다: 일시적인 오류로 종류를
// 영영 빼는 것보다, 준비가 늦어지는 편이 알아차리기 쉽다.
func UsableCheck(cfg *rest.Config) (func(schema.GroupVersionResource) (bool, string), error) {
	disc, err := discovery.NewDiscoveryClientForConfig(cfg)
	if err != nil {
		return nil, err
	}
	auth, err := authclient.NewForConfig(cfg)
	if err != nil {
		return nil, err
	}
	return usable(
		func(gv string) (*metav1.APIResourceList, error) { return disc.ServerResourcesForGroupVersion(gv) },
		func(ctx context.Context, gvr schema.GroupVersionResource, verb string) (bool, error) {
			r, err := auth.SelfSubjectAccessReviews().Create(ctx, &authv1.SelfSubjectAccessReview{Spec: authv1.SelfSubjectAccessReviewSpec{
				ResourceAttributes: &authv1.ResourceAttributes{Verb: verb, Group: gvr.Group, Version: gvr.Version, Resource: gvr.Resource},
			}}, metav1.CreateOptions{})
			if err != nil {
				return false, err
			}
			return r.Status.Allowed, nil
		},
	), nil
}

func usable(
	resources func(gv string) (*metav1.APIResourceList, error),
	allowed func(context.Context, schema.GroupVersionResource, string) (bool, error),
) func(schema.GroupVersionResource) (bool, string) {
	return func(gvr schema.GroupVersionResource) (bool, string) {
		list, err := resources(gvr.GroupVersion().String())
		if apierrors.IsNotFound(err) {
			return false, "API 서버에 없음"
		}
		if err == nil {
			found := false
			for _, r := range list.APIResources {
				if r.Name == gvr.Resource {
					found = true
					break
				}
			}
			if !found {
				return false, "API 서버에 없음"
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		for _, verb := range []string{"list", "watch"} {
			ok, err := allowed(ctx, gvr, verb)
			if err == nil && !ok {
				return false, "권한 없음 (" + verb + ")"
			}
		}
		return true, ""
	}
}
