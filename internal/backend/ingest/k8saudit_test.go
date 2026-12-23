package ingest

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

type auditSink struct {
	cluster string
	items   []store.K8sAudit
}

func (a *auditSink) WriteK8sAudit(_ context.Context, cluster string, items []store.K8sAudit) (int64, error) {
	a.cluster, a.items = cluster, append(a.items, items...)
	return int64(len(items)), nil
}

const auditBody = `{"kind":"EventList","apiVersion":"audit.k8s.io/v1","items":[
 {"auditID":"a1","stage":"ResponseComplete","verb":"patch","requestURI":"/apis/apps/v1/namespaces/shop/deployments/web?fieldManager=kubectl-patch",
  "user":{"username":"kim@corp","groups":["ops","system:authenticated"]},"sourceIPs":["10.0.0.5"],"userAgent":"kubectl/v1.31.0 (linux/amd64) kubernetes/abc",
  "objectRef":{"resource":"deployments","namespace":"shop","name":"web","apiGroup":"apps"},"responseStatus":{"code":200},
  "requestObject":{"spec":{"template":{"spec":{"containers":[{"name":"app","image":"web:1.5","env":[{"name":"DB_PASSWORD","value":"hunter2"}]}]}}}},
  "stageTimestamp":"2026-12-22T10:00:00Z"},
 {"auditID":"a2","stage":"ResponseStarted","verb":"patch","user":{"username":"kim@corp"},"objectRef":{"resource":"deployments","name":"web"},"responseStatus":{"code":200}},
 {"auditID":"a3","stage":"ResponseComplete","verb":"update","user":{"username":"system:serviceaccount:kube-system:deployment-controller"},"objectRef":{"resource":"deployments","name":"web"},"responseStatus":{"code":200}},
 {"auditID":"a4","stage":"ResponseComplete","verb":"patch","user":{"username":"lee"},"objectRef":{"resource":"deployments","name":"web"},"responseStatus":{"code":403}},
 {"auditID":"a5","stage":"ResponseComplete","verb":"get","user":{"username":"lee"},"objectRef":{"resource":"deployments","name":"web"},"responseStatus":{"code":200}},
 {"auditID":"a6","stage":"ResponseComplete","verb":"patch","requestURI":"/api/v1/namespaces/shop/secrets/db?fieldManager=kubectl-patch","user":{"username":"lee"},
  "objectRef":{"resource":"secrets","namespace":"shop","name":"db"},"responseStatus":{"code":200},"requestObject":{"data":{"password":"aHVudGVyMg=="}},"stageTimestamp":"2026-12-22T10:01:00Z"},
 {"auditID":"a7","stage":"ResponseComplete","verb":"patch","requestURI":"/api/v1/namespaces/shop/configmaps/cfg?fieldManager=kubectl-edit","user":{"username":"lee"},
  "objectRef":{"resource":"configmaps","namespace":"shop","name":"cfg"},"responseStatus":{"code":200},"requestObject":{"data":{"DB_HOST":"ledger-db"}},"stageTimestamp":"2026-12-22T10:02:00Z"},
 {"auditID":"a9","stage":"ResponseComplete","verb":"get","user":{"username":"lee"},"objectRef":{"resource":"secrets","namespace":"shop","name":"db"},"responseStatus":{"code":200}},
 {"auditID":"a10","stage":"ResponseComplete","verb":"create","user":{"username":"lee"},"objectRef":{"resource":"pods","subresource":"exec","namespace":"shop","name":"web-1"},"responseStatus":{"code":101}},
 {"auditID":"a11","stage":"ResponseComplete","verb":"patch","user":{"username":"lee"},"objectRef":{"resource":"deployments","name":"web"},"responseStatus":{"code":422}},
 {"auditID":"a8","stage":"ResponseComplete","verb":"patch","requestURI":"/apis/apps/v1/namespaces/shop/deployments/web?fieldManager=kubescope","user":{"username":"system:serviceaccount:kubescope:kubescope-user-kim"},
  "objectRef":{"resource":"deployments","namespace":"shop","name":"web"},"responseStatus":{"code":200}}
]}`

func TestK8sAuditWebhook(t *testing.T) {
	srv, _ := newServer(t, &fakeStore{}, "key")
	sink := &auditSink{}
	h := srv.K8sAuditHandler(sink)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, K8sAuditPath, strings.NewReader(auditBody)))
	if rec.Code != http.StatusUnauthorized || len(sink.items) != 0 {
		t.Fatalf("키 없이: %d %d", rec.Code, len(sink.items))
	}

	req := httptest.NewRequest(http.MethodPost, K8sAuditPath, strings.NewReader(auditBody))
	req.Header.Set("Authorization", "Bearer key")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("상태 %d", rec.Code)
	}
	ids := []string{}
	for _, e := range sink.items {
		ids = append(ids, e.AuditID)
	}
	// 끝나지 않은 단계, 컨트롤러, 막힌 것이 아닌 실패, Secret 이 아닌 읽기, KubeScope 자신의 변경은 버린다.
	// 막힌 변경(403), Secret 읽기, exec(101)는 보안 관제를 위해 남긴다.
	if !slices.Equal(ids, []string{"a1", "a4", "a6", "a7", "a9", "a10"}) || sink.cluster != "default" {
		t.Fatalf("남긴 것: %v (%s)", ids, sink.cluster)
	}
	web := sink.items[0]
	if web.User != "kim@corp" || web.FieldManager != "kubectl-patch" || web.SourceIP != "10.0.0.5" || !slices.Contains(web.Groups, "ops") {
		t.Errorf("사람과 명령: %+v", web)
	}
	if !slices.Equal(web.Changes, []string{"spec.template.spec.containers[app].env[DB_PASSWORD].value", "spec.template.spec.containers[app].image=web:1.5"}) {
		t.Errorf("바꾼 칸 (env 값은 남기지 않음): %v", web.Changes)
	}
	if len(sink.items[2].Changes) != 0 {
		t.Errorf("Secret 은 키 이름도 남기지 않는다: %v", sink.items[2].Changes)
	}
	if !slices.Equal(sink.items[3].Changes, []string{"data.DB_HOST"}) {
		t.Errorf("ConfigMap 은 키 이름만: %v", sink.items[3].Changes)
	}
}
