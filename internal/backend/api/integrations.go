package api

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/hubble"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 연동: KubeScope 는 쿠버네티스 API 만으로 돌고, 클러스터에 있는 보안·네트워크 도구는 설치할 때(Helm 값 integrations) 골라 켠다.
// 이 API 는 무엇이 켜졌는지, 클러스터에 설치돼 있지만 꺼진 것은 무엇인지, 켜면 무엇이 더 보이는지 알려 준다.
// 화면은 이 답으로 기능을 보이거나 숨기고, 꺼진 도구를 켜는 방법을 안내한다.

const (
	integrationOn       = "on"        // 설정했다
	integrationOff      = "off"       // 설정하지 않았고 설치도 안 보인다
	integrationDetected = "available" // 클러스터에 설치돼 있지만 KubeScope 에서 켜지 않았다
)

type integration struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	State string `json:"state"`
	// Detected 는 클러스터에서 그 도구의 흔적(CRD 등)을 봤는지다
	Detected bool `json:"detected"`
	// Adds 는 켜면 더 보이는 것
	Adds string `json:"adds"`
	// Setup 은 켜는 Helm 값 (이름만)
	Setup  string `json:"setup"`
	Detail string `json:"detail,omitempty"`
}

type integrationList struct {
	Items []integration `json:"items"`
	// Builtin 은 도구 없이 늘 되는 것
	Builtin []string `json:"builtin"`
}

// WithHubble 은 파드의 네트워크 흐름을 Hubble Relay 에서 읽게 한다.
func (s *Server) WithHubble(c *hubble.Client) *Server {
	s.hubble = c
	return s
}

// WithHubbleExport 는 지난 흐름을 Loki 에 모인 Hubble 흐름 내보내기(hubble.export)에서 읽게 한다. sel 은 그 스트림 (Loki 는 LOKI_URL).
func (s *Server) WithHubbleExport(sel string) *Server {
	s.hubbleLoki = sel
	return s
}

// WithIstio 는 웹 요청을 Istio 사이드카(istio-proxy)의 접근 로그에서도 찾게 한다.
func (s *Server) WithIstio(on bool) *Server {
	s.istio = on
	return s
}

// integrations 는 연동마다 켜졌는지, 설치가 보이는지를 준다. 다른 클러스터를 보고 있으면 이 backend 의 연동은 그 클러스터에 쓰지 않는다.
func (s *Server) integrations(r *http.Request) (any, error) {
	ctx := r.Context()
	groups := map[string]bool{}
	if kinds, err := s.store.CatalogKinds(ctx, s.cl(ctx)); err == nil {
		for _, k := range kinds {
			groups[k.Group+"/"+k.Resource] = true
			groups[k.Group] = true
		}
	} else {
		s.log.Warn("연동 감지: 종류 목록을 읽지 못했다", "err", err)
	}
	local := s.cl(ctx) == s.cluster
	state := func(on, detected bool) string {
		switch {
		case on && local:
			return integrationOn
		case detected:
			return integrationDetected
		}
		return integrationOff
	}
	tetragonOn := s.tetragon.Configured()
	judgeOn := s.tetragon.JudgeConfigured()
	cilium := groups["cilium.io/ciliumnetworkpolicies"]
	tetra := groups["cilium.io/tracingpolicies"]
	istio := groups["networking.istio.io"] || groups["security.istio.io"]
	out := integrationList{
		Builtin: []string{
			"파드 로그·이벤트·변경 이력",
			"KubeScope 터미널에서 친 명령과 터미널 이상 판단 (감사 기록). 격리 경과와 재연에도 들어갑니다",
			"웹 서버 접근 로그에서 찾은 웹 요청 (파드 로그, Linkerd 프록시 접근 로그 포함)",
		},
		Items: []integration{
			{ID: "tetragon", Name: "Tetragon", State: state(tetragonOn, tetra), Detected: tetra,
				Adds:  "터미널 밖(웹셸, 명령 주입, kubectl exec)의 실행과 정책이 막은 시도를 격리 경과·재연에 넣습니다",
				Setup: "integrations.tetragon.enabled (Loki 에 Tetragon 이벤트가 쌓여야 합니다: loki.url, integrations.tetragon.lokiSelector)"},
			{ID: "falco", Name: "Falco", State: state(s.tetragon.FalcoConfigured(), groups["falco.org"]), Detected: groups["falco.org"],
				Adds:  "Falco 규칙에 걸린 실행·파일 접근(경보)을 격리 경과·재연에 넣습니다. Tetragon 대신이나 함께 씁니다",
				Setup: "integrations.falco.enabled, integrations.falco.lokiSelector (json_output 으로 낸 Falco 경보가 Loki 에 쌓여야 합니다: loki.url)"},
			{ID: "audit", Name: "쿠버네티스 감사 로그", State: state(s.tetragon.AuditConfigured(), false),
				Adds:  "KubeScope 밖(kubectl exec, 다른 도구)에서 파드에 들어간 exec 를 누가·어디서·무슨 명령으로 했는지 격리 경과·재연에 넣습니다",
				Setup: "integrations.audit.enabled, integrations.audit.lokiSelector (API 서버 감사 정책이 pods/exec 를 Metadata 이상으로 남기고, 그 로그가 Loki 에 쌓여야 합니다: loki.url)"},
			{ID: "runtimeJudge", Name: "런타임 이상 판단기", State: state(judgeOn, false),
				Adds:  "파드 안 세션을 점수 매긴 판단(보안 › 런타임 판단)",
				Setup: "integrations.runtimeJudge.lokiSelector (판단기 로그 스트림, Tetragon 기록이 있어야 판단합니다)"},
			{ID: "hubble", Name: "Hubble (Cilium)", State: state(s.hubbleOn(), cilium), Detected: cilium,
				Adds:  "격리된 파드가 주고받은 연결, 막힌 연결과 막은 정책, (L7 가시성이 켜져 있으면) HTTP·DNS 요청. Relay 는 노드마다 최근 흐름만 메모리에 두므로 지난 사건은 흐름 내보내기를 Loki 로 모아야 보입니다",
				Setup: "integrations.hubble.enabled, integrations.hubble.relay (기본 hubble-relay.kube-system.svc:80), 지난 흐름은 integrations.hubble.lokiSelector", Detail: s.hubbleDetail()},
			{ID: "istio", Name: "Istio", State: state(s.istio, istio), Detected: istio,
				Adds:  "앱이 접근 로그를 남기지 않아도 사이드카(istio-proxy)의 접근 로그에서 웹 요청을 찾습니다",
				Setup: "integrations.istio.enabled (메시의 접근 로그가 켜져 있어야 합니다: meshConfig.accessLogFile=/dev/stdout)"},
			{ID: "prometheus", Name: "Prometheus", State: state(s.prom != nil, groups["monitoring.coreos.com"]), Detected: groups["monitoring.coreos.com"],
				Adds:  "48시간보다 앞의 사용량과 노드 추이",
				Setup: "prometheus.url"},
		},
	}
	return out, nil
}

// 네트워크 흐름 ------------------------------------------------------------

func (s *Server) hubbleExport() bool { return s.hubbleLoki != "" && s.tetragon != nil }

func (s *Server) hubbleOn() bool { return s.hubble.Configured() || s.hubbleExport() }

func (s *Server) hubbleDetail() string {
	var parts []string
	if s.hubble.Configured() {
		parts = append(parts, "Relay "+s.hubble.Addr())
	}
	if s.hubbleExport() {
		parts = append(parts, "내보내기 "+s.hubbleLoki)
	}
	return strings.Join(parts, " · ")
}

const (
	flowsWindow = time.Hour
	flowsMax    = 6 * time.Hour
	flowsItems  = 300
)

type flowList struct {
	// ok | not_configured | forbidden | unavailable
	State     string           `json:"state"`
	From      time.Time        `json:"from"`
	To        time.Time        `json:"to"`
	Items     []hubble.Summary `json:"items"`
	Truncated bool             `json:"truncated"`
	// 읽은 곳: export(Loki 에 모인 흐름 내보내기, 지난 사건) | relay(Relay 의 메모리, 최근 것만)
	Source string `json:"source,omitempty"`
}

// networkFlows 는 ?namespace&pod&from&to(기본 지난 1시간, 최대 6시간)에 그 파드가 주고받은 흐름을 묶어 준다.
// URL·DNS 이름이 들어 있어 로그와 같이 다룬다: 그 파드의 로그 보기 권한이 있어야 한다.
func (s *Server) networkFlows(r *http.Request) (any, error) {
	q := r.URL.Query()
	ns, pod := q.Get("namespace"), q.Get("pod")
	if ns == "" || pod == "" || strings.ContainsAny(ns+pod, "/ ") {
		return nil, badRequest("namespace 와 pod 가 필요하다")
	}
	now := s.now().UTC()
	from, err := parseTime(r, "from")
	if err != nil {
		return nil, err
	}
	to, err := parseTime(r, "to")
	if err != nil {
		return nil, err
	}
	if to.IsZero() || to.After(now) {
		to = now
	}
	if from.IsZero() {
		from = to.Add(-flowsWindow)
	}
	if !from.Before(to) || to.Sub(from) > flowsMax {
		return nil, badRequest("범위는 6시간까지다")
	}
	out := flowList{State: securityOK, From: from, To: to, Items: []hubble.Summary{}}
	ctx := r.Context()
	if !s.hubbleOn() || s.cl(ctx) != s.cluster {
		out.State = securityNotConfigured
		return out, nil
	}
	if !store.ScopeFrom(ctx).Sees(store.Logs, "Pod", ns, pod) {
		out.State = securityForbidden
		return out, nil
	}
	var flows []hubble.Flow
	var truncated bool
	if s.hubbleExport() {
		// 지난 흐름: 내보낸 줄 가운데 이 파드 이름이 든 것만 읽고, 출발·도착 파드로 다시 거른다
		lines, more, err := s.tetragon.Lines(ctx, s.hubbleLoki, []string{`"` + ns + `"`, `"` + pod + `"`}, from, to)
		if err != nil {
			s.log.Warn("Loki 에서 Hubble 흐름을 읽지 못했다", "err", err)
			out.State = securityUnavailable
			return out, nil
		}
		flows, truncated, out.Source = hubble.ParseExported(lines), more, "export"
	} else {
		var err error
		flows, truncated, err = s.hubble.Flows(ctx, ns, pod, from, to)
		if err != nil {
			if !errors.Is(err, hubble.ErrUnavailable) {
				return nil, badRequest("%v", err)
			}
			s.log.Warn("Hubble Relay 를 읽지 못했다", "err", err)
			out.State = securityUnavailable
			return out, nil
		}
		out.Source = "relay"
	}
	items := hubble.Summarize(flows, ns, pod)
	if len(items) > flowsItems {
		items, truncated = items[:flowsItems], true
	}
	out.Items, out.Truncated = items, truncated
	return out, nil
}
