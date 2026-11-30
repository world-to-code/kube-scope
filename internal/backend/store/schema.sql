-- kubescope 백엔드 스키마. 여러 번 실행해도 결과가 같다.

-- 무슨 일이 있었나: 쿠버네티스 Event 하나가 한 행. 같은 Event 가 반복되면 count 와 마지막 시각이 갱신된다.
create table if not exists runtime_event (
  cluster_id          text        not null default 'default',
  id                  text        not null,              -- Event 의 metadata.uid
  ts                  timestamptz not null,              -- 가장 최근 발생 시각
  observed_at         timestamptz not null,              -- 에이전트가 본 시각
  first_ts            timestamptz,
  last_ts             timestamptz,
  type                text        not null default '',   -- Normal | Warning
  severity            text        not null default '',   -- INFO | WARN
  object_kind         text        not null default '',
  object_name         text        not null default '',
  namespace           text        not null default '',
  uid                 text        not null default '',   -- 대상 리소스의 UID
  reason              text        not null default '',
  message             text        not null default '',
  count               bigint      not null default 1,
  reporting_component text        not null default '',
  snapshot            boolean     not null default false,
  primary key (cluster_id, id)
);
create index if not exists runtime_event_ts on runtime_event (cluster_id, ts);
create index if not exists runtime_event_uid on runtime_event (cluster_id, uid, ts);
create index if not exists runtime_event_ns on runtime_event (cluster_id, namespace, severity, ts);

-- 그 순간 리소스가 어땠나: 추가만 한다.
create table if not exists resource_observation (
  seq              bigint generated always as identity,   -- 같은 시각의 관측 순서를 가른다
  cluster_id       text        not null default 'default',
  idempotency_key  text        not null,                  -- "<uid>/<resourceVersion>"
  event_type       text        not null,                  -- Created | Updated | Deleted
  uid              text        not null,
  resource_version text        not null default '',
  observed_at      timestamptz not null,
  kind             text        not null,
  namespace        text        not null default '',
  name             text        not null,
  snapshot         boolean     not null default false,
  derived_status   text        not null default '',
  status_reason    text        not null default '',
  owner_refs       jsonb,
  status_json      jsonb,
  truncated        boolean     not null default false
);
-- 중복 키: 같은 리소스의 같은 resourceVersion 은 한 행이다. 에이전트가 다시 뜨면 현재 상태를 Created(스냅샷)로 다시 보내는데,
-- 그 resourceVersion 을 이미 Updated 로 받았으면 같은 상태이므로 버린다. 삭제 관측만은 마지막 수정과 resourceVersion 이
-- 같을 수 있어 따로 센다.
alter table resource_observation add column if not exists deleted boolean generated always as (event_type = 'Deleted') stored;
do $$
begin
  if not exists (select 1 from pg_indexes where schemaname = current_schema() and indexname = 'resource_observation_key') then
    -- 예전 키(종류 포함)로 들어온 중복을 지운다: 먼저 들어온 것을 남긴다
    delete from resource_observation a using resource_observation b
     where a.cluster_id = b.cluster_id and a.idempotency_key = b.idempotency_key and a.deleted = b.deleted and a.seq > b.seq;
    alter table resource_observation drop constraint if exists resource_observation_pkey;
    create unique index resource_observation_key on resource_observation (cluster_id, idempotency_key, deleted);
  end if;
end $$;
create index if not exists resource_observation_uid on resource_observation (cluster_id, uid, observed_at desc, seq desc);
create index if not exists resource_observation_ns on resource_observation (cluster_id, namespace, observed_at);
create index if not exists resource_observation_time on resource_observation (observed_at);

-- 전체 목록: API 서버가 제공하는 모든 종류와 그 리소스의 이름. 지금 것만 두고 이력은 남기지 않는다.
create table if not exists catalog_kind (
  cluster_id   text        not null,
  api_group    text        not null,              -- 기본 그룹은 빈 문자열
  resource     text        not null,              -- 복수형 (pods)
  version      text        not null,
  kind         text        not null,
  namespaced   boolean     not null,
  access       text        not null,              -- allowed | denied | excluded
  columns      jsonb       not null default '[]',
  object_count int,                               -- 아직 끝까지 읽은 적이 없으면 null
  truncated    boolean     not null default false,
  listed_at    timestamptz,                       -- 마지막으로 끝까지 읽은 시각
  scan_at      timestamptz not null,
  primary key (cluster_id, api_group, resource)
);
create table if not exists catalog_object (
  cluster_id text        not null,
  api_group  text        not null,
  resource   text        not null,
  namespace  text        not null,
  name       text        not null,
  uid        text        not null default '',
  created_at timestamptz,
  cells      jsonb       not null default '{}',
  scan_at    timestamptz not null,
  primary key (cluster_id, api_group, resource, namespace, name)
);

-- 로그인 세션. 쿠키 값이 아니라 그 해시만 두어, DB 를 읽어도 세션을 쓸 수 없다. IdP 토큰은 저장하지 않는다.
create table if not exists auth_session (
  id_hash    bytea       primary key,
  issuer     text        not null,
  subject    text        not null,
  username   text        not null,
  groups     jsonb       not null default '[]',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists auth_session_expires on auth_session (expires_at);
