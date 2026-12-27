import { Clusters } from "./Clusters";
import { GitHubLink } from "./GitHubLink";
import { Integrations } from "./Integrations";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useSearchParams } from "react-router";
import { ApiError, api } from "../../api/client";
import { accessDirectoryQuery, accessMeQuery, accessRequestsQuery, meQuery } from "../../api/queries";
import type { AccessDirectory, AccessGrant, AccessMe, AccessUnit, AccessUser } from "../../api/types";
import { Combobox } from "../../components/Combobox";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { abilitiesOf, dependents, grantsOf, hasFeature, KIND_TEXT, presence, type Kind } from "../../lib/access";
import { MoreIcon } from "../../components/icons";
import { useNow } from "../../lib/clock";
import { formatRelative } from "../../lib/time";
import { getRefresh, pollInterval } from "../../lib/refresh";
import { useChange } from "../../lib/useChange";
import { BinderStatus } from "./BinderStatus";
import { CheckPanel } from "./CheckPanel";
import { EditorSheet } from "./EditorSheet";
import { Tokens } from "./Tokens";
import { ChatLinks } from "./ChatLinks";
import { GitHubAccounts } from "./GitHubAccounts";
import { GrantGroups } from "./GrantGroups";
import { Requests } from "./Requests";
import { Directory, PresenceDot } from "./Directory";
import { PolicyEditor } from "./PolicyEditor";
import { AssignForm, Assignments, Roles } from "./Roles";
import { BUTTON, Confirm, Failure, FIELD, GrantRow, NameForm, PRIMARY } from "./parts";

const LINK_TABS: ReadonlySet<string> = new Set(["clusters", "github", "integrations"]);

type Tab = "manage" | "roles" | "mine" | "requests" | "clusters" | "github" | "integrations";
const PATH: Record<Kind, string> = { user: "/users", group: "/groups" };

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
  const now = useNow();
  const tokens = (
    <>
      <Tokens user={me.id} name="내" canCreate canRevoke now={now} />
      <ChatLinks />
      <GitHubAccounts />
    </>
  );
  if (me.root) {
    return (
      <div className="flex flex-col gap-3">
        <EmptyState title="최고 관리자입니다" hint="권한을 따로 받지 않아도 시스템과 KubeScope의 네임스페이스를 포함해 모든 곳에서 모든 기능을 쓸 수 있습니다. Secret 은 예외로, 최고 관리자도 권한을 받아야 봅니다." />
        {tokens}
      </div>
    );
  }
  const ask = (
    <Link to="/access?view=requests" className={BUTTON}>
      필요한 권한 요청하기
    </Link>
  );
  if (me.grants.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3">
        <EmptyState title="받은 권한이 없습니다" hint="필요한 권한을 정해 요청하면 그 권한을 줄 수 있는 관리자가 승인합니다." />
        {ask}
        {tokens}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Section title={`내 권한 ${me.grants.length}개`}>
        <GrantGroups grants={me.grants.map((g, i) => ({ ...g, id: g.id ?? `mine-${i}` }))} catalog={me.catalog} units={units} />
      </Section>
      <div>{ask}</div>
      {tokens}
    </div>
  );
}

function Members({ d, kind, id, unitOf }: { d: AccessDirectory; kind: Kind; id: string; unitOf: (id: string) => AccessUnit | undefined }) {
  const [add, setAdd] = useState("");
  const [moving, setMoving] = useState("");
  const change = useChange();
  const other: Kind = kind === "group" ? "user" : "group";
  const all = kind === "group" ? d.users : d.groups;
  const linked = new Set(d.members.filter((m) => m[kind] === id).map((m) => m[other]));
  const body = (otherId: string) => (kind === "group" ? { group: id, user: otherId } : { group: otherId, user: id });
  const self = kind === "group" ? d.groups.find((g) => g.id === id) : d.users.find((u) => u.id === id);
  const may = (p: string, unit: string) => Boolean(unitOf(unit)?.can.includes(p) && self && unitOf(self.unit)?.can.includes(p));
  const candidates = all.filter((v) => !linked.has(v.id) && may("group.member.add", v.unit));
  const option = (v: { id: string; name: string; unit: string }) => ({ value: v.id, label: v.name, note: unitOf(v.unit)?.name ?? "" });
  const title = kind === "group" ? "구성원" : "들어 있는 그룹";
  return (
    <Section title={`${title} ${linked.size}${kind === "group" ? "명" : "개"}`}>
      {linked.size === 0 ? <p className="px-5 py-4 text-sm text-ink-3">없습니다.</p> : null}
      <ul className="divide-y divide-line">
        {all.filter((v) => linked.has(v.id)).map((v) => {
          const removable = may("group.member.remove", v.unit);
          return (
            <li key={v.id} className="flex flex-col gap-2 px-5 py-2.5 text-base text-ink">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-all">{v.name}</span>
                {removable ? (
                  <span className="flex flex-wrap items-center gap-2">
                    {kind === "user" && candidates.length > 0 ? (
                      <button type="button" aria-label={`${v.name}에서 다른 그룹으로 옮기기`} aria-expanded={moving === v.id} onClick={() => setMoving(moving === v.id ? "" : v.id)} className={BUTTON}>
                        옮기기
                      </button>
                    ) : null}
                    <Confirm label="빼기" name={v.name} warning="이 그룹으로 받은 권한을 더 이상 쓸 수 없습니다." run={() => api.accessChange("DELETE", "/members", body(v.id))} />
                  </span>
                ) : null}
              </div>
              {moving === v.id ? (
                <div className="flex flex-col gap-1">
                  <Combobox
                    label={`${v.name} 대신 들어갈 그룹`}
                    placeholder="옮길 그룹 검색"
                    value=""
                    options={candidates.map(option)}
                    className="max-w-[320px]"
                    onChange={(to) => change.mutate(() => api.accessChange("POST", "/members/move", { user: id, from: v.id, to }), { onSuccess: () => setMoving("") })}
                  />
                  <p className="text-xs text-ink-3">고르면 바로 옮깁니다. 이 그룹의 권한은 없어지고 새 그룹의 권한을 받습니다.</p>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {candidates.length > 0 || change.error ? (
        <form
          className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate(() => api.accessChange("POST", "/members", body(add)), { onSuccess: () => setAdd("") });
          }}
        >
          <Combobox label={`추가할 ${KIND_TEXT[other]}`} placeholder={`${KIND_TEXT[other]} 이름 검색`} value={add} options={candidates.map(option)} onChange={setAdd} className="max-w-[320px] flex-1" />
          <button type="submit" disabled={!add || change.isPending} className={BUTTON}>
            추가
          </button>
          <Failure error={change.error} />
        </form>
      ) : null}
    </Section>
  );
}

type Part = "grants" | "check" | "login" | "members";

function Detail({ me, d, now, kind, id }: { me: AccessMe; d: AccessDirectory; now: number; kind: Kind; id: string }) {
  const [params, setParams] = useSearchParams();
  const [renaming, setRenaming] = useState(false);
  const [giving, setGiving] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [view, setView] = useState<"group" | "list">("group");
  const toggle = useChange();
  const unitOf = (u: string) => d.units.find((v) => v.id === u);
  const user = kind === "user" ? d.users.find((u) => u.id === id) : undefined;
  const item = user ?? d.groups.find((g) => kind === "group" && g.id === id);
  if (!item) return <EmptyState title="찾을 수 없습니다" hint="지워졌거나 볼 권한이 없습니다." />;
  const can = (p: string) => unitOf(item.unit)?.can.includes(p) ?? false;
  const path = `${PATH[kind]}/${encodeURIComponent(id)}`;
  // 역할로 받은 권한은 할당 아래에 보이고 따로 거두지 않는다
  const grants = grantsOf(d, kind, id).filter((g) => !g.assignment);
  const assignments = (d.assignments ?? []).filter((a) => a[kind] === id);
  const membersOf = kind === "group" ? d.members.filter((m) => m.group === id).length : d.members.filter((m) => m.user === id).length;
  const parts: { key: Part; label: string }[] = [
    { key: "grants", label: "권한" },
    ...(user && !user.root ? [{ key: "check" as const, label: "할 수 있는지 확인" }] : []),
    ...(user && (can("user.invite") || me.root || can("user.disable")) ? [{ key: "login" as const, label: "로그인과 토큰" }] : []),
    { key: "members", label: `${kind === "group" ? "구성원" : "들어 있는 그룹"} ${membersOf}` },
  ];
  const asked = params.get("part");
  const part: Part = parts.find((t) => t.key === asked)?.key ?? "grants";
  const go = (v: Part) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v === "grants") n.delete("part");
        else n.set("part", v);
        return n;
      },
      { replace: true },
    );
  const revokeWarning = (g: AccessGrant) => {
    const n = dependents(d.grants, g.id ?? "");
    return n > 0 ? `여기서 나온 권한도 사라집니다 (보이는 것만 ${n}개).` : "여기서 나온 권한이 있으면 함께 사라집니다.";
  };
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 rounded-lg border border-line bg-surface px-5 py-4">
        <div className="min-w-0">
          <p className="text-xs text-ink-3">{`${KIND_TEXT[kind]} · ${unitOf(item.unit)?.name ?? ""}`}</p>
          <h2 className="flex flex-wrap items-center gap-2 text-xl font-bold break-all text-ink">
            {item.name}
            {user?.root ? <span className="rounded-full bg-accent-soft px-2 py-px text-xs font-bold text-accent">최고 관리자</span> : null}
            {user?.disabled ? <span className="rounded-full bg-st-unknown-soft px-2 py-px text-xs font-bold text-st-unknown">사용 중지</span> : null}
          </h2>
          {user ? <PresenceText user={user} now={now} /> : null}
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
            {user && me.root ? (
              <Link to={`/audit?kind=all&actor=${encodeURIComponent(user.id)}`} className={BUTTON}>
                감사 기록 보기
              </Link>
            ) : null}
            {(user && (user.sessions ?? 0) > 0 && (can("user.disable") || user.id === me.id)) || (user && can("user.disable")) || can(`${kind}.delete`) ? (
              <details className="relative">
                <summary aria-label="더 보기" title="더 보기" className={`${BUTTON} w-9 cursor-pointer list-none justify-center px-0 [&::-webkit-details-marker]:hidden`}>
                  <MoreIcon />
                </summary>
                <div className="absolute right-0 z-20 mt-1 flex w-80 flex-col items-start gap-2 rounded-lg border border-line bg-surface p-2.5 shadow-pop">
                  {user && (user.sessions ?? 0) > 0 && (can("user.disable") || user.id === me.id) ? (
                    <Confirm
                      label="강제 로그아웃"
                      name={item.name}
                      warning={user.id === me.id ? "이 화면을 포함해 내 모든 세션이 끝나고 다시 로그인해야 합니다." : "모든 세션을 바로 끝냅니다. 열려 있는 터미널과 로그 이어보기도 닫힙니다. 로그인 수단은 그대로라 다시 로그인할 수 있습니다. 막으려면 사용 중지를 쓰세요."}
                      run={() => api.accessChange("DELETE", `${path}/sessions`)}
                    />
                  ) : null}
                  {user && can("user.disable") ? (
                    user.disabled ? (
                      <button type="button" disabled={toggle.isPending} onClick={() => toggle.mutate(() => api.accessChange("PUT", `${path}/disabled`, { disabled: false }))} className={BUTTON}>
                        다시 사용
                      </button>
                    ) : (
                      <Confirm label="사용 중지 (차단)" name={item.name} warning="바로 로그아웃되고, 다시 사용으로 바꿀 때까지 로그인할 수 없습니다. 이 사람이 다른 사람에게 나눠 준 권한은 남습니다." run={() => api.accessChange("PUT", `${path}/disabled`, { disabled: true })} />
                    )
                  ) : null}
                  {can(`${kind}.delete`) ? (
                    <Confirm label="삭제" name={item.name} warning={`이 ${KIND_TEXT[kind]}의 권한과 거기서 나온 권한도 모두 사라집니다.`} run={() => api.accessChange("DELETE", path)} />
                  ) : null}
                </div>
              </details>
            ) : null}
            <Failure error={toggle.error} />
          </div>
        )}
      </div>

      {!user?.root ? <Abilities d={d} me={me} kind={kind} id={id} /> : null}

      <div role="tablist" aria-label={`${item.name} 자세히`} className="flex gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
        {parts.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={part === t.key}
            onClick={() => go(t.key)}
            className={`-mb-px inline-flex h-10 shrink-0 items-center border-b-2 px-3 text-sm font-semibold ${part === t.key ? "border-ink font-bold text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {part === "grants" ? (
        <>
      {!user?.root && (assignments.length > 0 || (can("grant.create") && (d.roles ?? []).length > 0)) ? (
        <Section
          title={`역할 ${assignments.length}개`}
          action={
            can("grant.create") && (d.roles ?? []).length > 0 ? (
              <button type="button" onClick={() => setAssigning(true)} className={PRIMARY}>
                역할 할당
              </button>
            ) : null
          }
        >
          {assigning ? (
            <EditorSheet title={`${item.name}에게 역할 할당`} size="md" onClose={() => setAssigning(false)}>
              <AssignForm me={me} d={d} who={item.name} subject={kind === "user" ? { user: id } : { group: id }} onDone={() => setAssigning(false)} />
            </EditorSheet>
          ) : null}
          {assignments.length === 0 ? <p className="px-5 py-4 text-sm text-ink-3">받은 역할이 없습니다. 역할 할당으로 미리 만든 권한 묶음을 한 번에 줄 수 있습니다.</p> : <Assignments me={me} d={d} items={assignments} canRevoke={can("grant.revoke")} />}
        </Section>
      ) : null}

      <Section
        title={user?.root ? `모든 권한 (Secret 은 받은 것만${grants.length > 0 ? `, 받은 권한 ${grants.length}개` : ""})` : assignments.length > 0 ? `직접 받은 권한 ${grants.length}개` : `권한 ${grants.length}개`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {grants.length > 0 ? (
              <div role="group" aria-label="권한 보기 방식" className="flex rounded-md border border-line-strong p-0.5">
                {(
                  [
                    ["group", "묶어 보기"],
                    ["list", "하나씩 보기"],
                  ] as const
                ).map(([v, label]) => (
                  <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} className={`h-7 rounded px-2.5 text-xs font-bold ${view === v ? "bg-raised text-ink ring-1 ring-line-strong" : "text-ink-2 hover:bg-raised"}`}>
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
            {can("grant.create") ? (
              <button type="button" onClick={() => setGiving(true)} className={PRIMARY}>
                권한 주기·고치기
              </button>
            ) : null}
          </div>
        }
      >
        {giving ? (
          <EditorSheet title={`${item.name}에게 권한 주기·고치기`} onClose={() => setGiving(false)}>
            <PolicyEditor me={me} units={d.units} target={kind === "user" ? { user: id } : { group: id }} existing={grants} canRevoke={can("grant.revoke")} onDone={() => setGiving(false)} />
          </EditorSheet>
        ) : null}
        {user?.root ? (
          <p className="px-5 py-4 text-sm text-ink-2">
            최고 관리자는 권한을 따로 받지 않아도 시스템과 KubeScope의 네임스페이스를 포함해 모든 곳에서 모든 기능을 쓸 수 있습니다. 새 네임스페이스에도 자동으로 적용됩니다.
            Secret 만은 예외로, 최고 관리자도 권한 주기로 받아야 봅니다. 시스템과 KubeScope의 네임스페이스의 Secret 은 받아도 볼 수 없습니다.
          </p>
        ) : null}
        {user?.root && grants.length > 0 ? (
          <p className="px-5 pb-3 text-sm text-ink-3">아래 권한 가운데 Secret 권한만 효과가 있습니다. 나머지는 최고 관리자가 되기 전에 받았거나 예전 방식으로 받은 것이라 거두어도 됩니다.</p>
        ) : null}
        {grants.length === 0 && !user?.root ? <p className="px-5 py-4 text-sm text-ink-3">내가 볼 수 있는 권한이 없습니다. 권한 주기·고치기로 줄 수 있습니다.</p> : null}
        {view === "group" ? (
          <GrantGroups
            grants={grants}
            catalog={me.catalog}
            units={d.units}
            {...(can("grant.revoke") ? { revoke: { warning: revokeWarning, run: (g: AccessGrant) => api.accessChange("DELETE", `/grants/${encodeURIComponent(g.id ?? "")}`) } } : {})}
          />
        ) : (
          <ul className="divide-y divide-line">
            {grants.map((g) => (
              <GrantRow key={g.id} grant={g} catalog={me.catalog} units={d.units}>
                {can("grant.revoke") ? (
                  <Confirm
                    label="거두기"
                    name={me.catalog.find((p) => p.id === g.permission)?.label ?? g.permission}
                    warning={revokeWarning(g)}
                    run={() => api.accessChange("DELETE", `/grants/${encodeURIComponent(g.id ?? "")}`)}
                  />
                ) : null}
              </GrantRow>
            ))}
          </ul>
        )}
      </Section>
        </>
      ) : part === "check" && user ? (
        <Section title="할 수 있는지 확인 (dry-run)">
          <CheckPanel me={me} units={d.units} user={user.id} />
        </Section>
      ) : part === "login" && user ? (
        <>
          {can("user.invite") ? <Identity user={user} /> : null}
      {user && (me.root || can("user.disable")) ? (
            <Tokens user={user.id} name={item.name} canCreate={me.root} canRevoke now={now} />
          ) : null}
        </>
      ) : (
        <Members key={`${kind}-${id}`} d={d} kind={kind} id={id} unitOf={unitOf} />
      )}
    </div>
  );
}

/** 할 수 있는 일: 직접·역할·그룹으로 받은 권한을 범위마다 보기·바꾸기로. 자세한 판정은 아래 dry-run 으로. */
function Abilities({ d, me, kind, id }: { d: AccessDirectory; me: AccessMe; kind: Kind; id: string }) {
  const a = abilitiesOf(d, kind, id, me.catalog);
  const parts = [a.roles > 0 ? `역할 ${a.roles}개` : "", a.direct > 0 ? `직접 받은 권한 ${a.direct}개` : "", a.groups > 0 ? `그룹 ${a.groups}개` : ""].filter(Boolean);
  return (
    <section aria-label="할 수 있는 일" className="rounded-lg border border-line bg-surface px-5 py-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-ink">할 수 있는 일</h3>
        <span className="text-xs text-ink-3">{parts.length > 0 ? `${parts.join(" · ")}을 합친 결과 · 내가 볼 수 있는 권한만` : "받은 권한이 없습니다"}</span>
      </div>
      {a.items.length === 0 ? (
        <p className="text-sm text-ink-3">어디에서도 리소스를 보거나 바꿀 수 없습니다.</p>
      ) : (
        <ul className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {a.items.map((x) => (
            <li key={x.where} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-line pb-1.5">
              <span className="truncate font-mono text-ink">{x.where}</span>
              <span className={`shrink-0 font-semibold ${x.change ? "text-st-degraded" : "text-ink-2"}`}>{[x.view ? "보기" : "", x.change ? "바꾸기" : ""].filter(Boolean).join(" · ")}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 접속 상태: 접속 중, 로그인 유지 중(한동안 요청 없음), 로그아웃. */
function PresenceText({ user, now }: { user: AccessUser; now: number }) {
  const p = presence(user, now);
  const seen = user.seenAt ? formatRelative(Date.parse(user.seenAt), now) : "";
  const text =
    p === "online" ? `접속 중 · 세션 ${user.sessions}개 · 마지막 활동 ${seen}` : p === "idle" ? `로그인 유지 중 · 세션 ${user.sessions}개 · 마지막 활동 ${seen}` : "로그인한 세션 없음";
  return (
    <p className="mt-1 flex items-center gap-2 text-sm text-ink-2">
      {p === "offline" ? null : <PresenceDot user={user} now={now} />}
      {text}
    </p>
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
    <Section title="로그인">
      <div className="flex flex-col gap-3 px-5 py-4 text-sm text-ink-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2 font-semibold text-ink">
              <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${user.linked ? "bg-st-healthy" : "border border-line-strong"}`} />
              {local ? (user.linked ? "비밀번호로 로그인할 수 있습니다" : "아직 로그인할 수 없습니다") : user.linked ? "SSO 계정이 연결되어 있습니다" : "SSO 계정이 아직 연결되지 않았습니다"}
            </p>
            <p className="mt-0.5 text-xs text-ink-3">
              {user.linked && user.root
                ? "최고 관리자의 로그인은 여기서 없앨 수 없습니다. 클러스터에서 명령으로만 새로 만듭니다."
                : user.linked
                  ? "없애면 바로 로그아웃되고, 새 초대 링크로 다시 만들 때까지 로그인할 수 없습니다."
                  : "초대 링크를 이 사람에게만 보내세요. 24시간 동안 한 번만 쓸 수 있고, 새로 만들면 전의 링크는 쓸 수 없습니다."}
            </p>
          </div>
          {user.linked ? (
            user.root ? null : (
              <Confirm label={local ? "비밀번호 없애기" : "연결 끊기"} name={user.name} warning="바로 로그아웃되고, 새 초대 링크로 다시 만들 때까지 로그인할 수 없습니다." run={() => api.accessChange("DELETE", `/users/${encodeURIComponent(user.id)}/identity`)} />
            )
          ) : (
            <button type="button" disabled={change.isPending || user.disabled} onClick={() => change.mutate(create)} className={BUTTON}>
              {link ? "새 초대 링크 만들기" : "초대 링크 만들기"}
            </button>
          )}
        </div>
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

function Manage({ me, d, now, selected, onSelect }: { me: AccessMe; d: AccessDirectory; now: number; selected: string; onSelect: (kind: Kind, id: string) => void }) {
  if (d.units.length === 0) return <EmptyState title="관리할 수 있는 사용자나 그룹이 없습니다" hint="관리 권한을 받으면 여기에 나옵니다." />;
  const [kind, id] = selected.split(":", 2);
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]">
      <Directory d={d} now={now} selected={selected} onSelect={onSelect} />
      {id && (kind === "user" || kind === "group") ? (
        <Detail key={selected} me={me} d={d} now={now} kind={kind} id={id} />
      ) : (
        <EmptyState title="사용자나 그룹을 고르세요" hint="가진 권한을 보고, 주거나 거둘 수 있습니다. 사람을 끌어서 그룹에 놓으면 그룹에 넣거나 옮깁니다." />
      )}
    </div>
  );
}

/** 사용자·그룹·권한 관리. 버튼은 안내일 뿐이고, 할 수 있는지는 서버가 다시 판정한다. */
export default function AccessPage() {
  const [params, setParams] = useSearchParams();
  // 쿠버네티스 권한은 준 뒤에 관리기가 적용하므로 계속 다시 받는다. me 는 모든 화면이 쓰므로 여기에서만 주기를 정한다.
  const refetchInterval = () => pollInterval(getRefresh(), null, "fast");
  const me = useQuery({ ...accessMeQuery(), refetchInterval });
  const directory = useQuery({ ...accessDirectoryQuery(), refetchInterval });
  // 탭에 붙이는 숫자: 내가 결정할 요청의 수
  const requests = useQuery({ ...accessRequestsQuery(), refetchInterval: 30_000 });
  const pending = requests.data?.items.filter((r) => r.canDecide).length ?? 0;
  // 잠깐 실패했다고 화면을 바꾸면 쓰던 내용이 사라진다. 볼 권한을 잃었으면 받은 것도 보여 주지 않는다.
  const error = [me, directory].find((q) => q.error && (!q.data || (q.error instanceof ApiError && [401, 403].includes(q.error.status))))?.error;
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
  if (!me.data) return <SkeletonRows />;
  // 사람과 권한 목록이 늦어도 탭은 바로 보인다
  const d = directory.data;
  const manages = d ? d.units.length > 0 : me.data.root;

  // 메뉴의 "연결" 로 들어오면 바깥과 잇는 것만, "권한" 으로 들어오면 사람과 권한만 보인다.
  const linkTabs: ReadonlyArray<{ key: Tab; label: string }> = [
    ...(hasFeature(me.data, "setting.github") ? [{ key: "github" as const, label: "저장소 (GitHub)" }] : []),
    ...(hasFeature(me.data, "setting.clusters") ? [{ key: "clusters" as const, label: "클러스터" }] : []),
    ...(me.data.root ? [{ key: "integrations" as const, label: "연동" }] : []),
  ];
  const links = linkTabs.length > 0 && LINK_TABS.has(params.get("view") ?? "");
  const tabs: ReadonlyArray<{ key: Tab; label: string }> = links
    ? linkTabs
    : [
        { key: "manage", label: "사용자와 그룹" },
        ...(manages ? [{ key: "roles" as const, label: "역할" }] : []),
        { key: "requests", label: "권한 요청" },
        { key: "mine", label: "내 권한" },
      ];
  // 감사 기록은 따로 된 화면으로 옮겼다 (예전 링크: 사람 조건을 들고 간다)
  if (params.get("view") === "audit") {
    const actor = params.get("actor");
    return <Navigate replace to={`/audit?kind=all${actor ? `&actor=${encodeURIComponent(actor)}` : ""}`} />;
  }
  const fallback: Tab = links ? (linkTabs[0]?.key ?? "mine") : manages ? "manage" : "mine";
  const tab = tabs.find((t) => t.key === params.get("view"))?.key ?? fallback;
  const patch = (name: string, value: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set(name, value);
      return next;
    });

  return (
    <div className="h-full overflow-y-auto">
      <div className="flex flex-col gap-5 p-4 sm:p-6">
        <div className="flex flex-wrap gap-x-5 border-b border-line" role="group" aria-label="보기">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={tab === t.key}
              aria-label={t.key === "requests" && pending > 0 ? `권한 요청 (${pending})` : undefined}
              onClick={() => patch("view", t.key)}
              className={`-mb-px inline-flex h-10 items-center gap-1.5 border-b-2 text-sm font-semibold ${tab === t.key ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
            >
              {t.label}
              {/* 결정할 요청 수는 파란 배지 */}
              {t.key === "requests" && pending > 0 ? <span className="tnum rounded-full bg-accent-soft px-1.5 text-xs font-bold text-accent">{pending}</span> : null}
            </button>
          ))}
        </div>
        {me.data.root && !LINK_TABS.has(tab) ? <BinderStatus live={me.data.live ?? false} /> : null}
        {!d && !LINK_TABS.has(tab) ? <SkeletonRows /> : null}
        {d && tab === "manage" ? <Manage me={me.data} d={d} now={directory.dataUpdatedAt} selected={params.get("subject") ?? ""} onSelect={(kind, id) => patch("subject", `${kind}:${id}`)} /> : null}
        {d && tab === "roles" ? <Roles me={me.data} d={d} /> : null}
        {d && tab === "mine" ? <Mine me={me.data} units={d.units} /> : null}
        {d && tab === "requests" ? <Requests me={me.data} units={d.units} /> : null}
        {tab === "clusters" ? <Clusters /> : null}
        {tab === "github" ? <GitHubLink /> : null}
        {tab === "integrations" ? <Integrations /> : null}
      </div>
    </div>
  );
}
