package api

import (
	"log/slog"
	"net/http"
	"strconv"
	"time"
)

// SlowAfter 보다 오래 걸린 요청은 경로·상태·시간을 로그에 남긴다. 모든 응답에 Server-Timing 을 붙여
// 브라우저 개발자 도구에서도 서버가 쓴 시간을 볼 수 있다.
const SlowAfter = 400 * time.Millisecond

type timedWriter struct {
	http.ResponseWriter
	start  time.Time
	status int
	wrote  bool
}

func (w *timedWriter) WriteHeader(code int) {
	if !w.wrote {
		w.wrote = true
		w.status = code
		w.Header().Set("Server-Timing", "app;dur="+strconv.FormatFloat(float64(time.Since(w.start).Microseconds())/1000, 'f', 1, 64))
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *timedWriter) Write(b []byte) (int, error) {
	if !w.wrote {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(b)
}

// Unwrap 은 http.ResponseController 가 Flush 같은 기능을 찾게 한다.
func (w *timedWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// Timed 는 요청마다 걸린 시간을 잰다.
func Timed(next http.Handler, log *slog.Logger) http.Handler {
	return http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		w := &timedWriter{ResponseWriter: rw, start: time.Now(), status: http.StatusOK}
		next.ServeHTTP(w, r)
		// 오래 기다렸다 답하는 요청(wait=)은 원래 느리다
		// 묶음은 안의 조회마다 따로 적는다
		if d := time.Since(w.start); d >= SlowAfter && r.URL.Path != batchPath && r.URL.Query().Get("wait") == "" {
			log.Warn("느린 요청", "method", r.Method, "path", r.URL.Path, "query", r.URL.RawQuery, "status", w.status, "ms", d.Milliseconds())
		}
	})
}
