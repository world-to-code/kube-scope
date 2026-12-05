package hubble

import "testing"

func TestParseExported(t *testing.T) {
	lines := []string{
		// proto 이름 + 열거값 이름 (cilium hubble.export 의 모양)
		`{"flow":{"time":"2026-12-05T13:00:03Z","verdict":"DROPPED","IP":{"source":"10.0.2.9","destination":"203.0.113.7"},"l4":{"TCP":{"source_port":51000,"destination_port":443}},"source":{"namespace":"demo","pod_name":"web-1","workloads":[{"name":"web","kind":"Deployment"}]},"destination":{"identity":2},"destination_names":["evil.example"],"traffic_direction":"EGRESS","drop_reason_desc":"POLICY_DENIED","egress_denied_by":[{"name":"quarantine-deny","namespace":"demo"}],"Type":"L3_L4"},"node_name":"n1","time":"2026-12-05T13:00:03Z"}`,
		// JSON 이름 + 숫자 열거값 + L7
		`{"flow":{"time":"2026-12-05T13:00:00Z","verdict":1,"ip":{"source":"10.0.1.5","destination":"10.0.2.9"},"l4":{"TCP":{"sourcePort":40000,"destinationPort":80}},"source":{"namespace":"demo","podName":"attack-1"},"destination":{"namespace":"demo","podName":"web-1"},"trafficDirection":1,"isReply":false,"l7":{"type":"REQUEST","http":{"method":"POST","url":"http://web/upload.php"}}}}`,
		// Cilium 1분 집계 줄 (time 은 묶음의 첫 흐름)
		`{"flow":{"time":"2026-12-05T13:00:05Z","verdict":"FORWARDED","IP":{"source":"10.0.1.5","destination":"10.0.2.9"},"l4":{"TCP":{"destination_port":80}},"source":{"namespace":"demo","pod_name":"attack-1"},"destination":{"namespace":"demo","pod_name":"web-1"},"l7":{},"traffic_direction":"INGRESS","is_reply":false,"aggregate":{"ingress_flow_count":11}},"time":"2026-12-05T13:00:05Z"}`,
		`{"level":"info","msg":"not a flow"}`,
		`broken`,
	}
	got := ParseExported(lines)
	if len(got) != 3 || got[2].Count != 11 {
		t.Fatalf("%d개: %+v", len(got), got)
	}
	d := got[0]
	if d.Verdict != "dropped" || d.DropReason != "POLICY_DENIED" || d.Source.Pod != "web-1" || d.Source.Workload != "web" || d.Destination.Port != 443 || d.Destination.IP != "203.0.113.7" ||
		d.Destination.Names[0] != "evil.example" || d.Direction != "egress" || len(d.DeniedBy) != 1 || d.DeniedBy[0] != "demo/quarantine-deny" || d.Node != "" && d.Node != "n1" {
		t.Fatalf("막힘: %+v", d)
	}
	h := got[1]
	if h.Verdict != "forwarded" || h.HTTP == nil || h.HTTP.Method != "POST" || h.L7 != "REQUEST" || h.Source.Pod != "attack-1" || h.Destination.Port != 80 || h.Direction != "ingress" || h.Protocol != "TCP" {
		t.Fatalf("HTTP: %+v %+v", h, h.HTTP)
	}
	s := Summarize(got, "demo", "web-1")
	if len(s) != 3 || s[0].Direction != "in" || s[1].Verdict != "dropped" || s[2].Count != 11 || s[2].Port != 80 {
		t.Fatalf("묶음: %+v", s)
	}
}
