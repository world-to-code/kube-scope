package manage

import (
	"context"
	"io"
	"log/slog"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// scopedChannels 는 c1 이 demo 에 묶인 채널, c2 는 묶이지 않은 채널인 저장소다.
type scopedChannels struct {
	channelsAPI
	tokens []string
}

func (scopedChannels) NamespaceNames(context.Context, string) ([]string, error) {
	return []string{"aiops", "demo", "kube-system", "secret-ns"}, nil
}

func (scopedChannels) ChannelRoutesOf(_ context.Context, id string) ([]store.ChannelRoute, error) {
	if id == "c1" {
		return []store.ChannelRoute{{Source: store.AnySource, Matchers: []store.Matcher{{Label: "namespace", Op: "=", Value: "demo"}}}}, nil
	}
	return []store.ChannelRoute{{Source: store.AnySource, Matchers: []store.Matcher{{Label: "alertname", Op: "=", Value: "X"}}}}, nil
}

func (c *scopedChannels) QuestionToken(_ context.Context, user, namespace string, _ int64, _ time.Time) (string, error) {
	c.tokens = append(c.tokens, user+"/"+namespace)
	return "kst_q", nil
}

// opsScopes 는 demo, aiops, kube-system 을 보는 사람이다 (secret-ns 는 못 본다).
type opsScopes struct{}

func (opsScopes) ScopeFor(_ context.Context, _, namespace string) (*store.Scope, error) {
	var grants []store.Grant
	for _, k := range []string{"Pod", "Deployment", "ReplicaSet", "StatefulSet", "DaemonSet", "Job", "CronJob", "Service", "ConfigMap"} {
		grants = append(grants, store.Grant{Kind: k, Resource: strings.ToLower(k) + "s", Namespaces: []string{"demo", "aiops", "kube-system"}})
	}
	grants = append(grants, store.Grant{Resource: "events", Namespaces: []string{"demo", "aiops", "kube-system"}})
	sc, err := store.NewScope(grants)
	if err != nil || namespace == "" {
		return sc, err
	}
	only, err := store.NamespaceScope(namespace)
	return store.Intersect(sc, only), err
}

func TestChannelQuestionScope(t *testing.T) {
	s := New(nil, true, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.Scopes = opsScopes{}
	c := &scopedChannels{}
	ctx, who := context.Background(), store.Actor{ID: "u1", Name: "ops"}

	for _, tc := range []struct {
		channel, text string
		want          []string
	}{
		{"c1", "aiops ns 에 있는 파드들 뭐뭐있나 알려줘", []string{"aiops"}},
		{"c1", "AIOPS 랑 kube-system 은?", []string{"aiops", "kube-system"}},
		{"c1", "demo 의 demo-app 왜 느려?", nil}, // 채널 안, demo-app 은 네임스페이스가 아니다
		{"c1", "secret-ns 에 뭐 있어?", nil},     // 볼 수 없는 곳은 넓혀도 못 보므로 묻지 않는다
		{"c2", "aiops 에 뭐 있어?", nil},         // 묶이지 않은 채널
		{store.UnsortedChannel, "aiops 에 뭐 있어?", nil},
	} {
		if got := s.outsideOf(ctx, c, who, tc.channel, tc.text); !slices.Equal(got, tc.want) {
			t.Errorf("%s %q: %v", tc.channel, tc.text, got)
		}
	}

	// 위임: 묶인 채널은 그 네임스페이스만, 넓힌 질문과 묶이지 않은 채널은 내 권한 전체
	q := store.Question{ID: 1, Channel: "c1", User: "u1"}
	s.delegate(ctx, c, &q)
	if q.Token == "" || q.Scope.Limit != "demo" || !slices.Equal(q.Scope.Namespaces, []string{"demo"}) || q.Scope.Cluster {
		t.Errorf("채널 범위: %+v", q.Scope)
	}
	wide := store.Question{ID: 2, Channel: "c1", User: "u1", Wide: true}
	s.delegate(ctx, c, &wide)
	if wide.Scope.Limit != "" || !slices.Equal(wide.Scope.Namespaces, []string{"aiops", "demo", "kube-system"}) {
		t.Errorf("넓힌 질문: %+v", wide.Scope)
	}
	free := store.Question{ID: 3, Channel: "c2", User: "u1"}
	s.delegate(ctx, c, &free)
	if len(free.Scope.Namespaces) != 3 {
		t.Errorf("묶이지 않은 채널: %+v", free.Scope)
	}
	room := store.Question{ID: 4, Channel: "r1", User: "u1", Namespace: "aiops"}
	s.delegate(ctx, c, &room)
	if !slices.Equal(room.Scope.Namespaces, []string{"aiops"}) {
		t.Errorf("질문방: %+v", room.Scope)
	}
	if strings.Join(c.tokens, ",") != "u1/demo,u1/,u1/,u1/aiops" {
		t.Errorf("토큰의 제한: %v", c.tokens)
	}
}
