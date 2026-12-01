package manage

import (
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"net/netip"
	"strings"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// RecordClient 는 감사 기록에 남길 요청 정보를 붙인다. 쿼리 문자열은 로그인 코드가 들어올 수 있어 남기지 않는다.
// ipHeader 는 앞단 프록시가 항상 덮어쓰는 헤더여야 한다. 비우면 IP 를 남기지 않는다: 바로 앞은 언제나 프록시라서
// 연결한 주소는 사용자의 주소가 아니다.
func RecordClient(ipHeader string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := make([]byte, 8)
		_, _ = rand.Read(id) // 기록을 묶는 값일 뿐이라 실패해도 요청은 처리한다
		c := store.Client{ID: hex.EncodeToString(id), Agent: clip(r.UserAgent(), 300), Method: clip(r.Method, 20), Path: clip(r.URL.Path, 200)}
		if ipHeader != "" {
			if ip, err := netip.ParseAddr(strings.TrimSpace(r.Header.Get(ipHeader))); err == nil {
				c.IP = ip.WithZone("").String()
			}
		}
		next.ServeHTTP(w, r.WithContext(store.WithClient(r.Context(), c)))
	})
}

func clip(v string, n int) string {
	v = strings.ReplaceAll(strings.ToValidUTF8(v, "?"), "\x00", "")
	if len(v) > n {
		v = strings.ToValidUTF8(v[:n], "")
	}
	return v
}
