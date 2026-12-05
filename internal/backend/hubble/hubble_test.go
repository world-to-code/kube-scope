package hubble

import (
	"context"
	"net"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/protobuf/encoding/protowire"
)

func varint(b []byte, num protowire.Number, v uint64) []byte {
	b = protowire.AppendTag(b, num, protowire.VarintType)
	return protowire.AppendVarint(b, v)
}

func str(b []byte, num protowire.Number, s string) []byte { return appendBytes(b, num, []byte(s)) }

func endpoint(ns, pod, workload string) []byte {
	b := str(nil, 3, ns)
	b = str(b, 5, pod)
	if workload != "" {
		b = appendBytes(b, 6, str(nil, 1, workload))
	}
	return b
}

type flowSpec struct {
	at               time.Time
	verdict          uint64
	src, dst         []byte
	srcIP, dstIP     string
	srcPort, dstPort uint64
	tcp              bool
	reply            bool
	drop             uint64
	deny             string
	l7               []byte
	dstNames         []string
}

func flowBytes(s flowSpec) []byte {
	b := appendBytes(nil, flowTime, timestamp(s.at))
	b = varint(b, flowVerdict, s.verdict)
	b = appendBytes(b, flowIP, str(str(nil, 1, s.srcIP), 2, s.dstIP))
	l4 := varint(varint(nil, 1, s.srcPort), 2, s.dstPort)
	if s.tcp {
		b = appendBytes(b, flowL4, appendBytes(nil, 1, l4))
	} else {
		b = appendBytes(b, flowL4, appendBytes(nil, 2, l4))
	}
	b = appendBytes(b, flowSource, s.src)
	b = appendBytes(b, flowDestination, s.dst)
	for _, n := range s.dstNames {
		b = str(b, flowDstNames, n)
	}
	if s.reply {
		b = appendBytes(b, flowIsReply, varint(nil, 1, 1))
	}
	if s.drop != 0 {
		b = varint(b, flowDropReason, s.drop)
	}
	if s.deny != "" {
		b = appendBytes(b, flowEgressDeny, str(str(nil, 1, s.deny), 2, "demo"))
	}
	if s.l7 != nil {
		b = appendBytes(b, flowL7, s.l7)
	}
	b = varint(b, flowDirection, 2)
	return appendBytes(nil, respFlow, b)
}

var t0 = time.Date(2026, 12, 5, 13, 0, 0, 0, time.UTC)

func sample() [][]byte {
	web, attacker, ext := endpoint("demo", "web-1", "web"), endpoint("demo", "attack-1", "attacker"), endpoint("", "", "")
	httpReq := appendBytes(varint(nil, 1, 1), 101, str(str(nil, 2, "POST"), 3, "http://web/upload.php?p=/tmp/x"))
	httpResp := appendBytes(varint(nil, 1, 2), 101, varint(str(str(nil, 2, "POST"), 3, "http://web/upload.php?p=/tmp/x"), 1, 200))
	return [][]byte{
		flowBytes(flowSpec{at: t0, verdict: 1, src: attacker, dst: web, srcIP: "10.0.1.5", dstIP: "10.0.2.9", srcPort: 40000, dstPort: 80, tcp: true, l7: httpReq}),
		flowBytes(flowSpec{at: t0.Add(time.Second), verdict: 1, src: web, dst: attacker, srcIP: "10.0.2.9", dstIP: "10.0.1.5", srcPort: 80, dstPort: 40000, tcp: true, reply: true, l7: httpResp}),
		flowBytes(flowSpec{at: t0.Add(2 * time.Second), verdict: 1, src: web, dst: attacker, srcIP: "10.0.2.9", dstIP: "10.0.1.5", srcPort: 80, dstPort: 40000, tcp: true, reply: true}),
		flowBytes(flowSpec{at: t0.Add(3 * time.Second), verdict: 2, src: web, dst: ext, srcIP: "10.0.2.9", dstIP: "203.0.113.7", srcPort: 51000, dstPort: 443, tcp: true, drop: 133, deny: "quarantine-deny", dstNames: []string{"evil.example"}}),
		flowBytes(flowSpec{at: t0.Add(4 * time.Second), verdict: 2, src: web, dst: ext, srcIP: "10.0.2.9", dstIP: "203.0.113.7", srcPort: 51001, dstPort: 443, tcp: true, drop: 133, deny: "quarantine-deny", dstNames: []string{"evil.example"}}),
		appendBytes(nil, 2, []byte{}), // 노드 상태: 흐름이 아니다
	}
}

func TestParseAndSummarize(t *testing.T) {
	var flows []Flow
	for _, b := range sample() {
		f, ok, err := parseResponse(b)
		if err != nil {
			t.Fatal(err)
		}
		if ok {
			flows = append(flows, f)
		}
	}
	if len(flows) != 5 {
		t.Fatalf("흐름 %d개", len(flows))
	}
	f := flows[0]
	if f.Verdict != "forwarded" || f.Protocol != "TCP" || f.Source.Pod != "attack-1" || f.Source.Workload != "attacker" || f.Destination.Port != 80 || f.HTTP == nil || f.HTTP.Method != "POST" || f.L7 != "REQUEST" || !f.At.Equal(t0) || f.Direction != "egress" {
		t.Fatalf("첫 흐름: %+v http=%+v", f, f.HTTP)
	}
	if d := flows[3]; d.Verdict != "dropped" || d.DropReason != "POLICY_DENIED" || len(d.DeniedBy) != 1 || d.DeniedBy[0] != "demo/quarantine-deny" || d.Destination.Names[0] != "evil.example" {
		t.Fatalf("막힌 흐름: %+v", d)
	}

	s := Summarize(flows, "demo", "web-1")
	if len(s) != 2 {
		t.Fatalf("묶음 %d개: %+v", len(s), s)
	}
	if s[0].Direction != "in" || s[0].Peer.Pod != "attack-1" || s[0].Port != 80 || s[0].HTTP == nil || s[0].HTTP.Code != 200 || s[0].Count != 2 {
		t.Fatalf("들어온 HTTP: %+v http=%+v", s[0], s[0].HTTP)
	}
	if s[1].Direction != "out" || s[1].Verdict != "dropped" || s[1].Count != 2 || s[1].Port != 443 || s[1].Peer.IP != "203.0.113.7" || !s[1].Last.Equal(t0.Add(4*time.Second)) {
		t.Fatalf("막힌 나감: %+v", s[1])
	}
}

func TestRequest(t *testing.T) {
	fs, err := fields(flowsRequest("demo/web-1", t0, t0.Add(time.Hour), 10))
	if err != nil {
		t.Fatal(err)
	}
	got := map[protowire.Number]int{}
	for _, f := range fs {
		got[f.num]++
		if f.num == reqWhitelist {
			inner, _ := fields(f.bytes)
			if len(inner) != 1 || string(inner[0].bytes) != "demo/web-1" || (inner[0].num != filterSourcePod && inner[0].num != filterDestinationPod) {
				t.Fatalf("거르개: %+v", inner)
			}
		}
	}
	if got[reqNumber] != 1 || got[reqWhitelist] != 2 || got[reqSince] != 1 || got[reqUntil] != 1 || got[reqFirst] != 1 {
		t.Fatalf("요청 필드: %v", got)
	}
}

// 실제 gRPC 로 Relay 흉내를 내어 스트림을 끝까지 읽는지 본다.
func TestFlowsOverGRPC(t *testing.T) {
	lis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var gotReq []byte
	srv := grpc.NewServer(grpc.ForceServerCodec(rawCodec{}), grpc.UnknownServiceHandler(func(_ any, stream grpc.ServerStream) error {
		if m, _ := grpc.MethodFromServerStream(stream); m != getFlows {
			t.Errorf("메서드 %s", m)
		}
		if err := stream.RecvMsg(&gotReq); err != nil {
			return err
		}
		for _, b := range sample() {
			b := b
			if err := stream.SendMsg(&b); err != nil {
				return err
			}
		}
		return nil
	}))
	go func() { _ = srv.Serve(lis) }()
	defer srv.Stop()

	c, err := New(lis.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	flows, truncated, err := c.Flows(context.Background(), "demo", "web-1", t0.Add(-time.Minute), t0.Add(time.Hour))
	if err != nil || truncated || len(flows) != 5 {
		t.Fatalf("flows=%d truncated=%v err=%v", len(flows), truncated, err)
	}
	if len(gotReq) == 0 {
		t.Fatal("요청이 안 왔다")
	}
	if _, _, err := c.Flows(context.Background(), "demo", "Bad_Name", t0, t0.Add(time.Hour)); err == nil {
		t.Fatal("이름 검사")
	}
	if _, _, err := c.Flows(context.Background(), "demo", "web-1", t0, t0.Add(7*time.Hour)); err == nil {
		t.Fatal("구간 검사")
	}
	if _, err := New("not a host"); err == nil {
		t.Fatal("주소 검사")
	}
}
