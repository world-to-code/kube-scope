package api

import (
	"bytes"
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

const (
	batchPath    = "/api/v1/batch"
	batchMax     = 32
	batchWorkers = 6
)

// scopedKey 가 있으면 이 요청의 범위를 이미 정했다 (store.ScopeFrom).
type scopedKey struct{}

// batch 는 조회 여러 개를 요청 하나로 받아, 끝난 것부터 한 줄씩 보낸다 (text/event-stream: data: {"i":순서,"status":200,"body":{…}}).
// 화면 하나가 여는 조회들이 로그인과 권한을 저마다 다시 읽지 않게 한다. 범위는 이 요청에서 한 번 정하고, 요청을 넘겨 기억하지 않는다.
// 하나가 느리거나 실패해도 다른 것은 먼저 간다.
func (s *Server) batch(read http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked := r.URL.Query()["q"]
		if len(asked) == 0 || len(asked) > batchMax {
			writeError(w, http.StatusBadRequest, "bad_request", "q 는 1개에서 "+strconv.Itoa(batchMax)+"개까지다")
			return
		}
		urls := make([]*url.URL, len(asked))
		for i, q := range asked {
			u, err := url.Parse(q)
			if err != nil || u.IsAbs() || u.Host != "" || !strings.HasPrefix(u.Path, "/") {
				writeError(w, http.StatusBadRequest, "bad_request", "q 는 /api/v1 아래의 경로여야 한다")
				return
			}
			u.Path, u.RawPath = "/api/v1"+u.Path, ""
			urls[i] = u
		}
		ctx, ae := s.scoped(r.Context(), r.URL.Path)
		if ae != nil {
			writeError(w, ae.status, ae.code, ae.message)
			return
		}
		ctx = context.WithValue(ctx, scopedKey{}, true)

		h := w.Header()
		h.Set("Content-Type", "text/event-stream") // 앞단의 프록시가 모으지 않고 바로 넘기는 종류
		h.Set("Cache-Control", "no-store, no-transform")
		h.Set("X-Accel-Buffering", "no") // 앞단이 모았다가 보내지 않게
		w.WriteHeader(http.StatusOK)
		rc := http.NewResponseController(w)

		var mu sync.Mutex
		next := make(chan int)
		var wg sync.WaitGroup
		for range min(batchWorkers, len(urls)) {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for i := range next {
					out := s.batchOne(ctx, read, r, urls[i])
					mu.Lock()
					line := append(strconv.AppendInt([]byte(`data: {"i":`), int64(i), 10), `,"status":`...)
					line = append(strconv.AppendInt(line, int64(out.status), 10), `,"body":`...)
					_, err := w.Write(line)
					if err == nil {
						_, err = w.Write(bytes.TrimSpace(out.body.Bytes()))
					}
					if err == nil {
						_, err = w.Write([]byte("}\n\n"))
					}
					if err == nil {
						_ = rc.Flush()
					}
					mu.Unlock()
				}
			}()
		}
		for i := range urls {
			select {
			case next <- i:
			case <-ctx.Done():
			}
		}
		close(next)
		wg.Wait()
	})
}

func (s *Server) batchOne(ctx context.Context, read http.Handler, r *http.Request, u *url.URL) (out *batchWriter) {
	out = &batchWriter{header: http.Header{}, status: http.StatusOK}
	fail := func() {
		out.body.Reset()
		out.status = http.StatusInternalServerError
		out.body.WriteString(`{"error":{"code":"internal","message":"서버 오류"}}`)
	}
	// 따로 띄운 고루틴이라 여기서 받지 않으면 서버가 통째로 죽는다
	defer func() {
		if v := recover(); v != nil {
			s.log.Error("묶음 조회 중단", "path", u.Path, "panic", v)
			fail()
		}
	}()
	one := r.Clone(ctx)
	one.URL, one.RequestURI = u, u.RequestURI()
	began := time.Now()
	read.ServeHTTP(out, one)
	if d := time.Since(began); d >= SlowAfter {
		s.log.Warn("느린 요청", "method", r.Method, "path", u.Path, "query", u.RawQuery, "status", out.status, "ms", d.Milliseconds(), "batch", true)
	}
	if out.body.Len() == 0 {
		fail()
	}
	return out
}

type batchWriter struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (w *batchWriter) Header() http.Header         { return w.header }
func (w *batchWriter) WriteHeader(code int)        { w.status = code }
func (w *batchWriter) Write(b []byte) (int, error) { return w.body.Write(b) }

// isScoped 는 묶음 요청이 정해 둔 범위가 ctx 에 있는지다.
func isScoped(ctx context.Context) bool {
	ok, _ := ctx.Value(scopedKey{}).(bool)
	return ok && store.ScopeFrom(ctx) != nil
}
