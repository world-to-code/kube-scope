package store

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// 질문방과 챗봇 질문 토큰 (12-04): 챗봇은 묻는 사람의 권한을 넘지 않는다.
func TestRooms(t *testing.T) {
	s, ctx := open(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	const idp = "https://idp"
	_, err := s.EnsureRoot(ctx, idp, "boss")
	must(err)
	boss, err := s.ActorFor(ctx, idp, "boss")
	must(err)
	var unit string
	must(s.pool.QueryRow(ctx, `select unit_id::text from access_user where id = $1`, boss.ID).Scan(&unit))
	devID, err := s.CreateUser(ctx, boss, unit, "dev")
	must(err)
	otherID, err := s.CreateUser(ctx, boss, unit, "other")
	must(err)
	dev, other := Actor{ID: devID, Name: "dev"}, Actor{ID: otherID, Name: "other"}

	// demo 의 Deployment → ReplicaSet → Pod
	t0 := time.Now().Add(-time.Hour)
	pod := obs("11111111-2222-3333-4444-555555555555", "1", normalizer.EventTypeCreated, t0)
	pod.OwnerReferences = []normalizer.OwnerRef{{Kind: "ReplicaSet", Name: "web-1", UID: "rs-1", Controller: true}}
	rs := obs("rs-1", "1", normalizer.EventTypeCreated, t0)
	rs.Kind, rs.Name = "ReplicaSet", "web-1"
	rs.OwnerReferences = []normalizer.OwnerRef{{Kind: "Deployment", Name: "web", UID: "d-1", Controller: true}}
	dep := obs("d-1", "1", normalizer.EventTypeCreated, t0)
	dep.Kind, dep.Name, dep.OwnerReferences = "Deployment", "web", nil
	_, err = s.Write(ctx, nil, []normalizer.ResourceObservation{pod, rs, dep})
	must(err)

	// 권한이 없으면 묻지 못한다
	if _, err := s.Room(ctx, dev, RoomTarget{UID: "d-1", Kind: "Deployment", Namespace: "demo", Name: "web"}); !errors.Is(err, access.ErrDenied) {
		t.Fatalf("묻기 권한 없이 방을 만들었다: %v", err)
	}
	for _, g := range []access.Grant{
		{User: devID, Permission: access.ChannelAsk, Scope: access.Scope{Unit: unit}},
		{User: devID, Permission: access.ResourceView, Scope: access.Scope{Namespace: "demo", Group: access.Any, Resource: access.Any, Name: access.Any}},
		{User: devID, Permission: access.ResourceEvents, Scope: access.Scope{Namespace: "demo", Group: access.Any, Resource: access.Any, Name: access.Any}},
		{User: otherID, Permission: access.ChannelAsk, Scope: access.Scope{Unit: unit}},
	} {
		_, err := s.CreateGrant(ctx, boss, g)
		must(err)
	}
	st, err := s.LoadAccess(ctx)
	must(err)
	devScope, err := NewAccessScope(st, devID)
	must(err)

	// 맨 위의 보이는 소유자로 방을 정한다
	target, err := s.RoomFor(WithScope(ctx, devScope), "default", "11111111-2222-3333-4444-555555555555")
	must(err)
	if target != (RoomTarget{UID: "d-1", Kind: "Deployment", Namespace: "demo", Name: "web"}) {
		t.Fatalf("방 대상: %+v", target)
	}
	// 볼 수 없는 리소스로는 방을 만들 수 없다
	otherScope, err := NewAccessScope(st, otherID)
	must(err)
	if _, err := s.RoomFor(WithScope(ctx, otherScope), "default", "11111111-2222-3333-4444-555555555555"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("볼 수 없는 리소스: %v", err)
	}
	room, err := s.Room(ctx, dev, target)
	must(err)
	again, err := s.Room(ctx, dev, target)
	must(err)
	if again != room {
		t.Fatalf("같은 그래프인데 방이 또 생겼다: %s %s", room, again)
	}
	// 다른 사람은 같은 그래프여도 자기 방을 받고, 남의 방은 없는 것과 같다
	theirs, err := s.Room(ctx, other, target)
	must(err)
	if theirs == room {
		t.Fatal("남의 방을 같이 쓴다")
	}
	if _, err := s.Messages(ctx, other, room, 0, 10, false); !errors.Is(err, access.ErrNotFound) {
		t.Fatalf("남의 방 기록: %v", err)
	}
	if _, err := s.Ask(ctx, other, room, "", "남의 방에 묻기", nil); !errors.Is(err, access.ErrNotFound) {
		t.Fatalf("남의 방에 물었다: %v", err)
	}
	if err := s.UpdateChannel(ctx, dev, room, "x", "", nil); err == nil {
		t.Fatal("질문방을 고쳤다")
	}
	chans, err := s.Channels(ctx, dev)
	must(err)
	i := slices.IndexFunc(chans, func(c Channel) bool { return c.ID == room })
	if i < 0 || chans[i].Room == nil || chans[i].Room.Name != "web" || !chans[i].CanAsk || chans[i].CanManage {
		t.Fatalf("목록의 질문방: %+v", chans)
	}
	if chans, _ := s.Channels(ctx, other); slices.ContainsFunc(chans, func(c Channel) bool { return c.ID == room }) {
		t.Fatal("남의 질문방이 목록에 보인다")
	}

	// 질문을 가져가면 방의 네임스페이스가 붙는다
	q, err := s.Ask(ctx, dev, room, "", "왜 느려?", &About{UID: "11111111-2222-3333-4444-555555555555", Kind: "Pod", Namespace: "demo", Name: "web-p1"})
	must(err)
	h := Hook{ID: "h"}
	got, err := s.TakeQuestions(ctx, h, 20)
	must(err)
	j := slices.IndexFunc(got, func(x Question) bool { return x.ID == q })
	if j < 0 || got[j].Namespace != "demo" || got[j].User != devID {
		t.Fatalf("가져간 질문: %+v", got)
	}

	// 질문 토큰: 묻는 사람의 이름, 네임스페이스 제한, 토큰 목록에 없음, 만료
	now := time.Now()
	tok, err := s.QuestionToken(ctx, devID, "demo", q, now)
	must(err)
	a, err := s.TokenActor(ctx, tok, now)
	must(err)
	if a.ID != devID || a.Namespace != "demo" || a.Login == "" || a.Login[:8] != "chatbot:" {
		t.Fatalf("질문 토큰 주인: %+v", a)
	}
	if list, _ := s.Tokens(ctx, dev, devID); len(list) != 0 {
		t.Fatalf("질문 토큰이 목록에 보인다: %+v", list)
	}
	if _, err := s.TokenActor(ctx, tok, now.Add(QuestionTokenTTL+time.Second)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("만료된 질문 토큰: %v", err)
	}
	if _, err := s.PurgeChannels(ctx, now.Add(QuestionTokenTTL+time.Minute)); err != nil {
		t.Fatal(err)
	}
	var left int
	must(s.pool.QueryRow(ctx, `select count(*) from api_token where question is not null`).Scan(&left))
	if left != 0 {
		t.Fatalf("만료된 질문 토큰이 남았다: %d", left)
	}

	// 네임스페이스 범위: 그 안만, 클러스터 범위는 안 보인다
	only, err := NamespaceScope("demo")
	must(err)
	sc := Intersect(devScope, only)
	if !sc.Sees(View, "Pod", "demo", "x") || sc.Sees(View, "Pod", "other", "x") || sc.Sees(View, "Node", "", "n1") {
		t.Fatal("네임스페이스 범위가 틀렸다")
	}
	// 챗봇이 다른 도구에서 지킬 범위: 볼 수 있는 곳만, 로그 권한이 없으면 로그는 없다
	as := NewAgentScope(devScope, []string{"demo", "kube-system", ""}, "")
	if !slices.Equal(as.Namespaces, []string{"demo"}) || len(as.Logs) != 0 || as.Cluster {
		t.Fatalf("챗봇 범위: %+v", as)
	}
	if as := NewAgentScope(devScope, []string{"demo"}, "other"); len(as.Namespaces) != 0 {
		t.Fatalf("질문방 밖의 네임스페이스: %+v", as)
	}
	bossScope, err := NewAccessScope(st, boss.ID)
	must(err)
	if as := NewAgentScope(bossScope, []string{"demo", "kube-system"}, "demo"); !slices.Equal(as.Namespaces, []string{"demo"}) || !slices.Equal(as.Logs, []string{"demo"}) || as.Cluster {
		t.Fatalf("최고 관리자의 질문방 범위: %+v", as)
	}

	// 주인은 질문방을 지운다
	must(s.DeleteChannel(ctx, dev, room))
	if err := s.DeleteChannel(ctx, dev, theirs); !errors.Is(err, access.ErrNotFound) {
		t.Fatalf("남의 방을 지웠다: %v", err)
	}
}
