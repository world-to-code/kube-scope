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
	got, err = chatops([]byte(`{"title":"답","text":"원인","reply_to":12,"key":"ks-12-1"}`))
	if err != nil || got[0].Kind != "answer" || got[0].ReplyTo != 12 || got[0].Fingerprint != "ks-12-1" {
		t.Fatalf("답: %+v %v", got, err)
	}
	for _, bad := range []string{`{"text":"제목 없음"}`, `{"title":"x","kind":"question"}`, `{"title":"x","extra":1}`, `{"title":"x","reply_to":-1}`} {
		if _, err := chatops([]byte(bad)); err == nil {
			t.Errorf("받았다: %s", bad)
		}
	}
}

// 필드 이름이 메서드 Channels 와 겹치지 않게 다른 이름으로 품는다
type channelsAPI = Channels

type fakeChannels struct {
	channelsAPI
	got  []store.Incoming
	took int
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

func (f *fakeChannels) TakeQuestions(_ context.Context, h store.Hook, _ int) ([]store.Question, error) {
	if h.Channel != "" {
		return nil, access.ErrDenied
	}
	f.took++
	if f.took == 1 {
		return nil, nil // 처음에는 없다가 다음 번에 생긴다
	}
	return []store.Question{{ID: 7, Thread: "7", Text: "왜 느려?", User: "u1"}}, nil
}

func (f *fakeChannels) AboutPod(_ context.Context, _ store.Actor, ns, pod string, _, _ time.Time, _ int) ([]store.PodMessage, error) {
	return []store.PodMessage{{Message: store.Message{ID: 1, Kind: "alert", Title: ns + "/" + pod}, Channel: "c1", ChannelName: "보안"}}, nil
}

func (f *fakeChannels) TakeActions(_ context.Context, _ store.Hook, _ int) ([]store.ActionRequest, error) {
	return nil, nil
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
	// 채널에 묶인 토큰은 답(reply_to)을 넣지 못하고 그 채널의 글이 된다
	if c := call("/hooks/messages", "ksh_bound", `{"title":"답","reply_to":7}`); c != http.StatusOK || f.got[2].ReplyTo != 0 || f.got[2].Channel != "c1" {
		t.Errorf("채널 토큰의 답: %d %+v", c, f.got[2])
	}
	if c := call("/hooks/messages", "ksh_free", `{"title":"답","reply_to":7,"key":"k"}`); c != http.StatusOK || f.got[3].ReplyTo != 7 {
		t.Errorf("답: %d %+v", c, f.got[3])
	}

	// 버튼·원래 글·고치기는 조건 토큰만. 채널 토큰이 보내면 버린다
	card := `{"title":"보고서","key":"171.2","update_only":true,"actions":[{"id":"act_restart","value":"p","label":"재시작"}],"origin":{"channel":"C1","ts":"171.2"}}`
	if c := call("/hooks/messages", "ksh_bound", card); c != http.StatusOK || f.got[4].Actions != nil || f.got[4].Origin != nil || f.got[4].UpdateOnly || f.got[4].Fingerprint != "" {
		t.Errorf("채널 토큰의 버튼: %d %+v", c, f.got[4])
	}
	if c := call("/hooks/messages", "ksh_free", card); c != http.StatusOK || len(f.got[5].Actions) != 1 || !f.got[5].UpdateOnly || f.got[5].Fingerprint != "171.2" {
		t.Errorf("버튼: %d %+v", c, f.got[5])
	}

	// 질문 가져가기: 기다리다가 생기면 준다. 채널 토큰은 못 가져간다
	get := func(token, query string) (int, string) {
		r := httptest.NewRequest(http.MethodGet, "/hooks/questions"+query, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	if c, b := get("ksh_free", "?wait=3"); c != http.StatusOK || !strings.Contains(b, `"text":"왜 느려?"`) || f.took != 2 {
		t.Errorf("질문: %d %s (%d번)", c, b, f.took)
	}
	if c, _ := get("ksh_bound", ""); c != http.StatusForbidden {
		t.Errorf("채널 토큰이 질문: %d", c)
	}
	if c, _ := get("ksh_free", "?wait=x"); c != http.StatusBadRequest {
		t.Errorf("잘못된 wait: %d", c)
	}
	if c, _ := get("nope", ""); c != http.StatusUnauthorized {
		t.Errorf("토큰 없이 질문: %d", c)
	}
}
