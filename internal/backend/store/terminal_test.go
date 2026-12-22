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
	}
	for i, err := range steps {
		if err != nil {
			t.Fatalf("%d: %v", i, err)
		}
	}
	got, err := s.TerminalSessions(ctx, "u1", 10)
	if err != nil || len(got) != 2 {
		t.Fatalf("세션 %+v %v", got, err)
	}
	if got[0].Session != "t2" || got[0].Ended != nil {
		t.Errorf("새것부터, 열린 세션은 끝이 없다: %+v", got[0])
	}
	if t1 := got[1]; t1.Session != "t1" || t1.Ended == nil || t1.Reason != "idle" || t1.Commands != 1 || t1.Changes != 1 {
		t.Errorf("t1: %+v", t1)
	}
}
