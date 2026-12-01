import { useState, type ReactNode } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { api } from "../../api/client";
import { accessAuditQuery, accessDirectoryQuery, accessMeQuery, meQuery } from "../../api/queries";
import type { AccessDirectory, AccessMe, AccessUnit, AccessUser } from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { actionText, dependents, grantsOf, unitRows } from "../../lib/access";
import { useChange } from "../../lib/useChange";
import { formatFull, parseTime } from "../../lib/time";
import { GrantForm } from "./GrantForm";
import { BUTTON, Confirm, Failure, FIELD, GrantRow, NameForm, PRIMARY } from "./parts";

type Tab = "manage" | "mine" | "audit";
type Kind = "user" | "group";
const PATH: Record<Kind, string> = { user: "/users", group: "/groups" };
const KIND_TEXT: Record<Kind, string> = { user: "사용자", group: "그룹" };

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2">
        <h3 className="text-base font-bold text-ink">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Mine({ me, units }: { me: AccessMe; units: readonly AccessUnit[] }) {
  if (me.root) return <EmptyState title="최고 관리자입니다" hint="모든 사용자와 그룹을 관리할 수 있습니다." />;
  if (me.grants.length === 0) return <EmptyState title="받은 권한이 없습니다" hint="관리자에게 필요한 권한을 요청하세요." />;
  return (
    <Section title={`내 권한 ${me.grants.length}개`}>
      <ul className="divide-y divide-line">
        {me.grants.map((g, i) => (
          <GrantRow key={i} grant={g} catalog={me.catalog} units={units} />
        ))}
      </ul>
    </Section>
  );
}

function Audit({ me, directory }: { me: AccessMe; directory: AccessDirectory }) {
  const audit = useInfiniteQuery(accessAuditQuery());
  if (audit.isPending) return <SkeletonRows />;
  if (audit.isError) return <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />;
  const names = new Map([...directory.users, ...directory.groups, ...directory.units].map((v) => [v.id, v.name]));
  return (
    <Section title="감사 기록">
      <ul className="divide-y divide-line">
        {audit.data.pages.flatMap((p) => p.items).map((e) => {
          const at = parseTime(e.at);
          return (
            <li key={e.seq} className="px-5 py-3 text-sm">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink">
                <strong>{e.actor || e.actorId}</strong>
                <span>{actionText(e.action, me.catalog)}</span>
                {e.target ? <span className="break-all text-ink-2">{names.get(e.target) ?? e.target}</span> : null}
                {e.outcome === "denied" ? <span className="rounded-full bg-st-error-soft px-2 py-px text-xs font-bold text-st-error">거부됨</span> : null}
              </p>
              <p className="tnum mt-0.5 text-xs text-ink-3">{at === null ? e.at : formatFull(at)}</p>
              {Object.keys(e.detail).length > 0 ? <p className="mt-1 font-mono text-xs break-all text-ink-2">{JSON.stringify(e.detail)}</p> : null}
            </li>
          );
        })}
      </ul>
      {audit.hasNextPage ? (
        <div className="border-t border-line p-3 text-center">
          <button type="button" disabled={audit.isFetchingNextPage} onClick={() => void audit.fetchNextPage()} className={BUTTON}>
            더 보기
          </button>
        </div>
      ) : null}
    </Section>
  );
}

function Members({ d, kind, id, unitOf }: { d: AccessDirectory; kind: Kind; id: string; unitOf: (id: string) => AccessUnit | undefined }) {
  const [add, setAdd] = useState("");
  const change = useChange();
  const other: Kind = kind === "group" ? "user" : "group";
  const all = kind === "group" ? d.users : d.groups;
  const linked = new Set(d.members.filter((m) => m[kind] === id).map((m) => m[other]));
  const body = (otherId: string) => (kind === "group" ? { group: id, user: otherId } : { group: otherId, user: id });
  const self = kind === "group" ? d.groups.find((g) => g.id === id) : d.users.find((u) => u.id === id);
  const may = (p: string, unit: string) => Boolean(unitOf(unit)?.can.includes(p) && self && unitOf(self.unit)?.can.includes(p));
  const candidates = all.filter((v) => !linked.has(v.id) && may("group.member.add", v.unit));
  const title = kind === "group" ? "구성원" : "들어 있는 그룹";
  return (
    <Section title={`${title} ${linked.size}${kind === "group" ? "명" : "개"}`}>
      {linked.size === 0 ? <p className="px-5 py-4 text-sm text-ink-3">없습니다.</p> : null}
      <ul className="divide-y divide-line">
        {all.filter((v) => linked.has(v.id)).map((v) => (
          <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-base text-ink">
            {v.name}
            {may("group.member.remove", v.unit) ? (
              <Confirm label="빼기" name={v.name} warning="그룹으로 받은 권한을 더 이상 쓸 수 없습니다." run={() => api.accessChange("DELETE", "/members", body(v.id))} />
            ) : null}
          </li>
        ))}
      </ul>
      {candidates.length > 0 ? (
        <form
          className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate(() => api.accessChange("POST", "/members", body(add)), { onSuccess: () => setAdd("") });
          }}
        >
          <select aria-label={`추가할 ${KIND_TEXT[other]}`} value={add} onChange={(e) => setAdd(e.target.value)} className={`${FIELD} max-w-[260px] flex-1`}>
            <option value="">{KIND_TEXT[other]} 선택</option>
            {candidates.map((v) => (
              <option key={v.id} value={v.id}>
                {`${v.name} (${unitOf(v.unit)?.name ?? ""})`}
              </option>
            ))}
          </select>
          <button type="submit" disabled={!add || change.isPending} className={BUTTON}>
            추가
          </button>
          <Failure error={change.error} />
        </form>
      ) : null}
    </Section>
  );
}

function Detail({ me, d, kind, id }: { me: AccessMe; d: AccessDirectory; kind: Kind; id: string }) {
  const [renaming, setRenaming] = useState(false);
  const [giving, setGiving] = useState(false);
  const toggle = useChange();
  const unitOf = (u: string) => d.units.find((v) => v.id === u);
  const user = kind === "user" ? d.users.find((u) => u.id === id) : undefined;
  const item = user ?? d.groups.find((g) => kind === "group" && g.id === id);
  if (!item) return <EmptyState title="찾을 수 없습니다" hint="지워졌거나 볼 권한이 없습니다." />;
  const can = (p: string) => unitOf(item.unit)?.can.includes(p) ?? false;
  const path = `${PATH[kind]}/${encodeURIComponent(id)}`;
  const grants = grantsOf(d, kind, id);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface px-5 py-4">
        <div>
          <p className="text-sm text-ink-3">{`${KIND_TEXT[kind]} · ${unitOf(item.unit)?.name ?? ""}`}</p>
          <h2 className="flex flex-wrap items-center gap-2 text-xl font-bold break-all text-ink">
            {item.name}
            {user?.root ? <span className="rounded-full bg-accent-soft px-2 py-px text-xs font-bold text-accent">최고 관리자</span> : null}
            {user?.disabled ? <span className="rounded-full bg-st-unknown-soft px-2 py-px text-xs font-bold text-st-unknown">사용 중지</span> : null}
          </h2>
        </div>
        {renaming ? (
          <NameForm label="새 이름" initial={item.name} submit="저장" onDone={() => setRenaming(false)} run={(name) => api.accessChange("PUT", `${path}/name`, { name })} />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {can(`${kind}.update`) ? (
              <button type="button" onClick={() => setRenaming(true)} className={BUTTON}>
                이름 바꾸기
              </button>
            ) : null}
            {user && can("user.disable") ? (
              user.disabled ? (
                <button type="button" disabled={toggle.isPending} onClick={() => toggle.mutate(() => api.accessChange("PUT", `${path}/disabled`, { disabled: false }))} className={BUTTON}>
                  다시 사용
                </button>
              ) : (
                <Confirm label="사용 중지" name={item.name} warning="이 사람에게 준 KubeScope 권한을 쓸 수 없게 됩니다. 다른 사람에게 나눠 준 권한은 남습니다." run={() => api.accessChange("PUT", `${path}/disabled`, { disabled: true })} />
              )
            ) : null}
            {can(`${kind}.delete`) ? (
              <Confirm label="삭제" name={item.name} warning={`이 ${KIND_TEXT[kind]}의 권한과 거기서 나온 권한도 모두 사라집니다.`} run={() => api.accessChange("DELETE", path)} />
            ) : null}
            <Failure error={toggle.error} />
          </div>
        )}
      </div>

      <Section
        title={`권한 ${grants.length}개`}
        action={
          can("grant.create") && !giving ? (
            <button type="button" onClick={() => setGiving(true)} className={PRIMARY}>
              권한 주기
            </button>
          ) : null
        }
      >
        {giving ? <GrantForm me={me} units={d.units} target={kind === "user" ? { user: id } : { group: id }} onDone={() => setGiving(false)} /> : null}
        {grants.length === 0 ? <p className="px-5 py-4 text-sm text-ink-3">내가 볼 수 있는 권한이 없습니다.</p> : null}
        <ul className="divide-y divide-line">
          {grants.map((g) => {
            const n = dependents(d.grants, g.id ?? "");
            return (
              <GrantRow key={g.id} grant={g} catalog={me.catalog} units={d.units}>
                {can("grant.revoke") ? (
                  <Confirm
                    label="거두기"
                    name={me.catalog.find((p) => p.id === g.permission)?.label ?? g.permission}
                    warning={n > 0 ? `여기서 나온 권한도 사라집니다 (보이는 것만 ${n}개).` : "여기서 나온 권한이 있으면 함께 사라집니다."}
                    run={() => api.accessChange("DELETE", `/grants/${encodeURIComponent(g.id ?? "")}`)}
                  />
                ) : null}
              </GrantRow>
            );
          })}
        </ul>
      </Section>
      {user && can("user.invite") ? <Identity user={user} /> : null}
      <Members key={`${kind}-${id}`} d={d} kind={kind} id={id} unitOf={unitOf} />
    </div>
  );
}

/** 로그인 계정 연결. 초대 링크는 만든 직후 한 번만 보인다. */
function Identity({ user }: { user: AccessUser }) {
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const local = useQuery(meQuery()).data?.method === "local";
  const change = useChange();
  const create = async () => {
    setCopied(false);
    const { token } = await api.accessInvite(user.id);
    // # 뒤는 서버로 보내지지 않아 로그에 남지 않는다.
    setLink(`${window.location.origin}/invite#${token}`);
  };
  return (
    <Section title={local ? (user.linked ? "로그인할 수 있음" : "아직 로그인할 수 없음") : user.linked ? "로그인 계정 연결됨" : "로그인 계정이 아직 연결되지 않음"}>
      <div className="flex flex-col items-start gap-3 px-5 py-4 text-sm text-ink-2">
        {user.linked ? (
          user.root ? (
            <p>최고 관리자의 로그인은 여기서 없앨 수 없습니다. 클러스터에서 명령으로만 새로 만듭니다.</p>
          ) : (
            <Confirm label={local ? "비밀번호 없애기" : "연결 끊기"} name={user.name} warning="바로 로그아웃되고, 새 초대 링크로 다시 만들 때까지 로그인할 수 없습니다." run={() => api.accessChange("DELETE", `/users/${encodeURIComponent(user.id)}/identity`)} />
          )
        ) : (
          <>
            <p>초대 링크를 이 사람에게만 보내세요. 링크를 가진 사람이 이 사용자로 로그인하게 됩니다. 24시간 동안 한 번만 쓸 수 있고, 새로 만들면 전의 링크는 쓸 수 없습니다.</p>
            <button type="button" disabled={change.isPending || user.disabled} onClick={() => change.mutate(create)} className={BUTTON}>
              {link ? "새 초대 링크 만들기" : "초대 링크 만들기"}
            </button>
          </>
        )}
        {link && !user.linked ? (
          <div className="flex w-full flex-wrap gap-2">
            <input readOnly aria-label="초대 링크" value={link} onFocus={(e) => e.target.select()} className={`${FIELD} flex-1 font-mono`} />
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(link).then(() => setCopied(true), () => setCopied(false));
              }}
              className={BUTTON}
            >
              {copied ? "복사했습니다" : "복사"}
            </button>
            <p>이 화면을 벗어나면 다시 볼 수 없습니다.</p>
          </div>
        ) : null}
        <Failure error={change.error} />
      </div>
    </Section>
  );
}

type Making = { unit: string; what: "unit" | Kind };
const MAKE: ReadonlyArray<{ what: Making["what"]; label: string; permission: string; path: string }> = [
  { what: "user", label: "사용자", permission: "user.create", path: "/users" },
  { what: "group", label: "그룹", permission: "group.create", path: "/groups" },
  { what: "unit", label: "하위 영역", permission: "unit.create", path: "/units" },
];

function UnitBlock({ unit, depth, d, selected, onSelect }: { unit: AccessUnit; depth: number; d: AccessDirectory; selected: string; onSelect: (kind: Kind, id: string) => void }) {
  const [open, setOpen] = useState<"closed" | "menu" | "rename" | Making["what"]>("closed");
  const makes = MAKE.filter((m) => unit.can.includes(m.permission));
  const rename = unit.can.includes("unit.update");
  const remove = unit.can.includes("unit.delete") && unit.parent !== "";
  const close = () => setOpen("closed");
  const making = MAKE.find((m) => m.what === open);
  const path = `/units/${encodeURIComponent(unit.id)}`;
  const items = [
    ...d.groups.filter((g) => g.unit === unit.id).map((g) => ({ kind: "group" as const, id: g.id, name: g.name, note: "그룹" })),
    ...d.users.filter((u) => u.unit === unit.id).map((u) => ({ kind: "user" as const, id: u.id, name: u.name, note: u.root ? "최고 관리자" : u.disabled ? "사용 중지" : "사용자" })),
  ];
  return (
    <section aria-label={`${unit.name} 영역`} style={{ marginLeft: Math.min(depth, 4) * 14 }} className="rounded-lg border border-line bg-surface">
      <div className="flex min-h-11 items-center justify-between gap-2 px-4 py-1.5">
        <h3 className="min-w-0 truncate text-sm font-bold text-ink">{unit.name}</h3>
        {makes.length > 0 || rename || remove ? (
          <button type="button" aria-expanded={open !== "closed"} aria-label={`${unit.name} 영역 관리`} onClick={() => setOpen(open === "closed" ? "menu" : "closed")} className={`${BUTTON} h-8`}>
            관리
          </button>
        ) : null}
      </div>
      {open === "closed" ? null : (
        <div className="border-t border-line bg-raised px-4 py-3">
          {making ? (
            <NameForm key={making.what} label={`새 ${making.label} 이름`} submit="만들기" onDone={close} run={(name) => api.accessChange("POST", making.path, { unit: unit.id, name })} />
          ) : open === "rename" ? (
            <NameForm label="새 영역 이름" initial={unit.name} submit="저장" onDone={close} run={(name) => api.accessChange("PUT", `${path}/name`, { name })} />
          ) : (
            <div className="flex flex-wrap gap-2">
              {makes.map((m) => (
                <button key={m.what} type="button" onClick={() => setOpen(m.what)} className={BUTTON}>
                  {m.label} 만들기
                </button>
              ))}
              {rename ? (
                <button type="button" onClick={() => setOpen("rename")} className={BUTTON}>
                  이름 바꾸기
                </button>
              ) : null}
              {remove ? <Confirm label="영역 삭제" name={unit.name} warning="비어 있는 영역만 지울 수 있습니다." run={() => api.accessChange("DELETE", path)} /> : null}
            </div>
          )}
        </div>
      )}
      {items.length > 0 ? (
        <ul className="border-t border-line py-1">
          {items.map((v) => (
            <li key={v.id}>
              <button
                type="button"
                aria-current={selected === `${v.kind}:${v.id}` ? "true" : undefined}
                onClick={() => onSelect(v.kind, v.id)}
                className={`flex min-h-10 w-full items-center justify-between gap-3 px-4 py-1.5 text-left text-base ${selected === `${v.kind}:${v.id}` ? "bg-accent-soft font-bold text-accent" : "text-ink hover:bg-raised"}`}
              >
                <span className="min-w-0 truncate">{v.name}</span>
                <span className="shrink-0 text-xs font-medium text-ink-3">{v.note}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Manage({ me, d, selected, onSelect }: { me: AccessMe; d: AccessDirectory; selected: string; onSelect: (kind: Kind, id: string) => void }) {
  if (d.units.length === 0) return <EmptyState title="관리할 수 있는 사용자나 그룹이 없습니다" hint="관리 권한을 받으면 여기에 나옵니다." />;
  const [kind, id] = selected.split(":", 2);
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]">
      <div className="flex flex-col gap-3">
        {unitRows(d.units).map(({ unit, depth }) => (
          <UnitBlock key={unit.id} unit={unit} depth={depth} d={d} selected={selected} onSelect={onSelect} />
        ))}
      </div>
      {id && (kind === "user" || kind === "group") ? (
        <Detail key={selected} me={me} d={d} kind={kind} id={id} />
      ) : (
        <EmptyState title="사용자나 그룹을 고르세요" hint="가진 권한을 보고, 주거나 거둘 수 있습니다." />
      )}
    </div>
  );
}

/** 사용자·그룹·권한 관리. 버튼은 안내일 뿐이고, 할 수 있는지는 서버가 다시 판정한다. */
export default function AccessPage() {
  const [params, setParams] = useSearchParams();
  const me = useQuery(accessMeQuery());
  const directory = useQuery(accessDirectoryQuery());
  const error = me.error ?? directory.error;
  if (error) {
    return (
      <ErrorState
        error={error}
        onRetry={() => {
          void me.refetch();
          void directory.refetch();
        }}
      />
    );
  }
  if (!me.data || !directory.data) return <SkeletonRows />;

  const tabs: ReadonlyArray<{ key: Tab; label: string }> = [
    { key: "manage", label: "사용자와 그룹" },
    { key: "mine", label: "내 권한" },
    ...(me.data.root ? [{ key: "audit" as const, label: "감사 기록" }] : []),
  ];
  const fallback: Tab = directory.data.units.length > 0 ? "manage" : "mine";
  const tab = tabs.find((t) => t.key === params.get("view"))?.key ?? fallback;
  const patch = (name: string, value: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set(name, value);
      return next;
    });

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-5 p-4 sm:p-6">
        <div className="flex flex-wrap gap-1" role="group" aria-label="보기">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={tab === t.key}
              onClick={() => patch("view", t.key)}
              className={`h-9 rounded-md px-3 text-sm font-bold ${tab === t.key ? "bg-ink text-surface" : "text-ink-2 hover:bg-raised"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tab === "manage" ? <Manage me={me.data} d={directory.data} selected={params.get("subject") ?? ""} onSelect={(kind, id) => patch("subject", `${kind}:${id}`)} /> : null}
        {tab === "mine" ? <Mine me={me.data} units={directory.data.units} /> : null}
        {tab === "audit" ? <Audit me={me.data} directory={directory.data} /> : null}
      </div>
    </div>
  );
}
