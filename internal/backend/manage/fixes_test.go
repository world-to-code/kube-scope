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

	"github.com/world-to-code/kube-scope/internal/backend/access"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// 필드 이름이 메서드 Fixes 와 겹치지 않게 다른 이름으로 품는다
type fixesAPI = Fixes

type fakeFixes struct {
	fixesAPI
	saved []store.FixIncoming
}

func (f *fakeFixes) HookFor(ctx context.Context, token string, now time.Time) (store.Hook, error) {
	return (&fakeChannels{}).HookFor(ctx, token, now)
}

func (f *fakeFixes) SaveFix(_ context.Context, h store.Hook, in store.FixIncoming) error {
	if h.Channel != "" {
		return access.ErrDenied
	}
	if err := in.Clean(); err != nil {
		return err
	}
	f.saved = append(f.saved, in)
	return nil
}

func TestFixHook(t *testing.T) {
	f := &fakeFixes{}
	mux := http.NewServeMux()
	New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil))).FixRoutes(mux, f)
	call := func(token, body string) int {
		r := httptest.NewRequest(http.MethodPost, "/hooks/fixes", strings.NewReader(body))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w.Code
	}
	ok := `{"id":"f3a9c1aa00bb","state":"ready","kind":"config","place":"200.5","diff":"+a","targets":[{"kind":"StatefulSet","namespace":"demo","name":"loki"}]}`
	if c := call("", ok); c != http.StatusUnauthorized {
		t.Errorf("토큰 없이: %d", c)
	}
	if c := call("ksh_bound", ok); c != http.StatusForbidden {
		t.Errorf("채널에 묶인 토큰: %d", c)
	}
	if c := call("ksh_free", `{"id":"f3a9c1aa00bb","state":"ready","kind":"config","extra":1}`); c != http.StatusBadRequest {
		t.Errorf("모르는 필드: %d", c)
	}
	if c := call("ksh_free", `{"id":"nothex","state":"ready","kind":"config"}`); c != http.StatusBadRequest {
		t.Errorf("틀린 id: %d", c)
	}
	if c := call("ksh_free", strings.Repeat("x", fixHookBodyMax+10)); c != http.StatusRequestEntityTooLarge {
		t.Errorf("너무 큰 본문: %d", c)
	}
	if c := call("ksh_free", ok); c != http.StatusOK || len(f.saved) != 1 || f.saved[0].Place != "200.5" {
		t.Errorf("넣기: %d %+v", c, f.saved)
	}
}
