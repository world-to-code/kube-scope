package store

import (
	"testing"
	"time"
)

// 같은 감사 ID 는 한 번만 남고, 대상(네임스페이스, 이름)과 구간으로 다시 읽힌다.
func TestK8sAudit(t *testing.T) {
	s, ctx := open(t)
	now := time.Now().UTC().Truncate(time.Second)
	items := []K8sAudit{
		{AuditID: "a1", At: now, User: "kim", Groups: []string{"ops"}, Verb: "patch", Group: "apps", Resource: "deployments", Namespace: "shop", Name: "web", FieldManager: "kubectl-patch", Code: 200, Changes: []string{"spec.replicas=3"}},
		{AuditID: "a2", At: now, User: "lee", Verb: "patch", Resource: "configmaps", Namespace: "shop", Name: "cfg", Code: 200},
	}
	if n, err := s.WriteK8sAudit(ctx, "", items); err != nil || n != 2 {
		t.Fatal(n, err)
	}
	if n, _ := s.WriteK8sAudit(ctx, "", items[:1]); n != 0 {
		t.Fatalf("다시 보낸 이벤트: %d", n)
	}
	got, err := s.K8sAuditFor(ctx, "default", []K8sTarget{{"shop", "web"}}, now.Add(-time.Minute), now.Add(time.Minute))
	if err != nil || len(got) != 1 || got[0].User != "kim" || got[0].Groups[0] != "ops" || got[0].Changes[0] != "spec.replicas=3" || got[0].FieldManager != "kubectl-patch" {
		t.Fatalf("%+v %v", got, err)
	}
	if got, _ := s.K8sAuditFor(ctx, "other", []K8sTarget{{"shop", "web"}}, now.Add(-time.Minute), now.Add(time.Minute)); len(got) != 0 {
		t.Fatalf("다른 클러스터: %+v", got)
	}
	// 마지막 사용: 묻는 이름만, since 뒤만, 다른 클러스터는 없다
	use, err := s.K8sAuditLastUse(ctx, "default", []string{"kim", "park"}, now.Add(-time.Hour))
	if err != nil || use.Oldest == nil || !use.Oldest.Equal(now) || len(use.Last) != 1 || !use.Last["kim"].Equal(now) {
		t.Fatalf("마지막 사용: %+v %v", use, err)
	}
	if use, _ := s.K8sAuditLastUse(ctx, "default", []string{"kim"}, now.Add(time.Minute)); len(use.Last) != 0 {
		t.Fatalf("since 뒤: %+v", use)
	}
	if use, _ := s.K8sAuditLastUse(ctx, "other", []string{"kim"}, now.Add(-time.Hour)); use.Oldest != nil {
		t.Fatalf("다른 클러스터: %+v", use)
	}
	if n, err := s.PurgeK8sAudit(ctx, now.Add(time.Minute)); err != nil || n != 2 {
		t.Fatal(n, err)
	}
}
