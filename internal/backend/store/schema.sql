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
create index if not exists resource_observation_recent on resource_observation (cluster_id, observed_at desc, seq desc);
-- 격리된 파드의 부분 색인은 설정한 격리 라벨로 Migrate 가 만든다 (resource_observation_quarantine_<라벨 해시>).
-- 예전 판은 security.kube-chatops/quarantine 의 색인을 해시 없는 이름으로 만들었다. 그 라벨의 해시 이름으로 바꿔 다시 만들지 않게 한다.
do $$ begin
  if to_regclass('resource_observation_quarantine') is not null and to_regclass('resource_observation_quarantine_8ffba2b8') is null then
    alter index resource_observation_quarantine rename to resource_observation_quarantine_8ffba2b8;
  end if;
end $$;

-- 무엇이 만들었나: 리소스마다 마지막으로 알려진 컨트롤러 하나. 워크로드로 정한 권한이 쓴다.
-- 트리거로 채워, 관측이 어떤 경로로 들어와도 (배포 중인 예전 버전이 써도) 같은 트랜잭션에서 맞춰진다.
create table if not exists resource_owner (
  cluster_id  text        not null,
  uid         text        not null,
  owner_uid   text        not null, -- 컨트롤러가 없으면 빈 문자열
  owner_group text        not null,
  owner_kind  text        not null,
  owner_name  text        not null,
  observed_at timestamptz not null,
  primary key (cluster_id, uid)
);
create index if not exists resource_owner_parent on resource_owner (cluster_id, owner_uid) where owner_uid <> '';
create index if not exists resource_owner_name on resource_owner (owner_kind, owner_name) where owner_uid <> '';
create or replace function resource_owner_of(refs jsonb, out owner_uid text, out owner_group text, out owner_kind text, out owner_name text)
language sql immutable as $$
  select coalesce(max(o->>'uid'), ''), coalesce(max(case when o->>'apiVersion' like '%/%' then split_part(o->>'apiVersion', '/', 1) end), ''),
         coalesce(max(o->>'kind'), ''), coalesce(max(o->>'name'), '')
    from (select o from jsonb_array_elements(case when jsonb_typeof(refs) = 'array' then refs else '[]' end) o
           where o->>'controller' = 'true' limit 1) c
$$;
create or replace function resource_owner_track() returns trigger language plpgsql as $$
begin
  -- 삭제 관측에는 소유자가 빠져 있을 수 있다. 아는 것이 있으면 그대로 둔다.
  insert into resource_owner as t (cluster_id, uid, owner_uid, owner_group, owner_kind, owner_name, observed_at)
  select new.cluster_id, new.uid, o.owner_uid, o.owner_group, o.owner_kind, o.owner_name, new.observed_at
    from resource_owner_of(new.owner_refs) o
  on conflict (cluster_id, uid) do update set owner_uid = excluded.owner_uid, owner_group = excluded.owner_group,
    owner_kind = excluded.owner_kind, owner_name = excluded.owner_name, observed_at = excluded.observed_at
  where new.event_type <> 'Deleted' and excluded.observed_at >= t.observed_at;
  return null;
end $$;
create or replace trigger resource_owner_track after insert or update on resource_observation
  for each row execute function resource_owner_track();
-- 처음 한 번, 이미 있는 관측으로 채운다. 트리거를 만들 때 쓰기가 막히므로 그 사이에 빠지는 관측은 없다.
insert into resource_owner (cluster_id, uid, owner_uid, owner_group, owner_kind, owner_name, observed_at)
select l.cluster_id, l.uid, o.owner_uid, o.owner_group, o.owner_kind, o.owner_name, l.observed_at
  from (select distinct on (cluster_id, uid) cluster_id, uid, owner_refs, observed_at from resource_observation
         order by cluster_id, uid, deleted, observed_at desc, seq desc) l, resource_owner_of(l.owner_refs) o
 where not exists (select 1 from resource_owner)
on conflict do nothing;

-- 리소스마다 마지막 관측 하나와 처음 본 때. 지금 상태를 읽을 때 7일치 관측을 훑지 않게 트리거로 맞춘다.
create table if not exists resource_latest (
  cluster_id  text        not null,
  uid         text        not null,
  seq         bigint      not null,
  observed_at timestamptz not null,
  deleted     boolean     not null,
  first_seen  timestamptz not null,
  primary key (cluster_id, uid)
);
create or replace function resource_latest_track() returns trigger language plpgsql as $$
begin
  insert into resource_latest as t (cluster_id, uid, seq, observed_at, deleted, first_seen)
  values (new.cluster_id, new.uid, new.seq, new.observed_at, new.event_type = 'Deleted', new.observed_at)
  on conflict (cluster_id, uid) do update set
    seq = case when (excluded.observed_at, excluded.seq) >= (t.observed_at, t.seq) then excluded.seq else t.seq end,
    deleted = case when (excluded.observed_at, excluded.seq) >= (t.observed_at, t.seq) then excluded.deleted else t.deleted end,
    observed_at = greatest(t.observed_at, excluded.observed_at),
    first_seen = least(t.first_seen, excluded.first_seen);
  return null;
end $$;
create or replace trigger resource_latest_track after insert on resource_observation
  for each row execute function resource_latest_track();
-- 처음 한 번, 이미 있는 관측으로 채운다.
insert into resource_latest (cluster_id, uid, seq, observed_at, deleted, first_seen)
select l.cluster_id, l.uid, l.seq, l.observed_at, l.deleted, f.first_seen
  from (select distinct on (cluster_id, uid) cluster_id, uid, seq, observed_at, deleted from resource_observation
         order by cluster_id, uid, observed_at desc, seq desc) l
  join (select cluster_id, uid, min(observed_at) as first_seen from resource_observation group by cluster_id, uid) f using (cluster_id, uid)
 where not exists (select 1 from resource_latest)
on conflict do nothing;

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
-- 마지막으로 쓴 시각과 도구 (managedFields, status 갱신 제외). 배포 기록의 동기화 줄이 일반 종류의 변경도 잇는다.
alter table catalog_object add column if not exists changed_at timestamptz;
alter table catalog_object add column if not exists changed_by text not null default '';
-- CRD 를 설치한 것: argo:<앱> 또는 helm:<네임스페이스>/<릴리스>. 모르면 빈 값.
alter table catalog_object add column if not exists installer text not null default '';
create index if not exists catalog_object_changed on catalog_object (cluster_id, changed_at) where changed_at is not null;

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
-- 마지막으로 요청한 때. 백엔드가 1분에 한 번까지만 고친다 (관리 화면의 '접속 중' 표시).
alter table auth_session add column if not exists seen_at timestamptz;

-- 권한. 판정은 access 패키지가 하고, 변경은 잠금 하나로 순서를 세운다 (access.go).
-- ID 는 무작위다: 보이지 않는 대상의 수를 짐작할 수 없다. 이름은 겹칠 수 있다: 겹침 오류로 숨은 이름을 알아낼 수 없다.
create table if not exists access_unit (
  id         uuid        primary key default gen_random_uuid(),
  parent_id  uuid        references access_unit (id),
  name       text        not null,
  created_at timestamptz not null default now()
);
create unique index if not exists access_unit_one_top on access_unit ((true)) where parent_id is null;
create table if not exists access_user (
  id         uuid        primary key default gen_random_uuid(),
  unit_id    uuid        not null references access_unit (id),
  name       text        not null,
  root       boolean     not null default false,
  disabled   boolean     not null default false,
  created_at timestamptz not null default now()
);
create table if not exists access_group (
  id         uuid        primary key default gen_random_uuid(),
  unit_id    uuid        not null references access_unit (id),
  name       text        not null,
  created_at timestamptz not null default now()
);
create table if not exists access_member (
  group_id uuid not null references access_group (id) on delete cascade,
  user_id  uuid not null references access_user (id) on delete cascade,
  primary key (group_id, user_id)
);
create table if not exists access_grant (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        references access_user (id) on delete cascade,
  group_id   uuid        references access_group (id) on delete cascade,
  permission text        not null,
  unit_id    uuid        references access_unit (id), -- 관리 권한의 범위
  namespace  text        not null default '',
  api_group  text        not null default '',
  resource   text        not null default '',
  name       text        not null default '',
  key        text        not null default '',
  delegable  boolean     not null default false,
  parent_id  uuid        references access_grant (id) on delete cascade, -- 근거. 거두면 함께 사라진다
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  check ((user_id is null) <> (group_id is null))
);
alter table access_grant add column if not exists owner text not null default ''; -- 쓰면 name 은 비운다
create index if not exists access_grant_parent on access_grant (parent_id);

-- 로그인 계정과 사용자의 연결. 이름은 IdP 에서 바꾸거나 다시 만들 수 있어 쓰지 않는다.
create table if not exists access_identity (
  issuer  text not null,
  subject text not null,
  user_id uuid not null unique references access_user (id) on delete cascade,
  primary key (issuer, subject)
);

-- 자체 로그인. OIDC 연결(access_identity)과 따로 두어, 로그인 방식을 바꿔도 사용자와 권한은 그대로다.
create table if not exists access_password (
  user_id    uuid        primary key references access_user (id) on delete cascade,
  login      text        not null unique,
  hash       text        not null, -- Argon2id
  updated_at timestamptz not null default now()
);

-- API 토큰 (12-03). 사람이 아닌 프로그램(MCP 로 묻는 에이전트 등)이 그 사용자의 권한으로 읽는다.
-- 토큰은 발급할 때 한 번만 보여 주고 SHA-256 만 둔다. 만료가 꼭 있다. 사용자를 지우면 함께 지워진다.
create table if not exists api_token (
  id           uuid        primary key default gen_random_uuid(),
  user_id      uuid        not null references access_user (id) on delete cascade,
  name         text        not null,
  hash         bytea       not null unique,
  created_at   timestamptz not null default now(),
  created_by   text        not null,
  expires_at   timestamptz not null,
  last_used_at timestamptz
);
create index if not exists api_token_user on api_token (user_id);
-- 챗봇 질문 토큰 (12-04): 질문 하나를 위해 묻는 사람의 권한으로 잠깐 만든다. namespace 가 있으면 그 안만 본다.
-- 사용자의 토큰 목록에는 보이지 않고, 만료되면 지운다.
alter table api_token add column if not exists namespace text;
alter table api_token add column if not exists question  bigint;

-- 채널 (12-03): 알림(Alertmanager, 챗봇)과 대화가 모이는 곳. 관리 영역 하나에 속하고, 권한 channel.* 로 본다.
create table if not exists channel (
  id          uuid        primary key default gen_random_uuid(),
  unit_id     uuid        not null references access_unit (id),
  name        text        not null,
  description text        not null default '',
  created_at  timestamptz not null default now(),
  created_by  text        not null
);
-- 질문방 (12-04): 리소스를 보다가 물을 때 저절로 생기는, 묻는 사람만 보는 채널. 관리 영역 대신 주인이 있다.
-- room_key 는 네임스페이스와 그래프의 맨 위 리소스, room 은 화면에 보일 그 리소스 ({kind, namespace, name, uid}).
alter table channel add column if not exists owner_id uuid references access_user (id) on delete cascade;
alter table channel add column if not exists room_key text;
alter table channel add column if not exists room     jsonb;
alter table channel alter column unit_id drop not null;
create unique index if not exists channel_room on channel (owner_id, room_key) where owner_id is not null;
do $$ begin
  alter table channel add constraint channel_unit_or_owner check ((unit_id is null) = (owner_id is not null));
exception when duplicate_object then null; end $$;
-- 채널 하나에 준 권한 (12-27). unit_id 는 비워 둔다: 이 열을 모르는 버전이 읽으면 아무것도 허용하지 않는다.
-- namespace, alert_severity, alert_source 는 볼 수 있는 알림의 범위다 (빈 값은 모두).
alter table access_grant add column if not exists channel_id     uuid references channel (id) on delete cascade;
alter table access_grant add column if not exists alert_severity text not null default '';
alter table access_grant add column if not exists alert_source   text not null default '';
create index if not exists access_grant_channel on access_grant (channel_id) where channel_id is not null;
-- 연결 조건: 이 출처의 알림 가운데 라벨이 모두 맞는 것을 이 채널로 보낸다. 조건이 하나도 없는 줄은 없다.
create table if not exists channel_route (
  id         uuid        primary key default gen_random_uuid(),
  channel_id uuid        not null references channel (id) on delete cascade,
  source     text        not null, -- alertmanager | chatops
  matchers   jsonb       not null  -- [{"label","op","value"}], op: = != =~ !~
);
create index if not exists channel_route_channel on channel_route (channel_id);
-- 받는 토큰: Alertmanager 나 챗봇이 글을 넣는다. 사람의 권한은 없다. channel_id 가 있으면 그 채널에만 넣는다.
create table if not exists channel_hook (
  id         uuid        primary key default gen_random_uuid(),
  channel_id uuid        references channel (id) on delete cascade,
  name       text        not null,
  hash       bytea       not null unique,
  created_at timestamptz not null default now(),
  created_by text        not null,
  expires_at timestamptz not null,
  last_used_at timestamptz
);
-- 채널 기록. channel_id 가 비면 어느 채널에도 맞지 않은 것 (최고 관리자만 본다). 보관 30일.
create table if not exists channel_message (
  id          bigserial   primary key,
  channel_id  uuid        references channel (id) on delete cascade,
  source      text        not null,
  kind        text        not null, -- alert | bot | question | answer
  thread      text        not null default '',
  fingerprint text        not null default '',
  status      text        not null default '', -- firing | resolved (알림)
  severity    text        not null default '',
  title       text        not null,
  body        text        not null default '',
  labels      jsonb       not null default '{}',
  links       jsonb       not null default '[]',
  author      text        not null default '', -- 질문한 사용자 ID
  starts_at   timestamptz,
  ends_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists channel_message_list on channel_message (channel_id, id desc);
create index if not exists channel_message_updated on channel_message (updated_at);
-- 같은 채널의 같은 알림은 한 줄을 고친다 (발생 → 해소)
create unique index if not exists channel_message_alert on channel_message
  (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid), fingerprint) where kind = 'alert';
-- 챗봇의 답: 같은 채널의 같은 key(fingerprint) 면 한 줄을 고친다 ("조사 중" → 결과)
create unique index if not exists channel_message_reply on channel_message
  (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid), fingerprint) where kind = 'answer' and fingerprint <> '';
-- 챗봇 글의 버튼과, 그 글이 Slack 의 어느 글인지 (버튼을 누르면 챗봇에게 그대로 넘긴다. 화면에는 버튼만 준다)
alter table channel_message add column if not exists actions jsonb not null default '[]';
alter table channel_message add column if not exists origin  jsonb not null default '{}';
-- 챗봇 글: 같은 채널의 같은 key(Slack 글) 면 한 줄을 고친다 (버튼을 누른 뒤 카드가 바뀜)
create unique index if not exists channel_message_bot on channel_message
  (coalesce(channel_id, '00000000-0000-0000-0000-000000000000'::uuid), fingerprint) where kind = 'bot' and fingerprint <> '';
-- 챗봇 글의 스레드 답글 (Slack 스레드에 단 글: 상세 조사, 수정안 진행, 바뀌는 줄). parent 는 위 글의 key(fingerprint)
alter table channel_message add column if not exists parent text not null default '';
create index if not exists channel_message_bot_key on channel_message (fingerprint) where kind = 'bot' and fingerprint <> '';
-- 챗봇이 낸 수정안 (설정·코드). 받는 곳 /hooks/fixes 가 상태가 바뀔 때마다 통째로 보낸다. place 는 진행 글의 key(채널 글 fingerprint):
-- 그 글이 들어간 채널을 볼 수 있는 사람이 본다. 보관은 채널 기록과 같다.
create table if not exists fix_proposal (
  id          text        primary key,
  state       text        not null,
  label       text        not null default '',
  terminal    boolean     not null default false,
  kind        text        not null,
  incident    bigint,
  title       text        not null default '',
  reason      text        not null default '',
  hypothesis  text        not null default '',
  repo        text        not null default '',
  path        text        not null default '',
  branch      text        not null default '',
  pr          int,
  attempts    int         not null default 0,
  error       text        not null default '',
  targets     jsonb       not null default '[]',
  changes     jsonb       not null default '[]',
  impact      jsonb       not null default '[]',
  diff        text        not null default '',
  history     jsonb       not null default '[]',
  place       text        not null default '',
  created_by  text        not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists fix_proposal_updated on fix_proposal (updated_at desc);
alter table fix_proposal add column if not exists thread text not null default '';
-- 수정안의 Slack 진행 글이 있는 채널 ID 와 지금 누를 수 있는 버튼. 진행 글이 KubeScope 채널에 없어도 수정안 화면에서 누른다.
alter table fix_proposal add column if not exists slack   text  not null default '';
alter table fix_proposal add column if not exists actions jsonb not null default '[]';
-- 반영했는데 나아지지 않은 수정안의 원인 분석과, 다시 고치기로 이어진 앞뒤 수정안 (12-17)
alter table fix_proposal add column if not exists retro    jsonb;
alter table fix_proposal add column if not exists previous jsonb not null default '[]';
alter table fix_proposal add column if not exists next_fix text  not null default '';
alter table fix_proposal add column if not exists report   jsonb;
-- 초안 논의 (12-22): 수정안 하나만 보도록 초대한 사람과, PR 을 올리기 전 초안에 단 댓글.
-- draft 는 댓글을 단 때의 초안(바뀌는 줄의 해시), line 은 그 초안의 몇 번째 줄인지. reply_* 는 다시 쓴 챗봇의 답이다.
create table if not exists fix_member (
  fix_id     text        not null references fix_proposal (id) on delete cascade,
  user_id    uuid        not null references access_user (id) on delete cascade,
  invited_by uuid        references access_user (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (fix_id, user_id)
);
create index if not exists fix_member_user on fix_member (user_id);
create table if not exists fix_comment (
  id          bigserial   primary key,
  fix_id      text        not null references fix_proposal (id) on delete cascade,
  user_id     uuid        references access_user (id) on delete set null,
  parent      bigint      references fix_comment (id) on delete cascade,
  line        int,
  draft       text        not null default '',
  path        text        not null default '',
  quote       text        not null default '',
  body        text        not null,
  resolved    boolean     not null default false,
  reply       text        not null default '',
  reply_done  boolean     not null default false,
  reply_round int         not null default 0,
  reply_at    timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists fix_comment_fix on fix_comment (fix_id, id);
-- 초안 논의에서 어디까지 읽었나: 마지막 댓글과 챗봇의 몇 번째 다시 쓰기까지. 줄이 없으면 아직 열지 않았다
create table if not exists fix_seen (
  fix_id       text   not null references fix_proposal (id) on delete cascade,
  user_id      uuid   not null references access_user (id) on delete cascade,
  last_comment bigint not null default 0,
  last_round   int    not null default 0,
  primary key (fix_id, user_id)
);
-- 채널에서 누른 버튼. 챗봇(chat-gateway)이 가져가 Slack 에서 누른 것처럼 처리한다 (status: asked → taken)
create table if not exists channel_action (
  id         bigserial   primary key,
  message_id bigint      not null references channel_message (id) on delete cascade,
  action_id  text        not null,
  value      text        not null,
  user_id    uuid        not null references access_user (id) on delete cascade,
  status     text        not null default 'asked',
  created_at timestamptz not null default now()
);
create index if not exists channel_action_asked on channel_action (id) where status = 'asked';
create index if not exists channel_action_message on channel_action (message_id, created_at desc);
-- 수정안 화면에서 누른 버튼: 진행 글이 채널에 없을 수 있어 수정안에 묶는다 (가져갈 때 수정안의 Slack 글로 넘긴다)
alter table channel_action alter column message_id drop not null;
alter table channel_action add column if not exists fix_id text references fix_proposal (id) on delete cascade;
create index if not exists channel_action_fix on channel_action (fix_id, created_at desc) where fix_id is not null;
-- 챗봇이 아직 가져가지 않은 질문 (status: asked → taken)
create index if not exists channel_message_asked on channel_message (id) where kind = 'question' and status = 'asked';
create table if not exists channel_read (
  user_id    uuid   not null references access_user (id) on delete cascade,
  channel_id uuid   not null references channel (id) on delete cascade,
  last_id    bigint not null,
  primary key (user_id, channel_id)
);

-- "기타 알림"(채널 없음)을 어디까지 읽었나. 최고 관리자만 본다.
create table if not exists channel_unsorted_read (
  user_id uuid   primary key references access_user (id) on delete cascade,
  last_id bigint not null
);

-- 로그인 시도 횟수. 없는 아이디도 세므로 아이디 대신 해시를 둔다.
create table if not exists auth_attempt (
  key           bytea       primary key,
  failures      integer     not null default 1,
  last_at       timestamptz not null default now(),
  blocked_until timestamptz not null default now()
);
create index if not exists auth_attempt_last on auth_attempt (last_at);

-- Pod 의 사용량. 이름을 다시 쓰는 Pod 와 섞이지 않게 UID 로 둔다. 짧게만 보관한다.
create table if not exists pod_usage (
  cluster_id   text        not null,
  uid          text        not null,
  at           timestamptz not null,   -- 측정한 구간의 끝
  cpu_micro    bigint      not null,   -- 100만분의 1 코어
  memory_bytes bigint      not null,
  primary key (cluster_id, uid, at)
);
create index if not exists pod_usage_at on pod_usage (at);

-- 초대 링크. 사용자마다 하나이고, 새로 만들면 전의 것은 쓸 수 없다. 링크의 값이 아니라 그 해시만 둔다.
create table if not exists access_invite (
  user_id    uuid        primary key references access_user (id) on delete cascade,
  token_hash bytea       not null unique,
  created_by uuid        not null references access_user (id) on delete cascade,
  expires_at timestamptz not null
);

-- 감사 기록. 대상이 지워져도 남도록 다른 표를 참조하지 않는다.
create table if not exists audit_log (
  seq       bigint      generated always as identity primary key,
  ts        timestamptz not null default now(),
  actor_id  text        not null,
  actor     text        not null,
  action    text        not null,
  target    text        not null,
  outcome   text        not null check (outcome in ('allowed', 'denied')),
  detail    jsonb       not null default '{}'
);
-- 그때의 이름({id: {kind, name}}), 요청한 방법, 거부한 이유. 예전 기록에는 없다.
alter table audit_log add column if not exists names  jsonb not null default '{}';
alter table audit_log add column if not exists client jsonb not null default '{}';
alter table audit_log add column if not exists reason text  not null default '';
-- 로그인 아이디 (12-03). actor 는 그때의 표시 이름이라 사용자가 바꿀 수 있다. actor_id 는 사용자 UUID 로 바뀌지 않는다.
alter table audit_log add column if not exists actor_login text not null default '';
create index if not exists audit_log_ts on audit_log (ts desc);
-- 내 kubectl 터미널 기록 (12-23)
create index if not exists audit_log_terminal on audit_log (actor_id, ts desc) where action like 'terminal.%';
-- 내 터미널 세션: kubectl, 노드 셸, Pod 터미널 (12-24)
create index if not exists audit_log_sessions on audit_log (actor_id, ts desc)
  where (action like 'terminal.%' or action like 'node.shell%' or action like 'pod.exec%');
-- 챗봇 질문 감사: 질문의 답(chatbot.answer, target = 질문 ID)과 질문 토큰으로 부른 도구(actor_login = chatbot:question/<ID>)
create index if not exists audit_log_answer on audit_log (target) where action = 'chatbot.answer';
create index if not exists audit_log_question_tool on audit_log (actor_login) where action = 'mcp.tool';

-- 쿠버네티스 권한을 맞춘 상태. 관리기(binder)가 매번 모두 바꾸고, 화면에 보여 주는 데만 쓴다.
create table if not exists cluster_binding (
  user_id    text        not null,
  namespace  text        not null,
  role       text        not null,
  state      text        not null,
  checked_at timestamptz not null,
  primary key (user_id, namespace, role)
);

-- 관리기가 마지막으로 시도한 결과 한 줄. 화면에 보여 주는 데만 쓴다. ok_at 은 마지막으로 모두 성공한 시각이다.
create table if not exists binder_status (
  id        boolean     primary key default true check (id),
  tried_at  timestamptz not null,
  ok_at     timestamptz,
  problem   text        not null,
  unrevoked integer     not null
);

-- 배포 중의 정상적인 readiness 실패를 가린다. 저장된 이벤트는 그대로 두고 읽을 때 판정한다.
--   starting: Pod 가 처음 Ready 가 되기 전에만 실패했고, 10분 안에 Ready 가 됐다.
--   stopping: Pod 가 종료를 시작한 뒤에 실패했다.
-- 이미 Ready 였다가 실패했거나, Ready 가 된 뒤에도 실패가 이어졌거나, 아직 Ready 가 아니면 '' (경고 그대로).
-- 인자 7개짜리 예전 함수는 롤아웃 중인 예전 백엔드가 쓰므로 지우지 않는다.
create or replace function event_expected(c text, u text, kind text, reason text, msg text, first_at timestamptz, last_at timestamptz, n bigint)
returns text language sql stable as $$
  select case
    when kind <> 'Pod' or reason <> 'Unhealthy' or msg not like 'Readiness probe failed%' then ''
    when exists (select 1 from resource_observation o where o.cluster_id = c and o.uid = u
                  and o.derived_status = 'terminating' and o.observed_at <= first_at + interval '2 seconds') then 'stopping'
    when (select min(o.observed_at) from resource_observation o where o.cluster_id = c and o.uid = u and o.derived_status = 'healthy')
         between last_at and first_at + interval '10 minutes' then 'starting'
    -- kubelet 은 같은 Pod 의 시작 때와 종료 때의 실패를 한 이벤트로 합쳐 센다. 처음이 Ready 전, 마지막이 종료 시작 뒤이고
    -- 횟수가 적으면 둘 다 정상이다. 그 사이에도 실패했는지는 알 수 없으므로 많이 반복된 것은 경고로 둔다.
    when n <= 6 and
         (select min(o.observed_at) from resource_observation o where o.cluster_id = c and o.uid = u and o.derived_status = 'healthy')
           between first_at and first_at + interval '10 minutes' and
         (select min(o.observed_at) from resource_observation o where o.cluster_id = c and o.uid = u and o.derived_status = 'terminating')
           <= last_at + interval '2 seconds' then 'starting'
    else '' end
$$;

-- 권한 요청. 요청한 사람은 승인할 수 없고, 그 권한을 줄 수 있는 다른 사람이 승인하면 만료가 있는 권한이 생긴다.
create table if not exists access_request (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null references access_user (id) on delete cascade,
  permission text        not null,
  namespace  text        not null,
  api_group  text        not null,
  resource   text        not null,
  name       text        not null,
  owner      text        not null default '',
  key        text        not null default '',
  minutes    integer     not null check (minutes between 5 and 1440),
  reason     text        not null,
  status     text        not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  created_at timestamptz not null default now(),
  decided_by uuid        references access_user (id) on delete set null,
  decided_at timestamptz,
  note       text        not null default '',
  grant_id   uuid        references access_grant (id) on delete set null
);
create index if not exists access_request_user on access_request (user_id, created_at);
create index if not exists access_request_pending on access_request (created_at) where status = 'pending';

-- 다른 클러스터의 agent. 키는 SHA-256 만 둔다. 자기 클러스터(CLUSTER_ID)는 여기에 없고 INGEST_API_KEY 를 쓴다.
-- 지워도 그 클러스터에서 받은 기록은 남는다 (보존 기간이 지나면 지워진다).
create table if not exists cluster (
  id           text        primary key check (id ~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$'),
  key_hash     bytea       not null unique,
  created_at   timestamptz not null default now(),
  created_by   text        not null,
  last_seen_at timestamptz
);

-- 예전 cluster.* 권한 정리 (2026-12-03, 사용자 승인). 2026-12-02 에 새로 줄 수 없게 닫혔고 아무 역할도 연결되지 않아 효과가 없다.
-- 지운 것은 감사 기록에 남긴다. 다시 생길 수 없으므로 시작할 때마다 돌아도 지울 것이 없다.
with gone as (
  delete from access_grant where permission like 'cluster.%'
  returning id, permission, namespace, user_id, group_id
)
insert into audit_log (actor_id, actor, action, target, outcome, detail, reason)
select 'system', '시스템', 'grant.revoke', id::text, 'allowed',
       jsonb_build_object('permission', permission, 'namespace', namespace, 'user', user_id, 'group', group_id),
       '예전 cluster.* 권한 정리 (효과 없음)'
from gone;

-- 역할 (12-04): 미리 만든 권한 묶음. 할당하면 항목마다 권한(access_grant)이 생기고 assignment_id 로 묶인다.
-- statements 는 [{actions, resources, delegable}] 이고 resources 의 namespace "{namespace}" 는 할당할 때 고른 네임스페이스다.
-- 할당이 남은 역할은 지우지 않는다 (판정 코드가 막고, 외래 키도 막는다).
create table if not exists access_role (
  id          uuid        primary key default gen_random_uuid(),
  unit_id     uuid        not null references access_unit (id),
  name        text        not null,
  description text        not null default '',
  statements  jsonb       not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create table if not exists access_role_assignment (
  id         uuid        primary key default gen_random_uuid(),
  role_id    uuid        not null references access_role (id),
  user_id    uuid        references access_user (id) on delete cascade,
  group_id   uuid        references access_group (id) on delete cascade,
  namespaces text[]      not null default '{}',
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  check ((user_id is null) <> (group_id is null))
);
create index if not exists access_role_assignment_role on access_role_assignment (role_id);
-- 할당을 거두면 그 권한도, 거기서 나눠 준 권한(parent_id)도 함께 사라진다.
alter table access_grant add column if not exists assignment_id uuid references access_role_assignment (id) on delete cascade;
create index if not exists access_grant_assignment on access_grant (assignment_id) where assignment_id is not null;

-- GitHub App 연결 (12-05). 화면에서 만든 앱들을 둔다: 계정·조직마다 하나씩 만들 수 있다 (개인 계정의 앱은 조직 저장소에 설치할 수 없다).
-- 개인 키는 secretbox 로 잠근 값이고 열쇠(SECRET_KEY)는 DB 밖에 있다.
create table if not exists github_app (
  app_id      bigint      primary key,
  slug        text        not null,
  name        text        not null,
  owner       text        not null,
  html_url    text        not null,
  private_key bytea       not null,
  created_at  timestamptz not null default now(),
  created_by  text        not null
);
-- 처음에는 앱을 하나만 두었다 (singleton 이 기본 키). 그 표가 있으면 앱 ID 를 기본 키로 바꾼다.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'github_app' and column_name = 'singleton') then
    alter table github_app drop column singleton;
    alter table github_app add primary key (app_id);
  end if;
end $$;
-- 앱 만들기를 시작한 사람과 GitHub 에서 돌아온 사람이 같은지 보는 일회용 값. 해시만 두고 1시간 뒤에는 쓸 수 없다.
create table if not exists github_state (
  state_hash bytea       primary key,
  user_id    text        not null,
  created_at timestamptz not null default now()
);
-- 어느 조직에 만들려 했나 (비면 본인 계정). GitHub 는 모르는 조직이면 말없이 본인 계정에 만들므로, 돌아왔을 때 견줘 본다.
alter table github_state add column if not exists org text not null default '';

-- GitHub 사용자 연결 (12-17). 사람이 자기 GitHub 계정을 이으면 그 사람 이름으로 PR 에 리뷰·댓글을 단다 (앱의 사용자 인증, user-to-server 토큰).
-- 토큰과 client secret 은 secretbox 로 잠근 값이다. 사용자 토큰의 권한은 앱의 권한과 그 사람의 저장소 권한의 교집합이다.
alter table github_app add column if not exists client_id text not null default '';
alter table github_app add column if not exists client_secret bytea;
create table if not exists github_user (
  user_id         text        not null,
  app_id          bigint      not null references github_app (app_id) on delete cascade,
  login           text        not null,
  access_token    bytea       not null,
  access_expires  timestamptz,
  refresh_token   bytea,
  refresh_expires timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (user_id, app_id)
);
-- 연결을 시작한 사람과 GitHub 에서 돌아온 사람이 같은지 보는 일회용 값. 해시만 두고 10분 뒤에는 쓸 수 없다.
create table if not exists github_user_state (
  state_hash bytea       primary key,
  user_id    text        not null,
  app_id     bigint      not null,
  return_to  text        not null default '',
  created_at timestamptz not null default now()
);

-- 대화 도구 계정 연결 (12-13). Slack 같은 대화 도구의 사용자를 KubeScope 사용자에 잇는다. 그 사람이 대화 도구에서 물으면
-- 챗봇이 그 사람의 권한으로 조회한다. 이름이나 메일로 저절로 잇지 않고, 본인이 한 번만 쓰는 링크를 열어 확인해야 이어진다.
-- 대화 도구의 계정 하나는 KubeScope 사용자 하나에만 이어진다.
create table if not exists chat_link (
  id         uuid        primary key default gen_random_uuid(),
  provider   text        not null,
  team       text        not null,
  chat_user  text        not null,
  user_id    uuid        not null references access_user (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (provider, team, chat_user)
);
create index if not exists chat_link_user on chat_link (user_id);
-- 연결 링크의 일회용 값. 해시만 두고 10분 뒤에는 쓸 수 없다. 대화 도구의 계정마다 하나만 (새로 만들면 전의 것은 지운다).
create table if not exists chat_link_code (
  hash       bytea       primary key,
  provider   text        not null,
  team       text        not null,
  chat_user  text        not null,
  expires_at timestamptz not null,
  unique (provider, team, chat_user)
);
-- 연결된 대화 도구 사용자의 질문 하나를 위해 만든 토큰이면 그 계정("<provider>/<team>/<user>"). 토큰 목록에 보이지 않고, 만료되면 지운다.
alter table api_token add column if not exists chat_actor text;
-- 챗봇이 질문을 가져간 마지막 시각 (채널에 묶이지 않은 토큰만). 화면이 챗봇 연결 여부를 보인다.
alter table channel_hook add column if not exists polled_at timestamptz;

-- 쿠버네티스 API 서버 감사 웹훅으로 받은 사람의 변경 (12-22). 컨트롤러·노드는 받지 않는다.
-- changes 는 바꾼 칸의 경로와 안전한 값(이미지, 복제본, 자원)만. Secret·ConfigMap 의 값은 남기지 않는다.
create table if not exists k8s_audit (
  seq           bigint      generated always as identity primary key,
  cluster_id    text        not null,
  audit_id      text        not null,
  ts            timestamptz not null,
  username      text        not null,
  groups        text[]      not null default '{}',
  impersonated  text        not null default '',
  verb          text        not null,
  api_group     text        not null default '',
  resource      text        not null,
  subresource   text        not null default '',
  namespace     text        not null default '',
  name          text        not null default '',
  field_manager text        not null default '',
  user_agent    text        not null default '',
  source_ip     text        not null default '',
  code          int         not null default 0,
  changes       jsonb       not null default '[]'
);
create unique index if not exists k8s_audit_id on k8s_audit (cluster_id, audit_id);
create index if not exists k8s_audit_target on k8s_audit (cluster_id, namespace, name, ts);
create index if not exists k8s_audit_ts on k8s_audit (ts);
-- 강한 권한을 받은 사람·ServiceAccount 가 마지막으로 쓴 때 (RBAC 보기)
create index if not exists k8s_audit_user on k8s_audit (cluster_id, username, ts);

-- 긴급 노드 셸 (12-23). 승인으로 생긴 권한(grant) 하나로 한 번만 연다: grant_id 가 유일하다. 최고 관리자는 grant 가 없다.
-- 친 명령은 감사 기록(node.shell.command)에 남고, 출력은 저장하지 않는다.
create table if not exists node_shell (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null references access_user (id) on delete cascade,
  node       text        not null,
  grant_id   uuid        unique,
  pod        text        not null default '',
  pod_uid    text        not null default '',
  opened_at  timestamptz not null default now(),
  expires_at timestamptz not null,
  closed_at  timestamptz
);
create index if not exists node_shell_open on node_shell (pod) where closed_at is null;
-- live 의 권한. live 의 DB 역할 Job 이 이 표보다 먼저 돌면 건너뛰므로, 표를 만드는 여기서도 준다.
do $$ begin
  if exists (select from pg_roles where rolname = 'kubescope_live') then
    grant select, insert on node_shell to kubescope_live;
    grant update (pod, pod_uid, closed_at) on node_shell to kubescope_live;
  end if;
end $$;

-- 보안 관제 (12-23). 감사 기록, API 서버 감사, Warning 이벤트를 한 형식으로 옮긴 것. ref 가 원천의 줄이다.
-- 옮기는 일은 백엔드 하나가 한다 (advisory lock). 그래서 seq 순서가 옮긴 순서다.
create table if not exists security_event (
  seq        bigint      generated always as identity primary key,
  ts         timestamptz not null,
  cluster_id text        not null default '',
  source     text        not null,
  ref        text        not null,
  category   text        not null,
  action     text        not null,
  actor      text        not null default '',
  actor_id   text        not null default '',
  actor_kind text        not null default '',
  source_ip  text        not null default '',
  namespace  text        not null default '',
  kind       text        not null default '',
  name       text        not null default '',
  node       text        not null default '',
  outcome    text        not null default 'allowed',
  severity   text        not null default 'info',
  summary    text        not null default '',
  detail     jsonb       not null default '{}'
);
create unique index if not exists security_event_ref on security_event (ref);
create index if not exists security_event_ts on security_event (ts desc);
create index if not exists security_event_actor on security_event (actor, ts desc);

-- 탐지 규칙의 켜짐과 마지막으로 본 보안 이벤트 번호
create table if not exists siem_rule (
  id      text    primary key,
  enabled boolean not null default true,
  seen    bigint  not null default 0
);
-- 규칙 고치기 (12-24): 기본 규칙은 기준(threshold, window_seconds, severity)만 바꾸고, null 이면 코드의 값이다.
-- def 가 있으면 관리자가 화면에서 만든 규칙이다 (조건은 정해진 칸만, SQL 은 받지 않는다).
alter table siem_rule add column if not exists threshold      int;
alter table siem_rule add column if not exists window_seconds int;
alter table siem_rule add column if not exists severity       text;
alter table siem_rule add column if not exists def            jsonb;
alter table siem_rule add column if not exists updated_by     text not null default '';
alter table siem_rule add column if not exists updated_at     timestamptz;
alter table siem_rule add column if not exists created_at     timestamptz not null default now();

-- 보안 관제 설정 (12-24): 채널로 알릴 가장 낮은 심각도. 비면 SIEM_NOTIFY_SEVERITY(기본 medium)를 쓴다.
create table if not exists siem_setting (
  id         boolean     primary key default true check (id),
  notify_min text,
  updated_by text        not null default '',
  updated_at timestamptz
);

-- 경보. 같은 규칙과 열쇠로 열린 경보는 하나다.
create table if not exists siem_alert (
  id         bigint      generated always as identity primary key,
  rule       text        not null,
  key        text        not null,
  severity   text        not null,
  title      text        not null,
  status     text        not null default 'open' check (status in ('open', 'ack', 'closed')),
  first_at   timestamptz not null,
  last_at    timestamptz not null,
  count      int         not null default 0,
  actor      text        not null default '',
  namespace  text        not null default '',
  events     bigint[]    not null default '{}',
  note       text        not null default '',
  handled_by text        not null default '',
  handled_at timestamptz,
  notified   text        not null default ''
);
create unique index if not exists siem_alert_open on siem_alert (rule, key) where status <> 'closed';
create index if not exists siem_alert_last on siem_alert (last_at desc);

-- 비용 화면의 단가. 클러스터마다 하나, 없으면 기본 단가(AWS 일반)를 쓴다. 최고 관리자가 바꾸고 감사 기록에 남는다.
create table if not exists cost_price (
  cluster_id        text        primary key,
  mode              text        not null check (mode in ('rate', 'node')),
  currency          text        not null check (currency in ('USD', 'KRW')),
  cpu_hour          double precision not null default 0,
  memory_gb_hour    double precision not null default 0,
  storage_gb_month  double precision not null default 0,
  node_month        double precision not null default 0,
  updated_by        text        not null default '',
  updated_at        timestamptz not null default now()
);
