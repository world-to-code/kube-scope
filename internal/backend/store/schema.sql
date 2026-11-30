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
  truncated        boolean     not null default false,
  -- 삭제 관측은 마지막 수정과 resourceVersion 이 같을 수 있어 종류를 키에 넣는다
  primary key (cluster_id, idempotency_key, event_type)
);
create index if not exists resource_observation_uid on resource_observation (cluster_id, uid, observed_at desc, seq desc);
create index if not exists resource_observation_ns on resource_observation (cluster_id, namespace, observed_at);
create index if not exists resource_observation_time on resource_observation (observed_at);
