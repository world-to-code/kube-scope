package api

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"google.golang.org/grpc"

	"github.com/world-to-code/kube-scope/internal/backend/hubble"
	"github.com/world-to-code/kube-scope/internal/backend/store"
	"github.com/world-to-code/kube-scope/internal/backend/tetragon"
)

type rawBytes struct{}

func (rawBytes) Marshal(v any) ([]byte, error) { return *(v.(*[]byte)), nil }
func (rawBytes) Unmarshal(d []byte, v any) error {
	*(v.(*[]byte)) = append([]byte(nil), d...)
	return nil
}
func (rawBytes) Name() string { return "proto" }

func TestIntegrations(t *testing.T) {
	f := &fakeReader{kinds: []store.CatalogKind{
		{Group: "cilium.io", Resource: "ciliumnetworkpolicies"}, {Group: "cilium.io", Resource: "tracingpolicies"}, {Group: "networking.istio.io", Resource: "virtualservices"},
	}}
	s, h := newTestServer(f)
	var got integrationList
	state := func() map[string]string {
		got = integrationList{}
		if code := get(t, h, "/api/v1/integrations", &got); code != 200 {
			t.Fatalf("code %d", code)
		}
		m := map[string]string{}
		for _, i := range got.Items {
			m[i.ID] = i.State
		}
		return m
	}
	// 아무것도 켜지 않음: 설치가 보이는 것은 available, 나머지는 off
	if m := state(); m["tetragon"] != "available" || m["hubble"] != "available" || m["istio"] != "available" || m["prometheus"] != "off" || m["runtimeJudge"] != "off" || len(got.Builtin) == 0 {
		t.Fatalf("꺼짐: %v", m)
	}
	c, err := tetragon.New("http://loki:3100", `{job="tetragon"}`)
	if err != nil {
		t.Fatal(err)
	}
	s.WithTetragon(c).WithIstio(true)
	hc, err := hubble.New("127.0.0.1:1")
	if err != nil {
		t.Fatal(err)
	}
	defer hc.Close()
	s.WithHubble(hc)
	if m := state(); m["tetragon"] != "on" || m["hubble"] != "on" || m["istio"] != "on" || m["runtimeJudge"] != "off" {
		t.Fatalf("켜짐: %v", m)
	}
}

func TestNetworkFlows(t *testing.T) {
	f := &fakeReader{}
	s, h := newTestServer(f)
	var got flowList
	if code := get(t, h, "/api/v1/network/flows?namespace=demo&pod=web-1", &got); code != 200 || got.State != "not_configured" {
		t.Fatalf("Hubble 없음: %d %+v", code, got)
	}
	if code := get(t, h, "/api/v1/network/flows?namespace=demo", nil); code != 400 {
		t.Fatalf("pod 없음: %d", code)
	}

	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := grpc.NewServer(grpc.ForceServerCodec(rawBytes{}), grpc.UnknownServiceHandler(func(_ any, stream grpc.ServerStream) error {
		var req []byte
		return stream.RecvMsg(&req) // 흐름 없이 끝낸다
	}))
	go func() { _ = srv.Serve(lis) }()
	defer srv.Stop()
	hc, err := hubble.New(lis.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer hc.Close()
	s.WithHubble(hc)
	got = flowList{}
	if code := get(t, h, "/api/v1/network/flows?namespace=demo&pod=web-1", &got); code != 200 || got.State != "ok" || got.Items == nil || !got.To.Equal(t0) || !got.From.Equal(t0.Add(-flowsWindow)) {
		t.Fatalf("Relay: %d %+v", code, got)
	}
	if code := get(t, h, "/api/v1/network/flows?namespace=demo&pod=web-1&from=2026-01-01T00:00:00Z", nil); code != 400 {
		t.Fatalf("범위: %d", code)
	}
	srv.Stop()
	got = flowList{}
	if code := get(t, h, "/api/v1/network/flows?namespace=demo&pod=web-1", &got); code != 200 || got.State != "unavailable" {
		t.Fatalf("Relay 꺼짐: %d %+v", code, got)
	}
}

// 지난 흐름은 Loki 에 모인 Hubble 흐름 내보내기에서 읽는다 (Relay 는 최근 것만).
func TestNetworkFlowsFromExport(t *testing.T) {
	var query string
	loki := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query = r.URL.Query().Get("query")
		line := `{"flow":{"time":"2025-12-31T23:30:00Z","verdict":"DROPPED","IP":{"source":"10.0.2.9","destination":"203.0.113.7"},"l4":{"TCP":{"source_port":5,"destination_port":443}},"source":{"namespace":"demo","pod_name":"web-1"},"destination":{},"drop_reason_desc":"POLICY_DENIED"}}`
		other := `{"flow":{"time":"2025-12-31T23:31:00Z","verdict":"FORWARDED","source":{"namespace":"demo","pod_name":"web-10"},"destination":{"namespace":"demo","pod_name":"db"}}}`
		b, _ := json.Marshal(map[string]any{"data": map[string]any{"result": []any{map[string]any{"values": [][2]string{{"1", line}, {"2", other}}}}}})
		_, _ = w.Write(b)
	}))
	defer loki.Close()
	s, h := newTestServer(&fakeReader{})
	c, err := tetragon.New(loki.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	s.WithTetragon(c).WithHubbleExport(`{app="hubble-export"}`)
	var got flowList
	if code := get(t, h, "/api/v1/network/flows?namespace=demo&pod=web-1", &got); code != 200 || got.State != "ok" || got.Source != "export" || len(got.Items) != 1 ||
		got.Items[0].Verdict != "dropped" || got.Items[0].Peer.IP != "203.0.113.7" {
		t.Fatalf("%d %+v", code, got)
	}
	if !strings.HasPrefix(query, `{app="hubble-export"} |= "\"demo\"" |= "\"web-1\""`) {
		t.Fatalf("질의: %s", query)
	}
	var integ integrationList
	get(t, h, "/api/v1/integrations", &integ)
	for _, i := range integ.Items {
		if i.ID == "hubble" && (i.State != "on" || !strings.Contains(i.Detail, "내보내기")) {
			t.Fatalf("연동: %+v", i)
		}
		if i.ID == "tetragon" && i.State != "off" {
			t.Fatalf("Tetragon 선택자 없음: %+v", i)
		}
	}
}

// Tetragon 없이 Falco 만 켠 클러스터: 터미널 명령과 Falco 경보가 한 줄로 이어진다.
func TestRuntimeEventsFalco(t *testing.T) {
	loki := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Query().Get("query"), `{app="falco"}`) {
			t.Errorf("질의: %s", r.URL.Query().Get("query"))
		}
		line := `{"priority":"Warning","rule":"Read sensitive file untrusted","time":"` + t0.Add(2*time.Second).Format(time.RFC3339) + `","output_fields":{"k8s.ns.name":"demo","k8s.pod.name":"web-1","proc.cmdline":"cat /etc/shadow","fd.name":"/etc/shadow"}}`
		b, _ := json.Marshal(map[string]any{"data": map[string]any{"result": []any{map[string]any{"values": [][2]string{{"1", line}}}}}})
		_, _ = w.Write(b)
	}))
	defer loki.Close()
	f := &fakeReader{commands: []store.TerminalCommand{{At: t0.Add(time.Second), User: "kim", Command: "id"}}}
	s, _ := newTestServer(f)
	c, err := tetragon.New(loki.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.WithFalco(`{app="falco"}`); err != nil {
		t.Fatal(err)
	}
	s.WithTetragon(c)
	rt := s.runtimeEvents(context.Background(), "u1", "demo", "web-1", t0.Add(-time.Hour), t0.Add(time.Hour))
	if rt.state != "ok" || !slices.Equal(rt.sources, []string{"kubescope", "falco"}) || len(rt.events) != 2 || rt.events[0].Process != "id" || rt.events[1].Source != "falco" {
		t.Fatalf("%+v", rt)
	}
}

// 감사 로그만 켠 클러스터: 터미널 명령과 kubectl exec 가 한 줄로 이어진다.
func TestRuntimeEventsAudit(t *testing.T) {
	loki := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		line := `{"kind":"Event","auditID":"a1","requestURI":"/api/v1/namespaces/demo/pods/web-1/exec?command=bash","user":{"username":"lee"},"userAgent":"kubectl/v1.33.0","objectRef":{"resource":"pods","namespace":"demo","name":"web-1","subresource":"exec"},"requestReceivedTimestamp":"` + t0.Add(2*time.Second).Format(time.RFC3339) + `"}`
		b, _ := json.Marshal(map[string]any{"data": map[string]any{"result": []any{map[string]any{"values": [][2]string{{"1", line}}}}}})
		_, _ = w.Write(b)
	}))
	defer loki.Close()
	s, h := newTestServer(&fakeReader{commands: []store.TerminalCommand{{At: t0.Add(time.Second), User: "kim", Command: "id"}}})
	c, err := tetragon.New(loki.URL, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.WithAudit(`{job="audit"}`); err != nil {
		t.Fatal(err)
	}
	s.WithTetragon(c)
	rt := s.runtimeEvents(context.Background(), "u1", "demo", "web-1", t0.Add(-time.Hour), t0.Add(time.Hour))
	if rt.state != "ok" || !slices.Equal(rt.sources, []string{"kubescope", "audit"}) || len(rt.events) != 2 || rt.events[1].User != "lee" || rt.events[1].Process != "bash" {
		t.Fatalf("%+v", rt)
	}
	var integ integrationList
	get(t, h, "/api/v1/integrations", &integ)
	if !slices.ContainsFunc(integ.Items, func(i integration) bool { return i.ID == "audit" && i.State == "on" }) {
		t.Fatalf("%+v", integ.Items)
	}
}
