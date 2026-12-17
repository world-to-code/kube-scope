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
	// 마지막 답의 실행 내역 (감사 기록용). 답이 아닌 글에 붙은 것은 버린다.
	got, err = chatops([]byte(`{"title":"답","text":"원인","reply_to":12,"key":"ks-12-1","run":{"cost_usd":0.01,"llm_calls":2,"tools":[{"tool":"k8s__get_events","args":{"namespace":"demo"},"status":"ok","ms":5}]}}`))
	if err != nil || got[0].Run == nil || got[0].Run.LLMCalls != 2 || got[0].Run.Tools[0].Tool != "k8s__get_events" {
		t.Fatalf("실행 내역: %+v %v", got, err)
	}
	if got, err = chatops([]byte(`{"title":"x","run":{"llm_calls":1}}`)); err != nil || got[0].Run != nil {
		t.Fatalf("답이 아닌 글의 실행 내역: %+v %v", got, err)
	}
	// 챗봇 글의 스레드 답글: 위 글의 key 와 자기 key 가 함께 있어야 한다
	got, err = chatops([]byte(`{"title":"수정안","text":"검사 중","key":"171.5","parent":"171.2"}`))
	if err != nil || got[0].Kind != "bot" || got[0].Parent != "171.2" || got[0].Fingerprint != "171.5" {
		t.Fatalf("스레드 답글: %+v %v", got, err)
	}
	for _, bad := range []string{`{"text":"제목 없음"}`, `{"title":"x","kind":"question"}`, `{"title":"x","extra":1}`, `{"title":"x","reply_to":-1}`, `{"title":"x","reply_to":3,"run":"문자열"}`,
		`{"title":"x","parent":"171.2"}`, `{"title":"x","key":"1","parent":"171.2","update_only":true}`, `{"title":"x","key":"1","parent":"171.2","reply_to":3}`} {
		if _, err := chatops([]byte(bad)); err == nil {
			t.Errorf("받았다: %s", bad)
		}
	}
}

// 필드 이름이 메서드 Channels 와 겹치지 않게 다른 이름으로 품는다
type channelsAPI = Channels

type fakeChannels struct {
	channelsAPI
	got    []store.Incoming
	took   int
	roomNS string
	tokens []string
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
	return []store.Question{{ID: 7, Thread: "7", Text: "왜 느려?", User: "u1", Namespace: f.roomNS}}, nil
}

func (f *fakeChannels) NamespaceNames(context.Context, string) ([]string, error) {
	return []string{"demo", "shop"}, nil
}

func (f *fakeChannels) QuestionToken(_ context.Context, user, namespace string, q int64, _ time.Time) (string, error) {
	f.tokens = append(f.tokens, user+"/"+namespace)
	return "kst_q", nil
}

// fakeScopes 는 demo 의 워크로드와 이벤트만 보는 사람이다 (로그 권한 없음).
type fakeScopes struct{}

func (fakeScopes) ScopeFor(_ context.Context, _, namespace string) (*store.Scope, error) {
	var grants []store.Grant
	for _, k := range []string{"Pod", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob", "Service", "ConfigMap"} {
		grants = append(grants, store.Grant{Kind: k, Resource: strings.ToLower(k) + "s", Namespaces: []string{"demo"}})
	}
	grants = append(grants, store.Grant{Resource: "events", Namespaces: []string{"demo"}})
	sc, err := store.NewScope(grants)
	if err != nil || namespace == "" {
		return sc, err
	}
	only, err := store.NamespaceScope(namespace)
	return store.Intersect(sc, only), err
}

func (f *fakeChannels) AboutPod(_ context.Context, _ store.Actor, ns, pod string, _, _ time.Time, _ int) ([]store.PodMessage, error) {
	return []store.PodMessage{{Message: store.Message{ID: 1, Kind: "alert", Title: ns + "/" + pod}, Channel: "c1", ChannelName: "보안"}}, nil
}

func (f *fakeChannels) Proposals(_ context.Context, _ store.Actor, cluster string, _ time.Time, _ int) ([]store.Proposal, error) {
	return []store.Proposal{{ID: "e3d669c0ab85", PodMessage: store.PodMessage{Message: store.Message{ID: 2, Kind: "bot", Title: cluster}}, Applied: []store.ProposalObject{}}}, nil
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
	// 범위를 정할 수 없으면 토큰 없이 빈 범위만: 챗봇은 아무것도 조회하지 않는다
	if c, b := get("ksh_free", "?wait=3"); c != http.StatusOK || !strings.Contains(b, `"text":"왜 느려?"`) || f.took != 2 ||
		strings.Contains(b, `"token"`) || !strings.Contains(b, `"scope":{"namespaces":[],"logs":[],"metrics":[],"cluster":false}`) {
		t.Errorf("질문: %d %s (%d번)", c, b, f.took)
	}
	// 묻는 사람의 범위로: 볼 수 있는 네임스페이스만, 로그 권한이 없으면 로그는 비고, 질문방이면 그 네임스페이스만
	scoped := http.NewServeMux()
	srv := New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil)))
	srv.Scopes = fakeScopes{}
	srv.ChannelRoutes(scoped, f)
	ask := func() string {
		r := httptest.NewRequest(http.MethodGet, "/hooks/questions", nil)
		r.Header.Set("Authorization", "Bearer ksh_free")
		w := httptest.NewRecorder()
		scoped.ServeHTTP(w, r)
		return w.Body.String()
	}
	if b := ask(); !strings.Contains(b, `"token":"kst_q"`) || !strings.Contains(b, `"scope":{"namespaces":["demo"],"logs":[],"metrics":[],"cluster":false}`) {
		t.Errorf("묻는 사람의 범위: %s", b)
	}
	f.roomNS = "shop"
	if b := ask(); !strings.Contains(b, `"namespace":"shop"`) || !strings.Contains(b, `"scope":{"namespaces":[],"logs":[],"metrics":[],"cluster":false,"limit":"shop"}`) {
		t.Errorf("질문방 밖: %s", b)
	}
	if len(f.tokens) != 2 || f.tokens[1] != "u1/shop" {
		t.Errorf("질문 토큰: %v", f.tokens)
	}
	f.roomNS = ""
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

type botChannels struct {
	channelsAPI
	bot store.BotState
	err error
}

func (b botChannels) Channels(context.Context, store.Actor) ([]store.Channel, error) { return nil, nil }
func (b botChannels) BotState(context.Context) (store.BotState, error)               { return b.bot, b.err }

// 채널 목록은 챗봇 연결 상태를 함께 준다. 상태를 읽지 못해도 채널은 보인다.
func TestChannelsWithBotState(t *testing.T) {
	s := New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil)))
	r := httptest.NewRequest(http.MethodGet, "/api/v1/channels", nil)
	out, err := s.channels(botChannels{bot: store.BotState{Configured: true, Online: true}})(r, store.Actor{})
	m, _ := out.(map[string]any)
	if err != nil || m["bot"] != (store.BotState{Configured: true, Online: true}) || m["items"] == nil {
		t.Fatalf("상태: %v %v", out, err)
	}
	out, err = s.channels(botChannels{err: io.ErrUnexpectedEOF})(r, store.Actor{})
	m, _ = out.(map[string]any)
	if _, has := m["bot"]; err != nil || has {
		t.Fatalf("상태를 못 읽으면 bot 없이: %v %v", out, err)
	}
}
