package api

import (
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 자동 확장과 들어오는 경로(Gateway API, Ingress). 종류마다 구조가 달라 공용 detail 과 따로 읽는다:
// 같은 이름의 필드가 다른 모양이면 요약 전체를 읽지 못한다.

type hpaDetail struct {
	Spec struct {
		Min    *int64 `json:"minReplicas"`
		Max    *int64 `json:"maxReplicas"`
		Target struct {
			APIVersion string `json:"apiVersion"`
			Kind       string `json:"kind"`
			Name       string `json:"name"`
		} `json:"scaleTargetRef"`
		Metrics []hpaMetric `json:"metrics"`
	} `json:"spec"`
	Status struct {
		Current *int64 `json:"currentReplicas"`
		Desired *int64 `json:"desiredReplicas"`
	} `json:"status"`
}

type hpaMetric struct {
	Type   string `json:"type"`
	Name   string `json:"name"`
	Target struct {
		Utilization *int64 `json:"averageUtilization"`
		Average     string `json:"averageValue"`
		Value       string `json:"value"`
	} `json:"target"`
}

// text 는 목표 하나를 "cpu 80%", "queue 10" 처럼 쓴다.
func (m hpaMetric) text() string {
	name := m.Name
	if name == "" {
		name = m.Type
	}
	switch t := m.Target; {
	case t.Utilization != nil:
		return fmt.Sprintf("%s %d%%", name, *t.Utilization)
	case t.Average != "":
		return name + " " + t.Average
	case t.Value != "":
		return name + " " + t.Value
	}
	return name
}

type gatewayDetail struct {
	Spec struct {
		Class string `json:"gatewayClassName"`
	} `json:"spec"`
	Status struct {
		Addresses []struct {
			Value string `json:"value"`
		} `json:"addresses"`
		Listeners []struct {
			Routes int64 `json:"attachedRoutes"`
		} `json:"listeners"`
	} `json:"status"`
}

// routeRef 는 HTTPRoute 의 참조다. group 과 kind 는 생략할 수 있고 기본값은 자리마다 다르다.
type routeRef struct {
	Group     *string `json:"group"`
	Kind      string  `json:"kind"`
	Namespace string  `json:"namespace"`
	Name      string  `json:"name"`
	Port      *int64  `json:"port"`
	Weight    *int64  `json:"weight"`
}

// key 는 참조가 group/kind 인 리소스를 가리킬 때 그 (종류, 네임스페이스, 이름)이다.
func (r routeRef) key(group, kind, home string) ([3]string, bool) {
	if (r.Group != nil && *r.Group != group) || (r.Kind != "" && r.Kind != kind) || r.Name == "" {
		return [3]string{}, false
	}
	if r.Namespace != "" {
		home = r.Namespace
	}
	return [3]string{kind, home, r.Name}, true
}

type httpRouteDetail struct {
	Spec struct {
		Hosts   []string   `json:"hostnames"`
		Parents []routeRef `json:"parentRefs"`
		Rules   []struct {
			Backends []routeRef `json:"backendRefs"`
		} `json:"rules"`
	} `json:"spec"`
}

const gatewayGroup = "gateway.networking.k8s.io"

// link 는 uid 인 리소스와 이름으로 가리킨 대상의 관계다. incoming 이면 대상 → uid 방향이다.
type link struct {
	uid      string
	target   [3]string
	edge     string
	incoming bool
}

// platformLinks 는 설정에 적힌 관계를 모은다: HPA → 워크로드(scales), Gateway → HTTPRoute → Service 와
// Ingress → Service(routes). 실제로 연결됐는지(Accepted, ResolvedRefs)는 리소스의 상태가 말한다.
func platformLinks(rows []store.ResourceRow) []link {
	var out []link
	for _, r := range rows {
		switch r.Kind {
		case "HorizontalPodAutoscaler":
			var d hpaDetail
			if json.Unmarshal(r.StatusJSON, &d) == nil && strings.HasPrefix(d.Spec.Target.APIVersion, "apps/") {
				out = append(out, link{r.UID, [3]string{d.Spec.Target.Kind, r.Namespace, d.Spec.Target.Name}, "scales", false})
			}
		case "HTTPRoute", "GRPCRoute":
			var d httpRouteDetail
			if json.Unmarshal(r.StatusJSON, &d) != nil {
				continue
			}
			for _, p := range d.Spec.Parents {
				if k, ok := p.key(gatewayGroup, "Gateway", r.Namespace); ok {
					out = append(out, link{r.UID, k, "routes", true})
				}
			}
			for _, rule := range d.Spec.Rules {
				for _, b := range rule.Backends {
					if k, ok := b.key("", "Service", r.Namespace); ok {
						out = append(out, link{r.UID, k, "routes", false})
					}
				}
			}
		case "Ingress":
			var d struct {
				Spec struct {
					Default string `json:"defaultBackend"`
					Rules   []struct {
						HTTP struct {
							Paths []struct {
								Backend struct {
									Service struct {
										Name string `json:"name"`
									} `json:"service"`
								} `json:"backend"`
							} `json:"paths"`
						} `json:"http"`
					} `json:"rules"`
				} `json:"spec"`
			}
			if json.Unmarshal(r.StatusJSON, &d) != nil {
				continue
			}
			if d.Spec.Default != "" {
				out = append(out, link{r.UID, [3]string{"Service", r.Namespace, d.Spec.Default}, "routes", false})
			}
			for _, rule := range d.Spec.Rules {
				for _, p := range rule.HTTP.Paths {
					out = append(out, link{r.UID, [3]string{"Service", r.Namespace, p.Backend.Service.Name}, "routes", false})
				}
			}
		}
	}
	return out
}

func summarizePlatform(s *Summary, r store.ResourceRow) {
	switch r.Kind {
	case "HorizontalPodAutoscaler":
		var d hpaDetail
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			return
		}
		s.Min, s.Max, s.Ready, s.Desired = d.Spec.Min, d.Spec.Max, d.Status.Current, d.Status.Desired
		if len(d.Spec.Metrics) > 0 {
			s.Metric = d.Spec.Metrics[0].text()
		}
		if t := d.Spec.Target; t.Name != "" {
			s.Target = t.Kind + "/" + t.Name
		}
	case "Gateway":
		var d gatewayDetail
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			return
		}
		var n int64
		for _, l := range d.Status.Listeners {
			n += l.Routes
		}
		s.Type, s.Routes = d.Spec.Class, &n
		if len(d.Status.Addresses) > 0 {
			s.IP = d.Status.Addresses[0].Value
		}
	case "HTTPRoute", "GRPCRoute":
		var d httpRouteDetail
		if json.Unmarshal(r.StatusJSON, &d) != nil {
			return
		}
		s.Hosts = d.Spec.Hosts
		for _, p := range d.Spec.Parents {
			if k, ok := p.key(gatewayGroup, "Gateway", r.Namespace); ok {
				s.Gateways = append(s.Gateways, k[1]+"/"+k[2])
			}
		}
		s.Backends = routeBackends(d, r.Namespace)
	}
}

// routeBackends 는 경로가 보내는 Service 를 "이름:포트 비율%" 로 적는다. 다른 네임스페이스면 앞에 붙이고,
// 한 규칙에 백엔드가 여럿일 때만 weight 로 비율을 붙인다 (weight 를 안 적으면 1). 같은 글은 한 번만.
func routeBackends(d httpRouteDetail, home string) []string {
	var out []string
	for _, rule := range d.Spec.Rules {
		var total int64
		for _, b := range rule.Backends {
			total += b.weight()
		}
		for _, b := range rule.Backends {
			k, ok := b.key("", "Service", home)
			if !ok {
				continue
			}
			text := k[2]
			if k[1] != home {
				text = k[1] + "/" + text
			}
			if b.Port != nil {
				text += ":" + strconv.FormatInt(*b.Port, 10)
			}
			if len(rule.Backends) > 1 && total > 0 {
				text += " " + strconv.FormatInt((b.weight()*100+total/2)/total, 10) + "%"
			}
			if !slices.Contains(out, text) {
				out = append(out, text)
			}
		}
	}
	return out
}

func (r routeRef) weight() int64 {
	if r.Weight == nil {
		return 1
	}
	return *r.Weight
}
