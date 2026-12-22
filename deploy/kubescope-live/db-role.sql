-- live 의 DB 권한. 로그인과 권한은 읽기만, 감사 기록은 쓰기만 한다. 비밀번호 해시는 읽지 못한다 (아이디와 사용자 ID 만).
grant select (id_hash, issuer, subject, username, groups, expires_at) on auth_session to kubescope_live;
grant select (cluster_id, uid, owner_uid, owner_group, owner_kind, owner_name) on resource_owner to kubescope_live;
grant select on access_unit, access_user, access_group, access_member, access_grant, access_identity to kubescope_live;
grant select (user_id, login) on access_password to kubescope_live;
-- 새 열은 백엔드가 시작할 때 만든다. 이 Job 이 먼저 돌아도 권한을 줄 수 있게 같은 문장을 둔다 (12-03).
alter table audit_log add column if not exists actor_login text not null default '';
grant insert (actor_id, actor, actor_login, action, target, outcome, detail, names, client, reason) on audit_log to kubescope_live;
-- 긴급 노드 셸 (12-23). 표는 백엔드가 만든다. 아직 없으면 건너뛰고, 백엔드가 표를 만들 때 같은 권한을 준다 (schema.sql).
do $$ begin
  if to_regclass('node_shell') is not null then
    grant select, insert on node_shell to kubescope_live;
    grant update (pod, pod_uid, closed_at) on node_shell to kubescope_live;
  end if;
end $$;
