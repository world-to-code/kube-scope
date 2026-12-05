// Package hubble 은 Cilium 의 Hubble Relay(gRPC observer.Observer/GetFlows)에서 파드 하나의 네트워크 흐름을 읽는다.
// Hubble 은 선택 연동이다: HUBBLE_RELAY_ADDR 를 주면 쓰고, 없으면 KubeScope 는 이 기능 없이 돈다.
// 생성 코드와 cilium 모듈에 기대지 않으려고 필요한 필드만 protowire 로 직접 쓰고 읽는다 (필드 번호는 cilium api/v1 의 flow.proto·observer.proto).
package hubble

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/encoding"
)

const (
	getFlows  = "/observer.Observer/GetFlows"
	maxFlows  = 5000
	maxRange  = 6 * time.Hour
	callLimit = 20 * time.Second
	maxText   = 300
)

// ErrUnavailable 은 Relay 에 닿지 못했거나 응답이 이상할 때다.
var ErrUnavailable = errors.New("hubble relay unavailable")

var (
	dnsName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$`)
	hostRe  = regexp.MustCompile(`^[A-Za-z0-9.-]+(:\d+)?$`)
)

// Client 는 Relay 하나에 붙는다. 연결은 처음 부를 때 만든다.
type Client struct {
	addr string
	conn *grpc.ClientConn
}

// New 는 Relay 주소(호스트:포트, 예: hubble-relay.kube-system.svc:80)를 받는다. Relay 의 서버 TLS 는 꺼져 있어야 한다 (Cilium 기본값).
func New(addr string) (*Client, error) {
	if !hostRe.MatchString(addr) {
		return nil, fmt.Errorf("HUBBLE_RELAY_ADDR 는 호스트:포트 꼴이어야 한다: %q", addr)
	}
	if _, _, err := net.SplitHostPort(addr); err != nil {
		addr = net.JoinHostPort(addr, "80")
	}
	conn, err := grpc.NewClient(addr, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		return nil, fmt.Errorf("hubble relay 연결 준비: %w", err)
	}
	return &Client{addr: addr, conn: conn}, nil
}

// Configured 는 Relay 를 쓰도록 설정됐는지 알려 준다.
func (c *Client) Configured() bool { return c != nil && c.conn != nil }

// Addr 은 붙는 Relay 주소다.
func (c *Client) Addr() string {
	if c == nil {
		return ""
	}
	return c.addr
}

// Close 는 연결을 닫는다.
func (c *Client) Close() error {
	if c == nil || c.conn == nil {
		return nil
	}
	return c.conn.Close()
}

// Peer 는 흐름의 한쪽 끝이다.
type Peer struct {
	Namespace string   `json:"namespace,omitempty"`
	Pod       string   `json:"pod,omitempty"`
	Workload  string   `json:"workload,omitempty"`
	IP        string   `json:"ip,omitempty"`
	Port      uint32   `json:"port,omitempty"`
	Names     []string `json:"names,omitempty"` // DNS 로 안 이름 (바깥 주소일 때)
	Identity  uint32   `json:"identity,omitempty"`
}

// HTTP 는 L7 가시성이 켜진 흐름의 HTTP 요청·응답이다.
type HTTP struct {
	Method   string `json:"method,omitempty"`
	URL      string `json:"url,omitempty"`
	Code     uint32 `json:"code,omitempty"`
	Protocol string `json:"protocol,omitempty"`
}

// DNS 는 DNS 질의·응답이다.
type DNS struct {
	Query string   `json:"query"`
	IPs   []string `json:"ips,omitempty"`
	RCode uint32   `json:"rcode"`
}

// Flow 는 Hubble 흐름 하나다.
type Flow struct {
	At          time.Time `json:"at"`
	Verdict     string    `json:"verdict"`              // forwarded | dropped | error | audit | redirected | traced | translated
	DropReason  string    `json:"dropReason,omitempty"` // 예: POLICY_DENIED
	Direction   string    `json:"direction,omitempty"`  // ingress | egress
	Protocol    string    `json:"protocol,omitempty"`   // TCP | UDP | ICMP | SCTP
	Source      Peer      `json:"source"`
	Destination Peer      `json:"destination"`
	Reply       bool      `json:"reply,omitempty"`
	L7          string    `json:"l7,omitempty"` // REQUEST | RESPONSE | SAMPLE
	HTTP        *HTTP     `json:"http,omitempty"`
	DNS         *DNS      `json:"dns,omitempty"`
	DeniedBy    []string  `json:"deniedBy,omitempty"` // 막은 정책 (ns/이름)
	Node        string    `json:"node,omitempty"`
	// Count 는 이 줄이 대표하는 흐름 수다. 내보내기의 집계(aggregate)면 그 개수, 아니면 1 (0 도 1 로 센다)
	Count int `json:"count,omitempty"`
}

// Flows 는 [from, to] 에 namespace/pod 를 오가는 흐름을 오래된 것부터 돌려준다. 두 번째 값이 참이면 상한에 걸려 뒤가 빠졌다.
func (c *Client) Flows(ctx context.Context, namespace, pod string, from, to time.Time) ([]Flow, bool, error) {
	if !c.Configured() {
		return nil, false, nil
	}
	if !dnsName.MatchString(namespace) || !dnsName.MatchString(pod) {
		return nil, false, fmt.Errorf("이름이 올바르지 않다: %q/%q", namespace, pod)
	}
	if !from.Before(to) || to.Sub(from) > maxRange {
		return nil, false, fmt.Errorf("구간이 올바르지 않다: %s ~ %s", from, to)
	}
	ctx, cancel := context.WithTimeout(ctx, callLimit)
	defer cancel()
	stream, err := c.conn.NewStream(ctx, &grpc.StreamDesc{ServerStreams: true}, getFlows, grpc.ForceCodec(rawCodec{}))
	if err != nil {
		return nil, false, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	req := flowsRequest(namespace+"/"+pod, from, to, maxFlows+1)
	if err := stream.SendMsg(&req); err != nil {
		return nil, false, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	if err := stream.CloseSend(); err != nil {
		return nil, false, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	out := []Flow{}
	for {
		var msg []byte
		err := stream.RecvMsg(&msg)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, false, fmt.Errorf("%w: %v", ErrUnavailable, err)
		}
		f, ok, err := parseResponse(msg)
		if err != nil {
			return nil, false, fmt.Errorf("%w: %v", ErrUnavailable, err)
		}
		if ok {
			out = append(out, f)
		}
		if len(out) > maxFlows {
			break
		}
	}
	truncated := len(out) > maxFlows
	if truncated {
		out = out[:maxFlows]
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out, truncated, nil
}

// rawCodec 은 이미 직렬화한 바이트를 그대로 보내고 받는다 (gRPC 의 내용 형식 이름은 proto).
type rawCodec struct{}

func (rawCodec) Marshal(v any) ([]byte, error) {
	b, ok := v.(*[]byte)
	if !ok {
		return nil, fmt.Errorf("rawCodec: %T", v)
	}
	return *b, nil
}

func (rawCodec) Unmarshal(data []byte, v any) error {
	b, ok := v.(*[]byte)
	if !ok {
		return fmt.Errorf("rawCodec: %T", v)
	}
	*b = append((*b)[:0], data...)
	return nil
}

func (rawCodec) Name() string { return "proto" }

var _ encoding.Codec = rawCodec{}

func clip(s string) string {
	if len(s) > maxText {
		return s[:maxText] + "…"
	}
	return s
}

var verdicts = map[uint64]string{1: "forwarded", 2: "dropped", 3: "error", 4: "audit", 5: "redirected", 6: "traced", 7: "translated"}

var dropReasons = map[uint64]string{
	130: "INVALID_SOURCE_MAC", 131: "INVALID_DESTINATION_MAC", 132: "INVALID_SOURCE_IP", 133: "POLICY_DENIED",
	134: "INVALID_PACKET_DROPPED", 141: "UNSUPPORTED_L3_PROTOCOL", 142: "UNKNOWN_L4_PROTOCOL", 150: "UNKNOWN_L3_TARGET_ADDRESS",
	151: "STALE_OR_UNROUTABLE_IP", 153: "SERVICE_BACKEND_NOT_FOUND", 160: "NO_TUNNEL_OR_ENCAPSULATION_ENDPOINT",
	181: "DENIED_BY_LB_SRC_RANGE_CHECK", 189: "AUTH_REQUIRED", 190: "CT_NO_MAP_FOUND", 191: "SNAT_NO_MAP_FOUND",
	194: "POLICY_DENY", 205: "NO_EGRESS_GATEWAY",
}

func dropReason(n uint64) string {
	if s, ok := dropReasons[n]; ok {
		return s
	}
	return "DROP_" + strconv.FormatUint(n, 10)
}

var l7Types = map[uint64]string{1: "REQUEST", 2: "RESPONSE", 3: "SAMPLE"}

// Summary 는 흐름 묶음 하나다: 같은 방향·상대·포트·판정이면 한 줄로 센다. HTTP 와 DNS 는 요청마다 한 줄.
type Summary struct {
	First     time.Time `json:"first"`
	Last      time.Time `json:"last"`
	Count     int       `json:"count"`
	Verdict   string    `json:"verdict"`
	Reason    string    `json:"reason,omitempty"`
	Direction string    `json:"direction"` // in | out
	Protocol  string    `json:"protocol,omitempty"`
	Peer      Peer      `json:"peer"`
	Port      uint32    `json:"port,omitempty"`
	HTTP      *HTTP     `json:"http,omitempty"`
	DNS       *DNS      `json:"dns,omitempty"`
	DeniedBy  []string  `json:"deniedBy,omitempty"`
}

// Summarize 는 namespace/pod 쪽에서 본 흐름 묶음을 처음 본 시각 순으로 만든다. 응답 방향(reply)과 L7 응답은 요청 쪽에 합친다.
func Summarize(flows []Flow, namespace, pod string) []Summary {
	by := map[string]*Summary{}
	keys := []string{}
	for _, f := range flows {
		mine := f.Source.Namespace == namespace && f.Source.Pod == pod
		if !mine && !(f.Destination.Namespace == namespace && f.Destination.Pod == pod) {
			continue
		}
		dir, peer, port := "out", f.Destination, f.Destination.Port
		if !mine {
			dir, peer, port = "in", f.Source, f.Destination.Port
		}
		if f.Reply || f.L7 == "RESPONSE" {
			// 응답은 요청의 반대 방향이고, 서비스 포트는 응답을 보낸 쪽(source)의 포트다
			dir, port = map[string]string{"out": "in", "in": "out"}[dir], f.Source.Port
			if f.L7 != "RESPONSE" && f.Verdict == "forwarded" {
				continue
			}
		}
		peer.Port = 0
		key := strings.Join([]string{dir, peer.Namespace, peer.Pod, peer.IP, strconv.Itoa(int(port)), f.Protocol, f.Verdict, f.DropReason}, "|")
		var http *HTTP
		var dns *DNS
		if f.HTTP != nil {
			h := *f.HTTP
			http = &h
			key += "|http|" + h.Method + "|" + h.URL
			if f.L7 != "RESPONSE" {
				h.Code = 0
			}
		}
		if f.DNS != nil {
			d := *f.DNS
			dns = &d
			key += "|dns|" + d.Query
		}
		s := by[key]
		if s == nil {
			s = &Summary{First: f.At, Last: f.At, Verdict: f.Verdict, Reason: f.DropReason, Direction: dir, Protocol: f.Protocol, Peer: peer, Port: port, HTTP: http, DNS: dns, DeniedBy: f.DeniedBy}
			by[key] = s
			keys = append(keys, key)
		}
		s.Count += max(f.Count, 1)
		if f.At.After(s.Last) {
			s.Last = f.At
		}
		if http != nil && http.Code != 0 && s.HTTP != nil {
			s.HTTP.Code = http.Code
		}
		if dns != nil && len(dns.IPs) > 0 && s.DNS != nil {
			s.DNS.IPs, s.DNS.RCode = dns.IPs, dns.RCode
		}
	}
	out := make([]Summary, 0, len(keys))
	for _, k := range keys {
		out = append(out, *by[k])
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].First.Before(out[j].First) })
	return out
}
