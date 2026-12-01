-- live 의 DB 권한. 로그인과 권한은 읽기만, 감사 기록은 쓰기만 한다. 비밀번호 해시는 읽지 못한다.
grant select (id_hash, issuer, subject, username, groups, expires_at) on auth_session to kubescope_live;
grant select (cluster_id, uid, owner_uid, owner_group, owner_kind, owner_name) on resource_owner to kubescope_live;
grant select on access_unit, access_user, access_group, access_member, access_grant, access_identity to kubescope_live;
grant select (user_id) on access_password to kubescope_live;
grant insert (actor_id, actor, action, target, outcome, detail, names, client, reason) on audit_log to kubescope_live;
