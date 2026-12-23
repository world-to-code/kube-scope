package store

import "testing"

func TestTerminalSessions(t *testing.T) {
	s, ctx := open(t)
	me, other := Actor{ID: "u1", Name: "나"}, Actor{ID: "u2", Name: "남"}
	steps := []error{
		s.AuditTerminalSession(ctx, me, "t1", "kubectl-a", ChangeStarted, ""),
		s.AuditTerminalCommand(ctx, me, "t1", "kubectl get pods", false, false),
		s.AuditTerminalCommand(ctx, me, "t1", "kubectl delete pod x", false, true),
		s.AuditTerminalAPI(ctx, me, TerminalAPI{Session: "t1", Method: "DELETE", Path: "/api/v1/namespaces/demo/pods/web", Namespace: "demo", Resource: "pods", Name: "web"}),
		s.AuditTerminalAPI(ctx, me, TerminalAPI{Session: "t1", Method: "GET", Path: "/api/v1/namespaces/demo/secrets", Denied: true, Reason: "Secret"}),
		s.AuditTerminalSession(ctx, me, "t1", "kubectl-a", ChangeDone, "idle"),
		s.AuditTerminalSession(ctx, me, "t2", "kubectl-a", ChangeStarted, ""),
		s.AuditTerminalSession(ctx, other, "t3", "kubectl-b", ChangeStarted, ""),
		s.AuditNodeShell(ctx, me, "kube-worker", "n1", "shell-a", ChangeStarted, ""),
		s.AuditNodeCommand(ctx, me, "kube-worker", "n1", "journalctl -u kubelet", false, false),
		s.AuditNodeShell(ctx, me, "kube-worker", "n1", "shell-a", ChangeDone, "ended"),
		s.AuditChange(ctx, me, WorkloadChange{Action: "exec", Kind: "Pod", Namespace: "shop", Name: "web-1", Container: "app", Session: "p1", Phase: ChangeStarted}),
		s.AuditCommand(ctx, me, "shop", "web-1", "", "app", "p1", "ls", false, false),
		s.AuditNodeShell(ctx, me, "kube-worker", "", "", ChangeDenied, "forbidden"),
	}
	for i, err := range steps {
		if err != nil {
			t.Fatalf("%d: %v", i, err)
		}
	}
	got, err := s.TerminalSessions(ctx, "u1", 10)
	if err != nil || len(got) != 4 {
		t.Fatalf("세션 %+v %v", got, err)
	}
	if p := got[0]; p.Session != "p1" || p.Kind != "pod" || p.Target != "shop/web-1" || p.Container != "app" || p.Ended != nil || p.Commands != 1 {
		t.Errorf("Pod 터미널: %+v", p)
	}
	if n := got[1]; n.Session != "n1" || n.Kind != "node" || n.Target != "kube-worker" || n.Ended == nil || n.Reason != "ended" || n.Commands != 1 {
		t.Errorf("노드 셸: %+v", n)
	}
	if got[2].Session != "t2" || got[2].Kind != "kubectl" || got[2].Target != "" || got[2].Ended != nil {
		t.Errorf("새것부터, 열린 세션은 끝이 없다: %+v", got[2])
	}
	if t1 := got[3]; t1.Session != "t1" || t1.Ended == nil || t1.Reason != "idle" || t1.Commands != 1 || t1.Changes != 1 || t1.Denied != 1 {
		t.Errorf("t1: %+v", t1)
	}

	lines, err := s.TerminalSessionLines(ctx, "u1", "t1")
	if err != nil || len(lines) != 4 {
		t.Fatalf("줄 %+v %v", lines, err)
	}
	if lines[0].Type != "command" || lines[0].Text != "kubectl get pods" || !lines[1].Cancelled ||
		lines[2].Type != "change" || lines[2].Text != "DELETE /api/v1/namespaces/demo/pods/web" || lines[3].Type != "denied" || lines[3].Reason != "Secret" {
		t.Errorf("줄: %+v", lines)
	}
	if other, err := s.TerminalSessionLines(ctx, "u2", "t1"); err != nil || len(other) != 0 {
		t.Errorf("남의 세션은 비어야: %+v %v", other, err)
	}
}
