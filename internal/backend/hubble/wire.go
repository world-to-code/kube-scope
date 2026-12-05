package hubble

import (
	"fmt"
	"time"

	"google.golang.org/protobuf/encoding/protowire"
)

// 필드 번호 (cilium api/v1/observer/observer.proto, api/v1/flow/flow.proto).
const (
	reqNumber    = 1
	reqWhitelist = 6
	reqSince     = 7
	reqUntil     = 8
	reqFirst     = 9

	filterSourcePod      = 2
	filterDestinationPod = 4

	respFlow = 1

	flowTime        = 1
	flowVerdict     = 2
	flowIP          = 5
	flowL4          = 6
	flowSource      = 8
	flowDestination = 9
	flowNode        = 11
	flowSrcNames    = 13
	flowDstNames    = 14
	flowL7          = 15
	flowReply       = 16
	flowDirection   = 22
	flowDropReason  = 25
	flowIsReply     = 26
	flowEgressDeny  = 21004
	flowIngressDeny = 21005
)

func timestamp(t time.Time) []byte {
	var b []byte
	b = protowire.AppendTag(b, 1, protowire.VarintType)
	b = protowire.AppendVarint(b, uint64(t.Unix()))
	if n := t.Nanosecond(); n != 0 {
		b = protowire.AppendTag(b, 2, protowire.VarintType)
		b = protowire.AppendVarint(b, uint64(n))
	}
	return b
}

func appendBytes(b []byte, num protowire.Number, v []byte) []byte {
	b = protowire.AppendTag(b, num, protowire.BytesType)
	return protowire.AppendBytes(b, v)
}

// flowsRequest 는 "ns/pod 에서 나가거나 들어온 흐름, since~until 의 앞에서부터 number 개" 요청이다. 거르개 둘은 OR 다.
func flowsRequest(nsPod string, since, until time.Time, number uint64) []byte {
	var b []byte
	b = protowire.AppendTag(b, reqNumber, protowire.VarintType)
	b = protowire.AppendVarint(b, number)
	for _, field := range []protowire.Number{filterSourcePod, filterDestinationPod} {
		b = appendBytes(b, reqWhitelist, appendBytes(nil, field, []byte(nsPod)))
	}
	b = appendBytes(b, reqSince, timestamp(since))
	b = appendBytes(b, reqUntil, timestamp(until))
	b = protowire.AppendTag(b, reqFirst, protowire.VarintType)
	b = protowire.AppendVarint(b, 1)
	return b
}

// field 는 메시지 안의 필드 하나다.
type field struct {
	num   protowire.Number
	typ   protowire.Type
	v     uint64
	bytes []byte
}

func fields(b []byte) ([]field, error) {
	var out []field
	for len(b) > 0 {
		num, typ, n := protowire.ConsumeTag(b)
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		b = b[n:]
		f := field{num: num, typ: typ}
		switch typ {
		case protowire.VarintType:
			f.v, n = protowire.ConsumeVarint(b)
		case protowire.BytesType:
			f.bytes, n = protowire.ConsumeBytes(b)
		case protowire.Fixed32Type:
			var v uint32
			v, n = protowire.ConsumeFixed32(b)
			f.v = uint64(v)
		case protowire.Fixed64Type:
			f.v, n = protowire.ConsumeFixed64(b)
		default:
			n = protowire.ConsumeFieldValue(num, typ, b)
		}
		if n < 0 {
			return nil, protowire.ParseError(n)
		}
		b = b[n:]
		out = append(out, f)
	}
	return out, nil
}

// parseResponse 는 GetFlowsResponse 에서 흐름을 꺼낸다. 노드 상태·유실 알림이면 false.
func parseResponse(b []byte) (Flow, bool, error) {
	fs, err := fields(b)
	if err != nil {
		return Flow{}, false, err
	}
	for _, f := range fs {
		if f.num == respFlow && f.typ == protowire.BytesType {
			fl, err := parseFlow(f.bytes)
			return fl, err == nil, err
		}
	}
	return Flow{}, false, nil
}

func parseTime(b []byte) time.Time {
	fs, err := fields(b)
	if err != nil {
		return time.Time{}
	}
	var sec, nsec int64
	for _, f := range fs {
		switch f.num {
		case 1:
			sec = int64(f.v)
		case 2:
			nsec = int64(f.v)
		}
	}
	return time.Unix(sec, nsec).UTC()
}

func parseFlow(b []byte) (Flow, error) {
	fs, err := fields(b)
	if err != nil {
		return Flow{}, err
	}
	var fl Flow
	var srcIP, dstIP string
	var srcPort, dstPort uint32
	for _, f := range fs {
		switch f.num {
		case flowTime:
			fl.At = parseTime(f.bytes)
		case flowVerdict:
			fl.Verdict = verdicts[f.v]
			if fl.Verdict == "" {
				fl.Verdict = fmt.Sprintf("verdict_%d", f.v)
			}
		case flowIP:
			srcIP, dstIP = parseIP(f.bytes)
		case flowL4:
			fl.Protocol, srcPort, dstPort = parseL4(f.bytes)
		case flowSource:
			fl.Source = parseEndpoint(f.bytes, fl.Source)
		case flowDestination:
			fl.Destination = parseEndpoint(f.bytes, fl.Destination)
		case flowNode:
			fl.Node = clip(string(f.bytes))
		case flowSrcNames:
			fl.Source.Names = append(fl.Source.Names, clip(string(f.bytes)))
		case flowDstNames:
			fl.Destination.Names = append(fl.Destination.Names, clip(string(f.bytes)))
		case flowL7:
			fl.L7, fl.HTTP, fl.DNS = parseL7(f.bytes)
		case flowReply:
			fl.Reply = fl.Reply || f.v != 0
		case flowIsReply: // BoolValue{value=1}
			if inner, err := fields(f.bytes); err == nil {
				for _, x := range inner {
					if x.num == 1 && x.v != 0 {
						fl.Reply = true
					}
				}
			}
		case flowDirection:
			switch f.v {
			case 1:
				fl.Direction = "ingress"
			case 2:
				fl.Direction = "egress"
			}
		case flowDropReason:
			if f.v != 0 {
				fl.DropReason = dropReason(f.v)
			}
		case flowEgressDeny, flowIngressDeny:
			if p := parsePolicy(f.bytes); p != "" {
				fl.DeniedBy = append(fl.DeniedBy, p)
			}
		}
	}
	fl.Source.IP, fl.Destination.IP = srcIP, dstIP
	fl.Source.Port, fl.Destination.Port = srcPort, dstPort
	return fl, nil
}

func parseIP(b []byte) (src, dst string) {
	fs, _ := fields(b)
	for _, f := range fs {
		switch f.num {
		case 1:
			src = clip(string(f.bytes))
		case 2:
			dst = clip(string(f.bytes))
		}
	}
	return src, dst
}

func parseL4(b []byte) (proto string, src, dst uint32) {
	fs, _ := fields(b)
	names := map[protowire.Number]string{1: "TCP", 2: "UDP", 3: "ICMP", 4: "ICMP", 5: "SCTP"}
	for _, f := range fs {
		name, ok := names[f.num]
		if !ok {
			continue
		}
		proto = name
		if f.num == 1 || f.num == 2 || f.num == 5 {
			inner, _ := fields(f.bytes)
			for _, x := range inner {
				switch x.num {
				case 1:
					src = uint32(x.v)
				case 2:
					dst = uint32(x.v)
				}
			}
		}
	}
	return proto, src, dst
}

func parseEndpoint(b []byte, p Peer) Peer {
	fs, _ := fields(b)
	for _, f := range fs {
		switch f.num {
		case 2:
			p.Identity = uint32(f.v)
		case 3:
			p.Namespace = clip(string(f.bytes))
		case 5:
			p.Pod = clip(string(f.bytes))
		case 6: // Workload{name=1, kind=2}
			if p.Workload == "" {
				inner, _ := fields(f.bytes)
				for _, x := range inner {
					if x.num == 1 {
						p.Workload = clip(string(x.bytes))
					}
				}
			}
		}
	}
	return p
}

func parseL7(b []byte) (string, *HTTP, *DNS) {
	fs, _ := fields(b)
	var typ string
	var h *HTTP
	var d *DNS
	for _, f := range fs {
		switch f.num {
		case 1:
			typ = l7Types[f.v]
		case 100:
			d = &DNS{}
			inner, _ := fields(f.bytes)
			for _, x := range inner {
				switch x.num {
				case 1:
					d.Query = clip(string(x.bytes))
				case 2:
					if len(d.IPs) < 20 {
						d.IPs = append(d.IPs, clip(string(x.bytes)))
					}
				case 6:
					d.RCode = uint32(x.v)
				}
			}
		case 101:
			h = &HTTP{}
			inner, _ := fields(f.bytes)
			for _, x := range inner {
				switch x.num {
				case 1:
					h.Code = uint32(x.v)
				case 2:
					h.Method = clip(string(x.bytes))
				case 3:
					h.URL = clip(string(x.bytes))
				case 4:
					h.Protocol = clip(string(x.bytes))
				}
			}
		}
	}
	return typ, h, d
}

func parsePolicy(b []byte) string {
	fs, _ := fields(b)
	var name, ns string
	for _, f := range fs {
		switch f.num {
		case 1:
			name = string(f.bytes)
		case 2:
			ns = string(f.bytes)
		}
	}
	if name == "" {
		return ""
	}
	if ns != "" {
		return clip(ns + "/" + name)
	}
	return clip(name)
}
