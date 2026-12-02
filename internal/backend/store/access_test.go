package store

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

type accessWorld struct {
	*Store
	ctx             context.Context
	top, team, part string
	root, lead      Actor
}

func newAccessWorld(t *testing.T) (accessWorld, func(string, error) string) {
	t.Helper()
	s, ctx := open(t)
	must := func(id string, err error) string {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	w := accessWorld{Store: s, ctx: ctx}
	if err := s.pool.QueryRow(ctx, `insert into access_unit (name) values ('전체') returning id::text`).Scan(&w.top); err != nil {
		t.Fatal(err)
	}
	if err := s.pool.QueryRow(ctx, `insert into access_user (unit_id, name, root) values ($1, 'root', true) returning id::text`, w.top).Scan(&w.root.ID); err != nil {
		t.Fatal(err)
	}
	w.team = must(s.CreateUnit(ctx, w.root, w.top, "팀"))
	w.part = must(s.CreateUnit(ctx, w.root, w.team, "파트"))
	w.lead.ID = must(s.CreateUser(ctx, w.root, w.team, "lead"))
	for _, p := range []access.Permission{access.UserCreate, access.GroupCreate, access.GrantCreate, access.GrantRevoke, access.MemberAdd} {
		must(s.CreateGrant(ctx, w.root, access.Grant{User: w.lead.ID, Permission: p, Scope: access.Scope{Unit: w.team}, Delegable: true}))
	}
	return w, must
}

func (w accessWorld) count(t *testing.T, sql string, args ...any) int {
	t.Helper()
	var n int
	if err := w.pool.QueryRow(w.ctx, sql, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestAccessCascadeAndAudit(t *testing.T) {
	w, must := newAccessWorld(t)
	pods := access.Scope{Namespace: "shop", Resource: "pods", Name: "*"}
	source := must(w.CreateGrant(w.ctx, w.root, access.Grant{User: w.lead.ID, Permission: access.ResourceView, Scope: pods, Delegable: true, Expires: time.Now().Add(time.Hour)}))
	group := must(w.CreateGroup(w.ctx, w.lead, w.part, "개발"))
	dev := must(w.CreateUser(w.ctx, w.lead, w.part, "dev"))
	child := access.Grant{Group: group, Permission: access.ResourceView, Scope: pods, Expires: time.Now().Add(time.Minute)}
	must(w.CreateGrant(w.ctx, w.lead, child))
	must("", w.AddMember(w.ctx, w.lead, group, dev))

	can := func() bool {
		st, err := w.LoadAccess(w.ctx)
		must("", err)
		return st.Can(dev, access.ResourceView, access.Scope{Namespace: "shop", Resource: "pods", Name: "a"})
	}
	if !can() {
		t.Fatal("그룹으로 받은 권한이 적용되지 않았다")
	}
	must("", w.RevokeGrant(w.ctx, w.root, source))
	if can() || w.count(t, `select count(*) from access_grant where group_id = $1`, group) != 0 {
		t.Fatal("근거를 거뒀는데 나온 권한이 남았다")
	}
	if _, err := w.CreateGrant(w.ctx, w.lead, child); !errors.Is(err, access.ErrDenied) {
		t.Fatalf("근거가 없는데 줬다: %v", err)
	}
	if w.count(t, `select count(*) from audit_log where actor_id = $1 and action = 'grant.create' and outcome = 'denied' and target = $2 and reason = 'forbidden' and names->$2->>'name' = '개발'`, w.lead.ID, group) != 1 {
		t.Error("거부한 시도가 기록되지 않았다")
	}
	if w.count(t, `select count(*) from audit_log where target = $1 and action = 'grant.revoke' and outcome = 'allowed' and detail->>'derived' = '1' and detail->'grants'->0->>'permission' = 'resource.view' and names->$2->>'name' = 'lead'`, source, w.lead.ID) != 1 {
		t.Error("거둔 일이 기록되지 않았다")
	}
}

// 이상한 값도 오류 없이 거부하고 기록한다.
func TestAccessBadInput(t *testing.T) {
	w, _ := newAccessWorld(t)
	bad := "x\x00\xff" + strings.Repeat("가", 500)
	before := w.count(t, `select count(*) from audit_log where outcome = 'denied'`)
	_, err1 := w.CreateUser(w.ctx, w.lead, bad, bad)
	_, err2 := w.CreateUser(w.ctx, w.lead, w.team, "kim​")
	_, err3 := w.CreateGrant(w.ctx, w.lead, access.Grant{User: bad, Permission: access.Permission(bad), Scope: access.Scope{Namespace: bad}})
	_, err4 := w.CreateUser(w.ctx, w.lead, w.top, "위 영역")
	for i, c := range []struct{ got, want error }{
		{err1, access.ErrNotFound}, {err2, access.ErrInvalid}, {err3, access.ErrNotFound}, {err4, access.ErrNotFound},
		{w.RenameUser(w.ctx, w.root, w.lead.ID, " "), access.ErrInvalid},
		{w.RevokeGrant(w.ctx, w.lead, bad), access.ErrNotFound},
		{w.SetUserDisabled(w.ctx, w.root, w.root.ID, true), access.ErrDenied},
	} {
		if !errors.Is(c.got, c.want) {
			t.Errorf("%d: %v, 기대 %v", i, c.got, c.want)
		}
	}
	if n := w.count(t, `select count(*) from audit_log where outcome = 'denied'`) - before; n != 7 {
		t.Errorf("거부 기록 %d개, 기대 7", n)
	}
}

// 감사 기록을 남기지 못하면 변경도 하지 않는다.
func TestAccessNeedsAudit(t *testing.T) {
	w, _ := newAccessWorld(t)
	if _, err := w.pool.Exec(w.ctx, `alter table audit_log add constraint broken check (action <> 'user.create') not valid`); err != nil {
		t.Fatal(err)
	}
	before := w.count(t, `select count(*) from access_user`)
	if _, err := w.CreateUser(w.ctx, w.lead, w.team, "kim"); err == nil {
		t.Fatal("기록하지 못했는데 성공했다")
	}
	if w.count(t, `select count(*) from access_user`) != before {
		t.Fatal("기록하지 못했는데 사용자가 만들어졌다")
	}
}

// 권한을 거두는 일과 나눠 주는 일이 겹쳐도, 거둔 권한에서 나온 권한이 남지 않는다.
func TestAccessConcurrent(t *testing.T) {
	w, must := newAccessWorld(t)
	dev := must(w.CreateUser(w.ctx, w.lead, w.part, "dev"))
	pods := access.Scope{Namespace: "shop", Resource: "pods", Name: "*"}
	for range 10 {
		source := must(w.CreateGrant(w.ctx, w.root, access.Grant{User: w.lead.ID, Permission: access.ResourceView, Scope: pods, Delegable: true}))
		var wg sync.WaitGroup
		for range 4 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, err := w.CreateGrant(w.ctx, w.lead, access.Grant{User: dev, Permission: access.ResourceView, Scope: pods})
				if err != nil && !errors.Is(err, access.ErrDenied) {
					t.Errorf("예상 밖의 오류: %v", err)
				}
			}()
		}
		if err := w.RevokeGrant(w.ctx, w.root, source); err != nil {
			t.Error(err)
		}
		wg.Wait()
		if n := w.count(t, `select count(*) from access_grant where user_id = $1`, dev); n != 0 {
			t.Fatalf("거둔 권한에서 나온 권한이 %d개 남았다", n)
		}
	}
}

func TestEnsureRootOnce(t *testing.T) {
	s, ctx := open(t)
	for i, c := range []struct {
		subject string
		made    bool
	}{{"first", true}, {"first", false}, {"second", false}} {
		made, err := s.EnsureRoot(ctx, "https://idp", c.subject)
		if err != nil || made != c.made {
			t.Fatalf("%d: %v %v", i, made, err)
		}
	}
	a, err := s.ActorFor(ctx, "https://idp", "first")
	if err != nil {
		t.Fatal(err)
	}
	st, err := s.LoadAccess(ctx)
	if err != nil || !st.Root(a.ID) {
		t.Fatalf("첫 root 가 아니다: %v", err)
	}
	for _, c := range [][2]string{{"https://idp", "second"}, {"https://other", "first"}} {
		if _, err := s.ActorFor(ctx, c[0], c[1]); !errors.Is(err, ErrNotFound) {
			t.Errorf("%v 가 연결됐다: %v", c, err)
		}
	}
	if _, err := s.pool.Exec(ctx, `update access_user set disabled = true`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ActorFor(ctx, "https://idp", "first"); !errors.Is(err, ErrNotFound) {
		t.Errorf("사용 중지된 사용자가 들어왔다: %v", err)
	}
	got, err := s.Audit(ctx, AuditFilter{Limit: 10})
	if err != nil || len(got) != 1 || got[0].Action != "root.bootstrap" {
		t.Fatalf("감사 기록: %+v %v", got, err)
	}
}

// CreateGrant 는 권한 하나를 준다.
func (s *Store) CreateGrant(ctx context.Context, who Actor, g access.Grant) (string, error) {
	ids, err := s.CreateGrants(ctx, who, []access.Grant{g})
	if err != nil {
		return "", err
	}
	return ids[0], nil
}

// 예전 cluster.* 권한은 스키마를 적용할 때 지워지고, 지운 것은 감사 기록에 남는다 (2026-12-03).
func TestMigrateRemovesLegacyClusterGrants(t *testing.T) {
	w, _ := newAccessWorld(t)
	var legacy, kept string
	if err := w.pool.QueryRow(w.ctx, `insert into access_grant (user_id, permission, namespace) values ($1, 'cluster.pods.logs', 'demo') returning id::text`, w.root.ID).Scan(&legacy); err != nil {
		t.Fatal(err)
	}
	if err := w.pool.QueryRow(w.ctx, `insert into access_grant (user_id, permission, namespace) values ($1, 'pod.logs', 'demo') returning id::text`, w.lead.ID).Scan(&kept); err != nil {
		t.Fatal(err)
	}
	if err := w.Migrate(w.ctx); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := w.pool.QueryRow(w.ctx, `select count(*) from access_grant where permission like 'cluster.%'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("예전 권한이 남음: %d %v", n, err)
	}
	if err := w.pool.QueryRow(w.ctx, `select count(*) from access_grant where id = $1`, kept).Scan(&n); err != nil || n != 1 {
		t.Fatalf("다른 권한까지 지움: %d %v", n, err)
	}
	var action, perm string
	if err := w.pool.QueryRow(w.ctx, `select action, detail->>'permission' from audit_log where target = $1 and actor_id = 'system'`, legacy).Scan(&action, &perm); err != nil || action != "grant.revoke" || perm != "cluster.pods.logs" {
		t.Fatalf("감사 기록: %q %q %v", action, perm, err)
	}
	// 다시 적용해도 기록이 늘지 않는다
	if err := w.Migrate(w.ctx); err != nil {
		t.Fatal(err)
	}
	if err := w.pool.QueryRow(w.ctx, `select count(*) from audit_log where actor_id = 'system'`).Scan(&n); err != nil || n != 1 {
		t.Fatalf("감사 기록 수: %d %v", n, err)
	}
}

// 기다리는 요청 수는 만료 전이고 결정하지 않은 것만 센다 (알림 메트릭).
func TestPendingRequests(t *testing.T) {
	w, _ := newAccessWorld(t)
	for _, row := range []struct {
		status string
		age    string
	}{{"pending", "1 minute"}, {"pending", "2 hours"}, {"pending", "25 hours"}, {"approved", "1 minute"}, {"rejected", "1 minute"}} {
		if _, err := w.pool.Exec(w.ctx, `insert into access_request (user_id, permission, namespace, api_group, resource, name, minutes, reason, status, created_at)
values ($1, 'pod.logs', 'demo', '', 'pods', '', 60, '시험', $2, now() - $3::interval)`, w.lead.ID, row.status, row.age); err != nil {
			t.Fatal(err)
		}
	}
	n, err := w.PendingRequests(w.ctx)
	if err != nil || n != 2 {
		t.Fatalf("기다리는 요청: %d %v", n, err)
	}
}
