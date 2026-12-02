-- 백엔드의 DB 권한. 슈퍼유저가 아니고, 이 스키마의 표와 함수만 소유한다. 다른 계정이나 다른 DB 는 건드리지 못한다.
-- 슈퍼유저가 만들어 둔 것을 넘겨받는다. 여러 번 실행해도 결과가 같다.
do $$
declare q text;
begin
  execute format('grant usage, create on schema %I to kubescope_app', current_schema());
  for q in
    select format('alter %s %I.%I owner to kubescope_app', case c.relkind when 'S' then 'sequence' when 'v' then 'view' when 'm' then 'materialized view' else 'table' end, n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = current_schema() and c.relkind in ('r', 'p', 'v', 'm', 'S') and c.relowner <> 'kubescope_app'::regrole
       and not exists (select from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype in ('a', 'i'))
    union all
    select format('alter function %s owner to kubescope_app', p.oid::regprocedure)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = current_schema() and p.proowner <> 'kubescope_app'::regrole
  loop
    execute q;
  end loop;
end $$;
