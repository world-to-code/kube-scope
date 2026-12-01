-- 관리기의 DB 권한. 권한은 읽기만 하고, 확인한 상태만 쓴다. 로그인, 비밀번호, 감사 기록과 수집한 자료는 읽지 못한다.
grant select on access_unit, access_user, access_group, access_member, access_grant to kubescope_binder;
grant select, insert, delete on cluster_binding to kubescope_binder;
grant select, insert, update on binder_status to kubescope_binder;
