package manage

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

func TestAlertmanagerPayload(t *testing.T) {
	raw := `{"version":"4","status":"firing","alerts":[
	 {"status":"firing","labels":{"alertname":"DemoHighErrorRate","namespace":"demo","severity":"warning"},
	  "annotations":{"summary":"demo-app 오류율 높음","description":"5분 오류율 33%","runbook_url":"https://rb/x","secret_note":"버린다"},
	  "startsAt":"2026-12-03T10:00:00Z","endsAt":"0001-01-01T00:00:00Z","fingerprint":"abc"},
	 {"status":"resolved","labels":{"alertname":"NodeDown"},"annotations":{},"startsAt":"2026-12-03T09:00:00Z","endsAt":"2026-12-03T09:30:00Z","fingerprint":"def"}]}`
	got, err := alertmanager([]byte(raw))
	if err != nil || len(got) != 2 {
		t.Fatalf("%v %v", got, err)
	}
	a := got[0]
	if a.Title != "demo-app 오류율 높음" || a.Body != "5분 오류율 33%" || a.Severity != "warning" || a.Fingerprint != "abc" || a.EndsAt != nil || len(a.Links) != 1 {
		t.Errorf("발생: %+v", a)
	}
	if b := got[1]; b.Title != "NodeDown" || b.Status != "resolved" || b.EndsAt == nil {
		t.Errorf("해소: %+v", b)
	}
	for _, bad := range []string{`{}`, `{"alerts":[]}`, `{"alerts":[{"status":"x","fingerprint":"a"}]}`, `{"alerts":[{"status":"firing"}]}`, `nope`} {
		if _, err := alertmanager([]byte(bad)); err == nil {
			t.Errorf("받았다: %s", bad)
		}
	}
}

func TestChatopsPayload(t *testing.T) {
	got, err := chatops([]byte(`{"title":"조사 결과","text":"원인: 메모리 누수","labels":{"namespace":"demo"},"links":[{"label":"KubeScope","url":"https://ks/inspect/p1"}]}`))
	if err != nil || len(got) != 1 || got[0].Kind != "bot" || got[0].Source != "chatops" {
		t.Fatalf("%+v %v", got, err)
	}
	for _, bad := range []string{`{"text":"제목 없음"}`, `{"title":"x","kind":"question"}`, `{"title":"x","extra":1}`} {
		if _, err := chatops([]byte(bad)); err == nil {
			t.Errorf("받았다: %s", bad)
		}
	}
}

// 필드 이름이 메서드 Channels 와 겹치지 않게 다른 이름으로 품는다
type channelsAPI = Channels

type fakeChannels struct {
	channelsAPI
	got []store.Incoming
}

func (f *fakeChannels) HookFor(_ context.Context, token string, _ time.Time) (store.Hook, error) {
	switch token {
	case "ksh_free":
		return store.Hook{ID: "h1"}, nil
	case "ksh_bound":
		return store.Hook{ID: "h2", Channel: "c1"}, nil
	}
	return store.Hook{}, store.ErrNotFound
}

func (f *fakeChannels) Deliver(_ context.Context, items []store.Incoming) (int, error) {
	f.got = append(f.got, items...)
	return len(items), nil
}

func TestHookEndpoint(t *testing.T) {
	f := &fakeChannels{}
	mux := http.NewServeMux()
	New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil))).ChannelRoutes(mux, f)
	body := `{"alerts":[{"status":"firing","labels":{"alertname":"A"},"fingerprint":"x"}]}`
	call := func(path, token, body string) int {
		r := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w.Code
	}
	if c := call("/hooks/alertmanager", "", body); c != http.StatusUnauthorized {
		t.Errorf("토큰 없음: %d", c)
	}
	if c := call("/hooks/alertmanager", "kst_user", body); c != http.StatusUnauthorized {
		t.Errorf("사용자 토큰: %d", c)
	}
	if c := call("/hooks/alertmanager", "ksh_free", `{"alerts":[]}`); c != http.StatusBadRequest {
		t.Errorf("빈 알림: %d", c)
	}
	if c := call("/hooks/alertmanager", "ksh_free", body); c != http.StatusOK || f.got[0].Channel != "" {
		t.Errorf("조건 토큰: %d %+v", c, f.got)
	}
	if c := call("/hooks/messages", "ksh_bound", `{"title":"조사 결과","text":"원인"}`); c != http.StatusOK || f.got[1].Channel != "c1" || f.got[1].Source != "chatops" {
		t.Errorf("채널 토큰: %d %+v", c, f.got)
	}
	if c := call("/hooks/alertmanager", "ksh_free", strings.Repeat("x", hookBodyMax+10)); c != http.StatusRequestEntityTooLarge {
		t.Errorf("큰 본문: %d", c)
	}
}
