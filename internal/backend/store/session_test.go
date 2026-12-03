package store

import (
	"errors"
	"testing"
	"time"
)

func TestSession(t *testing.T) {
	s, ctx := open(t)
	now := time.Now()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	live := Session{Issuer: "https://idp", Subject: "s1", Username: "kim", Groups: []string{"admins"}, ExpiresAt: now.Add(time.Hour)}
	must(s.CreateSession(ctx, []byte("old"), Session{Subject: "s0", ExpiresAt: now.Add(-time.Minute)}))
	if _, err := s.GetSession(ctx, []byte("old"), now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("끝난 세션이 유효하다: %v", err)
	}
	must(s.CreateSession(ctx, []byte("live"), live))
	var n int
	must(s.pool.QueryRow(ctx, `select count(*) from auth_session`).Scan(&n))
	if n != 1 {
		t.Fatalf("끝난 세션이 남았다: %d", n)
	}
	got, err := s.GetSession(ctx, []byte("live"), now)
	must(err)
	if got.Username != "kim" || got.Subject != "s1" || len(got.Groups) != 1 || got.Groups[0] != "admins" {
		t.Fatalf("세션이 다르다: %+v", got)
	}
	if _, err := s.GetSession(ctx, []byte("live"), now.Add(2*time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("시간이 지난 세션이 유효하다: %v", err)
	}
	must(s.DeleteSession(ctx, []byte("live")))
	if _, err := s.GetSession(ctx, []byte("live"), now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("지운 세션이 유효하다: %v", err)
	}
}

// 관리 화면의 '접속 중', 강제 로그아웃, 사용 중지가 세션을 끝내는 것.
func TestSessionActivity(t *testing.T) {
	s, ctx := open(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	const idp = "https://idp"
	if _, err := s.EnsureRoot(ctx, idp, "boss"); err != nil {
		t.Fatal(err)
	}
	boss, err := s.ActorFor(ctx, idp, "boss")
	must(err)
	var unit string
	must(s.pool.QueryRow(ctx, `select unit_id::text from access_user where id = $1`, boss.ID).Scan(&unit))
	dev, err := s.CreateUser(ctx, boss, unit, "dev")
	must(err)
	_, err = s.pool.Exec(ctx, `insert into access_identity (issuer, subject, user_id) values ($1, 'dev-sub', $2)`, idp, dev)
	must(err)

	now := time.Now()
	for _, h := range []string{"d1", "d2"} {
		must(s.CreateSession(ctx, []byte(h), Session{Issuer: idp, Subject: "dev-sub", Username: "dev", ExpiresAt: now.Add(time.Hour)}))
	}
	must(s.CreateSession(ctx, []byte("b1"), Session{Issuer: idp, Subject: "boss", Username: "boss", ExpiresAt: now.Add(time.Hour)}))
	seen := now.Add(5 * time.Minute)
	must(s.TouchSession(ctx, []byte("d1"), seen))
	must(s.TouchSession(ctx, []byte("d1"), seen.Add(30*time.Second))) // 1분 안: 쓰지 않는다

	act, err := s.Activity(ctx, false)
	must(err)
	if a := act[dev]; a.Sessions != 2 || !a.SeenAt.Equal(seen.Truncate(time.Microsecond)) {
		t.Fatalf("dev 활동: %+v (want 2, %v)", a, seen)
	}
	if local, err := s.Activity(ctx, true); err != nil || len(local) != 0 {
		t.Fatalf("자체 로그인 세션이 아닌데 셌다: %v %v", local, err)
	}

	must(s.RevokeSessions(ctx, boss, dev))
	act, err = s.Activity(ctx, false)
	must(err)
	if _, ok := act[dev]; ok || act[boss.ID].Sessions != 1 {
		t.Fatalf("강제 로그아웃 뒤: %+v", act)
	}

	must(s.CreateSession(ctx, []byte("d3"), Session{Issuer: idp, Subject: "dev-sub", Username: "dev", ExpiresAt: now.Add(time.Hour)}))
	must(s.SetUserDisabled(ctx, boss, dev, true))
	if _, err := s.GetSession(ctx, []byte("d3"), now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("사용 중지한 사용자의 세션이 남았다: %v", err)
	}
	devActor := Actor{ID: dev, Name: "dev"}
	if err := s.RevokeSessions(ctx, devActor, boss.ID); err == nil {
		t.Fatal("권한 없는 사람이 다른 사람을 로그아웃시켰다")
	}
	got, err := s.Audit(ctx, AuditFilter{Limit: 20})
	must(err)
	found := false
	for _, e := range got {
		found = found || e.Action == "user.logout" && e.Outcome == "allowed"
	}
	if !found {
		t.Errorf("강제 로그아웃이 감사 기록에 없다: %+v", got)
	}
}

// 감사 기록의 사람: 로그인과 작업이 같은 사용자 ID 로 이어지고, 표시 이름을 바꿔도 로그인 아이디와 지금 이름으로 찾을 수 있다 (12-03).
func TestAuditActorIdentity(t *testing.T) {
	s, ctx := open(t)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	const idp = "https://idp"
	if _, err := s.EnsureRoot(ctx, idp, "boss"); err != nil {
		t.Fatal(err)
	}
	boss, err := s.ActorFor(ctx, idp, "boss")
	must(err)
	var unit string
	must(s.pool.QueryRow(ctx, `select unit_id::text from access_user where id = $1`, boss.ID).Scan(&unit))
	dev, err := s.CreateUser(ctx, boss, unit, "test")
	must(err)
	_, err = s.pool.Exec(ctx, `insert into access_password (user_id, login, hash) values ($1, 'test', 'x')`, dev)
	must(err)
	// 이 열이 생기기 전의 자체 로그인 기록 모양
	_, err = s.pool.Exec(ctx, `insert into audit_log (actor_id, actor, action, target, outcome) values ('login:' || $1, 'test', 'login', '', 'allowed')`, dev)
	must(err)

	login := Session{Issuer: LocalIssuer, Subject: dev, Username: "test"}
	must(s.AuditLogin(ctx, login, "login", true))
	must(s.RenameUser(ctx, boss, dev, "tttt"))
	who, err := s.ActorFor(ctx, LocalIssuer, dev)
	must(err)
	if who != (Actor{ID: dev, Name: "tttt", Login: "test"}) {
		t.Fatalf("ActorFor: %+v", who)
	}
	must(s.AuditConfigRead(ctx, who, "ns", "cm", "k", ""))
	must(s.AuditLogin(ctx, login, "logout", true))

	got, err := s.Audit(ctx, AuditFilter{Actor: dev, Limit: 10})
	must(err)
	type row struct{ action, id, name, login, now string }
	var rows []row
	for _, e := range got {
		rows = append(rows, row{e.Action, e.ActorID, e.Actor, e.ActorLogin, e.ActorNow})
	}
	want := []row{
		{"logout", dev, "tttt", "test", "tttt"},
		{"configmap.value.view", dev, "tttt", "test", "tttt"},
		{"login", dev, "test", "test", "tttt"},
		{"login", "login:" + dev, "test", "", "tttt"},
	}
	if len(rows) != len(want) {
		t.Fatalf("한 사람의 기록: %+v", rows)
	}
	for i := range want {
		if rows[i] != want[i] {
			t.Errorf("%d: %+v, want %+v", i, rows[i], want[i])
		}
	}
	if found, err := s.Audit(ctx, AuditFilter{Query: "test", Type: "config", Limit: 10}); err != nil || len(found) != 1 {
		t.Errorf("로그인 아이디로 찾기: %v %v", found, err)
	}
}
