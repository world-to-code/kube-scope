package hubble

import (
	"encoding/json"
	"strings"
	"time"
)

// Hubble 흐름 내보내기(Cilium 의 hubble.export, 줄마다 {"flow": {...}, "node_name": ..., "time": ...})를 Loki 등에서 읽은 줄을 푼다.
// Relay 는 노드마다 최근 흐름만 메모리에 두므로(기본 4095개) 지난 사건은 내보낸 기록에서 본다.
// 내보내기에 집계(fieldAggregate, aggregationInterval)를 켜면 줄마다 "aggregate": {"ingress_flow_count": N, ...} 가 붙고, 그 수만큼 센다.
// 키는 proto 이름(pod_name)과 JSON 이름(podName) 둘 다, 열거값은 이름과 숫자 둘 다 받는다.

type obj = map[string]any

func pick(m obj, keys ...string) any {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			return v
		}
	}
	return nil
}

func sub(m obj, keys ...string) obj {
	v, _ := pick(m, keys...).(obj)
	return v
}

func text(m obj, keys ...string) string {
	s, _ := pick(m, keys...).(string)
	return clip(s)
}

func num(m obj, keys ...string) uint64 {
	switch v := pick(m, keys...).(type) {
	case float64:
		return uint64(v)
	case string: // protojson 은 64비트 정수를 글로 쓴다
		var n uint64
		for _, r := range v {
			if r < '0' || r > '9' {
				return 0
			}
			n = n*10 + uint64(r-'0')
		}
		return n
	}
	return 0
}

func texts(m obj, keys ...string) []string {
	arr, _ := pick(m, keys...).([]any)
	var out []string
	for _, a := range arr {
		if s, ok := a.(string); ok && len(out) < 20 {
			out = append(out, clip(s))
		}
	}
	return out
}

// enum 은 이름(FORWARDED) 이나 숫자를 받아 이름표의 값으로 바꾼다.
func enum(v any, byNum map[uint64]string) string {
	switch x := v.(type) {
	case string:
		return x
	case float64:
		return byNum[uint64(x)]
	}
	return ""
}

func exportEndpoint(m obj) Peer {
	if m == nil {
		return Peer{}
	}
	p := Peer{Namespace: text(m, "namespace"), Pod: text(m, "pod_name", "podName"), Identity: uint32(num(m, "identity"))}
	if ws, ok := pick(m, "workloads").([]any); ok && len(ws) > 0 {
		if w, ok := ws[0].(obj); ok {
			p.Workload = text(w, "name")
		}
	}
	return p
}

// ParseExported 는 내보낸 흐름 줄을 푼다. 모르는 줄은 버린다.
func ParseExported(lines []string) []Flow {
	var out []Flow
	for _, raw := range lines {
		var ev obj
		if json.Unmarshal([]byte(raw), &ev) != nil {
			continue
		}
		f := sub(ev, "flow")
		if f == nil {
			continue
		}
		at, err := time.Parse(time.RFC3339Nano, text(f, "time"))
		if err != nil {
			continue
		}
		fl := Flow{At: at.UTC(), Node: text(f, "node_name", "nodeName")}
		if v := enum(pick(f, "verdict"), verdicts); v != "" {
			fl.Verdict = strings.ToLower(v)
		}
		if ip := sub(f, "IP", "ip"); ip != nil {
			fl.Source.IP, fl.Destination.IP = text(ip, "source"), text(ip, "destination")
		}
		if l4 := sub(f, "l4"); l4 != nil {
			for key, name := range map[string]string{"TCP": "TCP", "UDP": "UDP", "SCTP": "SCTP", "ICMPv4": "ICMP", "ICMPv6": "ICMP"} {
				if p := sub(l4, key); p != nil {
					fl.Protocol = name
					fl.Source.Port, fl.Destination.Port = uint32(num(p, "source_port", "sourcePort")), uint32(num(p, "destination_port", "destinationPort"))
				}
			}
		}
		src, dst := exportEndpoint(sub(f, "source")), exportEndpoint(sub(f, "destination"))
		src.IP, src.Port, dst.IP, dst.Port = fl.Source.IP, fl.Source.Port, fl.Destination.IP, fl.Destination.Port
		fl.Source, fl.Destination = src, dst
		fl.Source.Names, fl.Destination.Names = texts(f, "source_names", "sourceNames"), texts(f, "destination_names", "destinationNames")
		switch strings.ToUpper(enum(pick(f, "traffic_direction", "trafficDirection"), map[uint64]string{1: "INGRESS", 2: "EGRESS"})) {
		case "INGRESS":
			fl.Direction = "ingress"
		case "EGRESS":
			fl.Direction = "egress"
		}
		if r := pick(f, "drop_reason_desc", "dropReasonDesc"); r != nil {
			if s := enum(r, dropReasons); s != "" && s != "DROP_REASON_UNKNOWN" {
				fl.DropReason = s
			} else if n, ok := r.(float64); ok && n != 0 {
				fl.DropReason = dropReason(uint64(n))
			}
		}
		if b, ok := pick(f, "is_reply", "isReply").(bool); ok {
			fl.Reply = b
		} else if b, ok := pick(f, "reply").(bool); ok {
			fl.Reply = b
		}
		if l7 := sub(f, "l7"); l7 != nil {
			fl.L7 = enum(pick(l7, "type"), l7Types)
			if h := sub(l7, "http"); h != nil {
				fl.HTTP = &HTTP{Method: text(h, "method"), URL: text(h, "url"), Code: uint32(num(h, "code")), Protocol: text(h, "protocol")}
			}
			if d := sub(l7, "dns"); d != nil {
				fl.DNS = &DNS{Query: text(d, "query"), IPs: texts(d, "ips"), RCode: uint32(num(d, "rcode"))}
			}
		}
		for _, key := range [][2]string{{"egress_denied_by", "egressDeniedBy"}, {"ingress_denied_by", "ingressDeniedBy"}} {
			if arr, ok := pick(f, key[0], key[1]).([]any); ok {
				for _, a := range arr {
					if p, ok := a.(obj); ok && text(p, "name") != "" {
						name := text(p, "name")
						if ns := text(p, "namespace"); ns != "" {
							name = ns + "/" + name
						}
						fl.DeniedBy = append(fl.DeniedBy, name)
					}
				}
			}
		}
		if agg := sub(f, "aggregate"); agg != nil {
			fl.Count = int(num(agg, "ingress_flow_count", "ingressFlowCount") + num(agg, "egress_flow_count", "egressFlowCount") + num(agg, "unknown_direction_flow_count", "unknownDirectionFlowCount"))
		}
		out = append(out, fl)
	}
	return out
}
