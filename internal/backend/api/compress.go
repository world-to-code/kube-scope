package api

import (
	"compress/gzip"
	"io"
	"net/http"
	"strings"
	"sync"
)

// JSON 목록과 그래프는 수 MB 가 되기도 한다. 받는 쪽이 gzip 을 받으면 줄여 보낸다.
var gzPool = sync.Pool{New: func() any { w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed); return w }}

type gzWriter struct {
	http.ResponseWriter
	gz      *gzip.Writer
	decided bool
}

func compressible(h http.Header) bool {
	if h.Get("Content-Encoding") != "" {
		return false
	}
	ct := h.Get("Content-Type")
	return strings.HasPrefix(ct, "application/json") || strings.HasPrefix(ct, "text/") || strings.HasPrefix(ct, "application/yaml")
}

func (w *gzWriter) decide() {
	if w.decided {
		return
	}
	w.decided = true
	h := w.Header()
	if compressible(h) {
		h.Del("Content-Length")
		h.Set("Content-Encoding", "gzip")
		w.gz = gzPool.Get().(*gzip.Writer)
		w.gz.Reset(w.ResponseWriter)
	}
}

func (w *gzWriter) WriteHeader(code int) {
	if code != http.StatusNoContent && code != http.StatusNotModified && code >= 200 {
		w.decide()
	} else {
		w.decided = true
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *gzWriter) Write(b []byte) (int, error) {
	if !w.decided {
		if w.Header().Get("Content-Type") == "" {
			w.Header().Set("Content-Type", http.DetectContentType(b))
		}
		w.WriteHeader(http.StatusOK)
	}
	if w.gz != nil {
		return w.gz.Write(b)
	}
	return w.ResponseWriter.Write(b)
}

func (w *gzWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *gzWriter) close() {
	if w.gz != nil {
		_ = w.gz.Close()
		gzPool.Put(w.gz)
		w.gz = nil
	}
}

// Gzip 은 API 응답을 줄여 보낸다.
func Gzip(next http.Handler) http.Handler {
	return http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") || r.Header.Get("Upgrade") != "" {
			next.ServeHTTP(rw, r)
			return
		}
		rw.Header().Add("Vary", "Accept-Encoding")
		w := &gzWriter{ResponseWriter: rw}
		defer w.close()
		next.ServeHTTP(w, r)
	})
}
