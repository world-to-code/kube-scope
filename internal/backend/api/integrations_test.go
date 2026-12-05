package api

import (
	"net"
	"testing"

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
