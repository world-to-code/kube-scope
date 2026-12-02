package health

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// 처음에는 연결돼야 준비된다. 연결된 뒤 잠깐 끊긴 것은 봐주고, 오래 끊기면 준비되지 않았다고 한다.
func TestReadyGrace(t *testing.T) {
	up := false
	now := time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	s := New(SyncCheckerFunc(func() bool { return true }), ConnectedCheckerFunc(func() bool { return up }))
	s.now = func() time.Time { return now }
	code := func() int {
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/readyz", nil))
		return w.Code
	}
	if code() != http.StatusServiceUnavailable {
		t.Fatal("연결된 적이 없는데 준비됐다")
	}
	up = true
	if code() != http.StatusOK {
		t.Fatal("연결됐는데 준비되지 않았다")
	}
	up = false
	now = now.Add(DisconnectGrace - time.Second)
	if code() != http.StatusOK {
		t.Fatal("잠깐 끊긴 것을 봐주지 않았다")
	}
	now = now.Add(2 * time.Second)
	if code() != http.StatusServiceUnavailable {
		t.Fatal("오래 끊겼는데 준비됐다")
	}
}
