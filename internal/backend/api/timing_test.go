package api

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestTimed(t *testing.T) {
	var buf bytes.Buffer
	log := slog.New(slog.NewJSONHandler(&buf, nil))
	h := Timed(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/slow" {
			time.Sleep(SlowAfter + 10*time.Millisecond)
		}
		_, _ = w.Write([]byte("ok"))
	}), log)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/fast", nil))
	if !strings.HasPrefix(rec.Header().Get("Server-Timing"), "app;dur=") {
		t.Fatalf("Server-Timing 없음: %v", rec.Header())
	}
	if buf.Len() != 0 {
		t.Fatalf("빠른 요청은 남기지 않는다: %s", buf.String())
	}
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/slow?x=1", nil))
	if !strings.Contains(buf.String(), `"path":"/slow"`) || !strings.Contains(buf.String(), `"query":"x=1"`) {
		t.Fatalf("느린 요청 로그: %s", buf.String())
	}
}
