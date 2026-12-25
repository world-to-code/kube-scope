import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { metaQuery } from "../../api/queries";
import type { AccessAssignment, AccessDirectory, AccessMe, AccessPermission, AccessPreview, AccessRole, AccessScope, AccessStatement, AccessUnit, RoleCheck } from "../../api/types";
import { Combobox } from "../../components/Combobox";
import { EmptyState } from "../../components/States";
import { ANY, givable, grantScopeText, unitRows, without } from "../../lib/access";
import { useNow } from "../../lib/clock";
import { errorMessage } from "../../lib/errors";
import { ASSIGN_NS, emptyCluster, formatPolicy, inUnit, MAX_CHANGE_MS, missing, parsePolicy, PROTECTED, target, toDocument, type PolicyFormat } from "../../lib/policy";
import { formatFull, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { YamlEditor } from "../../components/YamlEditor";
import { EditorSheet } from "./EditorSheet";
import { GrantGroups } from "./GrantGroups";
import { StatementFields } from "./PolicyEditor";
import { EXPIRY, localTime, pill } from "./form";
import { BUTTON, Confirm, Failure, FIELD, PRIMARY, Row, SheetFooter } from "./parts";

const RESULT: Record<AccessPreview["result"], string> = { ok: "담을 수 있음", forbidden: "내가 나눠 줄 수 없음", invalid: "올바르지 않음" };
const GIVE: Record<AccessPreview["result"], string> = { ok: "줄 수 있음", forbidden: "줄 권한이 없음", invalid: "올바르지 않음" };

const inRole = (): AccessScope => ({ ...target(), namespace: ASSIGN_NS });
const everything = (): AccessScope => ({ namespace: ASSIGN_NS, group: ANY, resource: ANY, name: ANY });
const kind = (group: string, resource: string, key?: string): AccessScope => ({ namespace: ASSIGN_NS, group, resource, name: ANY, ...(key ? { key } : {}) });

/** 처음 만들 때 고를 수 있는 예. 네임스페이스는 할당할 때 정한다. */
const TEMPLATES: ReadonlyArray<{ title: string; hint: string; statements: AccessStatement[] }> = [
  {
    title: "보기 전용",
    hint: "모든 종류를 보고, 이벤트와 변경 이력까지",
    statements: [{ actions: ["resource.view", "resource.events", "resource.history"], resources: [everything()], delegable: false }],
  },
  {
    title: "개발자",
    hint: "보기 전용 + 로그, 사용량, YAML, ConfigMap 값",
    statements: [
      { actions: ["resource.view", "resource.events", "resource.history", "resource.yaml.view"], resources: [everything()], delegable: false },
      { actions: ["pod.logs", "pod.metrics"], resources: [kind("", "pods")], delegable: false },
      { actions: ["configmap.values.view"], resources: [kind("", "configmaps", ANY)], delegable: false },
    ],
  },
  {
    title: "운영자",
    hint: "개발자 + 재시작과 크기 조정 (할당할 때 만료 필수)",
    statements: [
      { actions: ["resource.view", "resource.events", "resource.history", "resource.yaml.view"], resources: [everything()], delegable: false },
      { actions: ["pod.logs", "pod.metrics"], resources: [kind("", "pods")], delegable: false },
      { actions: ["configmap.values.view"], resources: [kind("", "configmaps", ANY)], delegable: false },
      { actions: ["workload.restart"], resources: [kind("apps", "deployments"), kind("apps", "statefulsets"), kind("apps", "daemonsets")], delegable: false },
      { actions: ["workload.scale"], resources: [kind("apps", "deployments"), kind("apps", "statefulsets")], delegable: false },
    ],
  },
];

/** 역할 항목의 범위. {namespace} 는 할당할 때 정하는 네임스페이스로 읽는다. */
function roleScopeText(permission: string, scope: AccessScope, catalog: readonly AccessPermission[], units: readonly AccessUnit[]): string {
  if (scope.namespace !== ASSIGN_NS) return grantScopeText(permission, scope, catalog, units);
  return grantScopeText(permission, { ...scope, namespace: "@" }, catalog, units).replace(/^@/, "할당할 때 정한 네임스페이스");
}

const changes = (statements: readonly AccessStatement[], catalog: readonly AccessPermission[]) => statements.some((s) => s.actions.some((a) => catalog.find((p) => p.id === a)?.change));

/** 역할을 받은 대상의 이름. */
function subjectName(a: AccessAssignment, d: AccessDirectory): string {
  if (a.user) return d.users.find((u) => u.id === a.user)?.name ?? "사용자";
  return `${d.groups.find((g) => g.id === a.group)?.name ?? "그룹"} (그룹)`;
}

/** 역할 표의 "할 수 있는 것": 동작 이름 셋까지, 나머지는 수 */
function roleSummary(r: AccessRole, catalog: readonly AccessPermission[]): string {
  const labels = [...new Set(r.statements.flatMap((st) => st.actions))].map((id) => catalog.find((p) => p.id === id)?.label ?? id);
  return labels.length <= 3 ? labels.join(" · ") : `${labels.slice(0, 3).join(" · ")} 외 ${labels.length - 3}`;
}

/** 역할 표의 "네임스페이스": 할당할 때 정함, 모든 네임스페이스, 클러스터 범위, 영역, 이름들 */
function roleWhere(r: AccessRole, units: readonly AccessUnit[]): string {
  if (r.placeholder) return "할당할 때";
  const all = new Set(
    r.statements.flatMap((st) => st.resources.map((sc) => (sc.unit ? `${units.find((u) => u.id === sc.unit)?.name ?? "관리"} 영역` : sc.namespace === ANY ? "모든 네임스페이스" : sc.namespace === "" ? "클러스터" : sc.namespace))),
  );
  return [...all].join(", ") || "—";
}

/** 역할 표의 "받은 대상": 그룹 수 · 사람 수 */
function holders(assignments: readonly AccessAssignment[]): string {
  const groups = assignments.filter((a) => a.group).length;
  const people = assignments.length - groups;
  return [groups ? `그룹 ${groups}` : "", people ? `사람 ${people}` : ""].filter(Boolean).join(" · ") || "없음";
}

const nsText = (namespaces: readonly string[]) => namespaces.map((ns) => (ns === ANY ? "모든 네임스페이스" : ns)).join(", ");

function untilText(expires: string | undefined): string {
  const at = parseTime(expires);
  return at === null ? "만료 없음" : `${formatFull(at)}까지`;
}

/** 역할의 항목을 한 줄씩: 동작들 → 대상. */
function RoleItems({ role, me, units }: { role: AccessRole; me: AccessMe; units: readonly AccessUnit[] }) {
  const label = (id: string) => me.catalog.find((p) => p.id === id)?.label ?? id;
  return (
    <ul className="flex flex-col gap-1.5">
      {role.statements.map((s, i) => (
        <li key={i} className="text-sm">
          <span className="font-semibold text-ink">{s.actions.map(label).join(", ")}</span>
          {s.delegable ? <span className="ml-1.5 rounded-full bg-accent-soft px-1.5 py-px text-2xs font-bold text-accent">나눠 줄 수 있음</span> : null}
          <ul className="mt-0.5 text-ink-2">
            {s.resources.map((r, j) => (
              <li key={j} className="break-all">
                {roleScopeText(s.actions[0] ?? "", r, me.catalog, units)}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** 역할을 만들거나 고친다. 저장하기 전에 서버에서 항목마다 담을 수 있는지, 받은 사람에게 무엇이 바뀌는지 확인한다. */
export function RoleEditor({ me, d, role, onDone }: { me: AccessMe; d: AccessDirectory; role?: AccessRole; onDone: () => void }) {
  const offered = useMemo(() => givable(me), [me]);
  const ids = new Set(offered.map((p) => p.id));
  const homes = unitRows(d.units).filter(({ unit }) => unit.can.includes("role.manage"));
  const [name, setName] = useState(role?.name ?? "");
  const [description, setDescription] = useState(role?.description ?? "");
  const [unit, setUnit] = useState(role?.unit ?? homes[0]?.unit.id ?? "");
  const [statements, setStatements] = useState<AccessStatement[]>(() => role?.statements ?? [{ actions: [], resources: [inRole()], delegable: false }]);
  const [mode, setMode] = useState<"form" | PolicyFormat>("form");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const [checked, setChecked] = useState<{ body: string; result: RoleCheck } | null>(null);
  const [checking, setChecking] = useState(false);
  const change = useChange();
  const canResource = offered.some((p) => !p.management && !p.cluster);
  const canCluster = offered.some((p) => p.cluster);
  const canManage = offered.some((p) => p.management);

  const reset = () => {
    setChecked(null);
    setProblem("");
  };
  const edit = (next: AccessStatement[]) => {
    setStatements(next);
    reset();
  };
  const current = async (): Promise<AccessStatement[] | null> => {
    if (mode === "form") return statements;
    const parsed = await parsePolicy(text, mode);
    if ("error" in parsed) {
      setProblem(parsed.error);
      return null;
    }
    // 만료는 할당이 정한다
    const next = parsed.statements.map((s) => without(s, "expires"));
    setStatements(next);
    return next;
  };
  const switchTo = async (next: "form" | PolicyFormat) => {
    if (next === mode) return;
    const now = await current();
    if (!now) return;
    reset();
    if (next !== "form") setText(await formatPolicy(now, next));
    setMode(next);
  };
  const check = async () => {
    reset();
    const now = await current();
    if (!now) return;
    if (!name.trim()) return setProblem("역할 이름을 적으세요.");
    if (!role && !unit) return setProblem("역할을 둘 관리 영역을 고르세요.");
    // 바꾸는 동작의 만료는 할당할 때 정하므로 여기서는 묻지 않는다
    const later = new Date(Date.now() + 3600_000).toISOString();
    const lacking = now.map((s) => missing({ ...s, expires: later }, me.catalog)).find((m) => m !== null);
    if (lacking) return setProblem(lacking);
    const body = { ...(role ? { id: role.id } : {}), unit: role?.unit ?? unit, name: name.trim(), description: description.trim(), statements: toDocument(now) };
    setChecking(true);
    try {
      setChecked({ body: JSON.stringify(body), result: await api.roleCheck(body) });
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };
  const save = () => {
    if (!checked) return;
    const { id, ...body } = JSON.parse(checked.body) as { id?: string };
    change.mutate(() => (id ? api.accessChange("PUT", `/roles/${encodeURIComponent(id)}`, body) : api.accessChange("POST", "/roles", body)), { onSuccess: onDone });
  };
  const sync = checked?.result.sync;
  const blocked = sync !== undefined && "denied" in sync;
  const allowed = checked !== null && checked.result.items.every((i) => i.result === "ok") && !blocked;
  const busy = checking || change.isPending;
  const templates = TEMPLATES.filter((t) => t.statements.every((s) => s.actions.every((a) => ids.has(a))));

  return (
    <form
      aria-label={role ? "역할 고치기" : "역할 만들기"}
      className="flex flex-col gap-4 px-4 pt-5 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        void check();
      }}
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm font-semibold text-ink-2">
            역할 이름
            <input value={name} maxLength={100} required onChange={(e) => (setName(e.target.value), reset())} placeholder="예: 데모 개발자" className={`${FIELD} font-normal`} />
          </label>
          {role ? (
            <p className="flex flex-col gap-1 text-sm font-semibold text-ink-2">
              관리 영역
              <span className="flex h-9 items-center font-normal text-ink">{d.units.find((u) => u.id === role.unit)?.name ?? "관리 영역"}</span>
            </p>
          ) : (
            <label className="flex flex-col gap-1 text-sm font-semibold text-ink-2">
              관리 영역 (이 영역과 그 아래의 관리자가 씁니다)
              <select value={unit} onChange={(e) => (setUnit(e.target.value), reset())} className={`${FIELD} font-normal`}>
                {homes.map(({ unit: u, depth }) => (
                  <option key={u.id} value={u.id}>
                    {"　".repeat(depth) + u.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm font-semibold text-ink-2 sm:col-span-2">
            설명 (선택)
            <input value={description} maxLength={500} onChange={(e) => (setDescription(e.target.value), reset())} placeholder="누구에게 주는 역할인지" className={`${FIELD} font-normal`} />
          </label>
        </div>

        <p className="rounded-md bg-sunken px-3 py-2 text-sm text-ink-2">
          대상의 네임스페이스를 <b className="text-ink">할당할 때 정함</b>으로 두면 같은 역할을 네임스페이스마다 줄 수 있습니다. 만료는 할당할 때 정하고, 바꾸는 동작이 들어 있으면 꼭 정해야 합니다. 역할에는 내가 나눠 줄 수 있는 권한만 담을 수 있습니다.
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="입력 방법" className="inline-flex w-fit flex-wrap rounded-md border border-line-strong p-0.5">
            {(
              [
                ["form", "하나씩 고르기"],
                ["yaml", "YAML"],
                ["json", "JSON"],
              ] as const
            ).map(([m, label]) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => void switchTo(m)} className={`h-8 rounded px-3 text-sm font-semibold ${mode === m ? "bg-raised text-ink ring-1 ring-line-strong" : "text-ink-2 hover:bg-raised"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {!role && templates.length > 0 ? (
          <details className="rounded-lg border border-line bg-surface" open={statements.every((s) => s.actions.length === 0)}>
            <summary className="cursor-pointer px-4 py-2.5 text-sm font-bold text-ink">예시로 시작하기</summary>
            <ul className="grid gap-2 p-3 sm:grid-cols-3">
              {templates.map((t) => (
                <li key={t.title}>
                  <button
                    type="button"
                    onClick={() => {
                      edit(t.statements);
                      if (!name.trim()) setName(t.title);
                      if (mode !== "form") void formatPolicy(t.statements, mode).then(setText);
                    }}
                    className="h-full w-full rounded-md border border-line px-3 py-2 text-left hover:bg-raised"
                  >
                    <span className="block text-sm font-bold text-ink">{t.title}</span>
                    <span className="block text-xs text-ink-2">{t.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {mode === "form" ? (
          <>
            {statements.map((s, i) => (
              <StatementFields
                key={i}
                value={s}
                index={i}
                offered={offered}
                units={d.units}
                held={new Map()}
                dropped={new Set()}
                canRevoke={false}
                forRole
                onHeld={() => undefined}
                onChange={(next) => edit(statements.map((v, j) => (j === i ? next : v)))}
                onRemove={statements.length > 1 ? () => edit(statements.filter((_, j) => j !== i)) : null}
              />
            ))}
            <div className="flex flex-wrap gap-2">
              {canResource ? (
                <button type="button" onClick={() => edit([...statements, { actions: [], resources: [inRole()], delegable: false }])} className={BUTTON}>
                  리소스 권한 더하기
                </button>
              ) : null}
              {canCluster ? (
                <button type="button" onClick={() => edit([...statements, emptyCluster()])} className={BUTTON}>
                  쿠버네티스 권한 더하기
                </button>
              ) : null}
              {canManage ? (
                <button type="button" onClick={() => edit([...statements, { actions: [], resources: [inUnit()], delegable: false }])} className={BUTTON}>
                  사용자·그룹 관리 권한 더하기
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <YamlEditor className="h-[380px]" label={`역할 ${mode.toUpperCase()}`} value={text} format={mode} onChange={(v) => (setText(v), reset())} />
            <p className="text-xs text-ink-3">권한 주기의 글과 같은 모양입니다. namespace 에 &quot;{ASSIGN_NS}&quot; 를 쓰면 할당할 때 정합니다. expires 는 쓰지 않습니다 (할당이 정함).</p>
          </>
        )}
      </fieldset>

      {checked ? (
        <section aria-label="확인한 내용" className="rounded-lg border border-line bg-surface">
          <h4 className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">
            {allowed ? `항목 ${checked.result.items.length}개를 담습니다` : blocked ? "이 역할을 받은 사람 가운데 늘어난 항목을 내가 줄 수 없는 대상이 있어 고칠 수 없습니다" : "담을 수 없는 항목이 있어 저장하지 않습니다"}
          </h4>
          {sync && !blocked ? (
            <p className="border-b border-line px-4 py-2 text-sm text-ink-2">
              {sync.add === 0 && sync.remove === 0 ? "받은 사람들의 권한은 바뀌지 않습니다." : `받은 사람들에게 권한 ${sync.add}개가 생기고 ${sync.remove}개가 사라집니다 (사라지는 것에서 나눠 준 권한도 함께).`}
            </p>
          ) : null}
          <ul className="divide-y divide-line">
            {checked.result.items.map((item, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-semibold text-ink">{me.catalog.find((p) => p.id === item.permission)?.label ?? item.permission}</p>
                  <p className="break-all text-ink-2">{roleScopeText(item.permission, item.scope.namespace === "~sample~" ? { ...item.scope, namespace: ASSIGN_NS } : item.scope, me.catalog, d.units)}</p>
                </div>
                <span className={`text-xs font-bold ${item.result === "ok" ? "text-st-healthy" : "text-st-error"}`}>{RESULT[item.result]}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm font-semibold break-words text-st-error">
          {problem}
        </p>
      ) : null}
      <SheetFooter note={<Failure error={change.error} />}>
        <button type="button" onClick={onDone} className={BUTTON}>
          닫기
        </button>
        {allowed ? (
          <button type="button" disabled={busy} onClick={save} className={PRIMARY}>
            {role ? "역할 저장" : "역할 만들기"}
          </button>
        ) : (
          <button type="submit" disabled={busy} className={PRIMARY}>
            {checking ? "확인하는 중" : "확인하기"}
          </button>
        )}
      </SheetFooter>
    </form>
  );
}

/** 역할 목록. 펼치면 항목과 할당을 보고, 고치거나 지운다. */
export function Roles({ me, d }: { me: AccessMe; d: AccessDirectory }) {
  const roles = d.roles ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<AccessRole | "new" | null>(null);
  const canCreate = d.units.some((u) => u.can.includes("role.manage"));
  const unitName = (id: string) => d.units.find((u) => u.id === id)?.name ?? "위 영역";
  return (
    <section className="rounded-lg border border-line bg-surface">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2">
        <div>
          <h3 className="text-base font-bold text-ink">{`역할 ${roles.length}개`}</h3>
          <p className="text-xs text-ink-3">미리 만든 권한 묶음입니다. 사용자나 그룹에 할당하고, 역할을 고치면 받은 사람 모두에게 반영됩니다.</p>
        </div>
        {canCreate ? (
          <button type="button" onClick={() => setEditing("new")} className={PRIMARY}>
            새 역할
          </button>
        ) : null}
      </div>
      {editing ? (
        <EditorSheet title={editing === "new" ? "새 역할 만들기" : `${editing.name} 고치기`} onClose={() => setEditing(null)}>
          <RoleEditor me={me} d={d} {...(editing === "new" ? {} : { role: editing })} onDone={() => setEditing(null)} />
        </EditorSheet>
      ) : null}
      {roles.length === 0 ? (
        <EmptyState title="역할이 없습니다" hint={canCreate ? "새 역할로 보기 전용, 개발자 같은 묶음을 만들어 두면 사람마다 하나씩 고르지 않고 한 번에 줄 수 있습니다." : "역할을 만들려면 역할 만들기 권한이 필요합니다."} />
      ) : (
        <div className="overflow-x-auto">
          <table className="phone-stack w-full min-w-[760px] text-sm">
            <thead className="border-b border-line bg-raised">
              <tr>
                {["역할", "할 수 있는 것", "받은 대상", "네임스페이스"].map((h) => (
                  <th key={h} scope="col" className="px-5 py-2 text-left text-xs font-bold whitespace-nowrap text-ink-2">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {roles.map((r) => {
                const assignments = (d.assignments ?? []).filter((a) => a.role === r.id);
                const expanded = open === r.id;
                return (
                  <Fragment key={r.id}>
                    <tr className={`cursor-pointer border-t border-line align-top ${expanded ? "bg-raised" : "hover:bg-raised"}`} onClick={() => setOpen(expanded ? null : r.id)}>
                      <td className="stack-main px-5 py-3">
                        <button type="button" aria-expanded={expanded} onClick={(e) => (e.stopPropagation(), setOpen(expanded ? null : r.id))} className="flex items-center gap-2 text-left">
                          <span aria-hidden className="text-ink-3">
                            {expanded ? "▾" : "▸"}
                          </span>
                          <span className="font-bold text-ink">{r.name}</span>
                        </button>
                        <span className="mt-0.5 block pl-5 text-xs text-ink-3">{unitName(r.unit)}</span>
                      </td>
                      <td className="px-5 py-3">
                        <span className="flex flex-wrap items-center gap-2">
                          {changes(r.statements, me.catalog) ? <span className="rounded-full bg-st-degraded-soft px-2 py-px text-xs font-bold text-st-degraded">바꾸는 동작 포함</span> : null}
                          <span className="text-ink">{roleSummary(r, me.catalog)}</span>
                        </span>
                        {r.description ? <span className="mt-0.5 block text-xs text-ink-2">{r.description}</span> : null}
                      </td>
                      <td data-label="받은 대상" className="px-5 py-3 whitespace-nowrap text-ink-2">{holders(assignments)}</td>
                      <td data-label="네임스페이스" className="px-5 py-3 text-ink-2">{r.placeholder ? <span className="rounded-full bg-accent-soft px-2 py-px text-xs font-bold text-accent">할당할 때</span> : roleWhere(r, d.units)}</td>
                    </tr>
                    {expanded ? (
                      <tr>
                        <td colSpan={4} className="p-0">
                          <div className="grid gap-x-8 gap-y-4 border-t border-line bg-raised/60 px-5 py-4 md:grid-cols-2">
                            <div className="min-w-0">
                              <h4 className="mb-2 text-xs font-bold text-ink-3">담긴 권한</h4>
                              <RoleItems role={r} me={me} units={d.units} />
                            </div>
                            <div className="min-w-0">
                              <h4 className="mb-2 text-xs font-bold text-ink-3">{`받은 대상 ${assignments.length}`}</h4>
                              {assignments.length === 0 ? (
                                <p className="text-sm text-ink-3">아직 아무에게도 할당하지 않았습니다. 사용자와 그룹 탭에서 사람을 골라 역할을 할당합니다.</p>
                              ) : (
                                <ul className="flex flex-col gap-1 text-sm">
                                  {assignments.map((a) => (
                                    <li key={a.id} className="flex flex-wrap gap-x-3">
                                      <span className="font-semibold text-ink">{subjectName(a, d)}</span>
                                      {a.namespaces.length > 0 ? <span className="text-ink-2">{nsText(a.namespaces)}</span> : null}
                                      <span className="tnum text-ink-3">{untilText(a.expires)}</span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                            {r.canManage ? (
                              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3 md:col-span-2">
                                {r.assigned === 0 ? null : <span className="mr-auto text-xs text-ink-3">받은 대상이 있으면 지울 수 없습니다. 할당을 먼저 거두세요.</span>}
                                {r.assigned === 0 ? (
                                  <Confirm label="지우기" name={r.name} warning="받은 사람이 없는 역할입니다. 지워도 아무의 권한도 바뀌지 않습니다." run={() => api.accessChange("DELETE", `/roles/${encodeURIComponent(r.id)}`)} />
                                ) : null}
                                <button type="button" onClick={() => setEditing(r)} className={BUTTON}>
                                  고치기
                                </button>
                              </div>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** 사용자나 그룹에 역할을 할당한다. 풀리는 권한마다 내가 줄 수 있는지 먼저 확인한다. */
export function AssignForm({ me, d, subject, who, onDone }: { me: AccessMe; d: AccessDirectory; subject: { user: string } | { group: string }; who?: string; onDone: () => void }) {
  const roles = d.roles ?? [];
  const meta = useQuery(metaQuery(null));
  const [roleId, setRoleId] = useState(roles[0]?.id ?? "");
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [expires, setExpires] = useState("");
  const [problem, setProblem] = useState("");
  const [checked, setChecked] = useState<{ body: string; items: AccessPreview[] } | null>(null);
  const [checking, setChecking] = useState(false);
  const change = useChange();
  const role = roles.find((r) => r.id === roleId);
  const needsExpiry = role ? changes(role.statements, me.catalog) : false;
  const reset = () => {
    setChecked(null);
    setProblem("");
  };
  if (roles.length === 0) return <p className="px-5 py-4 text-sm text-ink-2">쓸 수 있는 역할이 없습니다. 역할 탭에서 먼저 만드세요.</p>;

  const check = async () => {
    reset();
    if (!role) return setProblem("역할을 고르세요.");
    if (role.placeholder && namespaces.length === 0) return setProblem("이 역할은 네임스페이스를 정해야 합니다. 하나 이상 고르세요.");
    if (needsExpiry) {
      const until = Date.parse(expires);
      if (Number.isNaN(until)) return setProblem("바꾸는 동작이 든 역할은 만료를 정해야 합니다.");
      if (until > Date.now() + MAX_CHANGE_MS) return setProblem("바꾸는 동작이 든 역할은 한 번에 30일까지만 줄 수 있습니다.");
    }
    if (expires && Date.parse(expires) <= Date.now()) return setProblem("만료가 이미 지났습니다.");
    const body = { ...subject, role: role.id, namespaces: role.placeholder ? namespaces : [], ...(expires ? { expires } : {}) };
    setChecking(true);
    try {
      setChecked({ body: JSON.stringify(body), items: await api.assignPreview(body) });
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };
  const assign = () => {
    if (!checked) return;
    change.mutate(() => api.accessChange("POST", "/assignments", JSON.parse(checked.body) as unknown), { onSuccess: onDone });
  };
  const allowed = checked !== null && checked.items.every((i) => i.result === "ok");
  const busy = checking || change.isPending;
  const options = (meta.data?.namespaces ?? []).filter((ns) => ns && !namespaces.includes(ns) && !PROTECTED.includes(ns)).map((ns) => ({ value: ns, label: ns }));
  const pick = (next: Partial<{ roleId: string; namespaces: string[]; expires: string }>) => {
    if (next.roleId !== undefined) setRoleId(next.roleId);
    if (next.namespaces !== undefined) setNamespaces(next.namespaces);
    if (next.expires !== undefined) setExpires(next.expires);
    reset();
  };
  const where = !role?.placeholder ? "역할에 정해진 범위" : namespaces.length === 0 ? "(네임스페이스를 고르세요)" : nsText(namespaces);
  const until = expires ? `${new Date(expires).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" })}까지` : needsExpiry ? "(만료를 고르세요)" : "기한 없이";

  return (
    <form
      aria-label="역할 할당"
      className="flex min-h-full flex-col px-4 pt-2 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        void check();
      }}
    >
      <fieldset disabled={busy} className="min-w-0">
        <Row title="역할" hint="미리 만든 권한 묶음입니다. 고르면 담긴 권한이 아래에 나옵니다.">
          <div role="radiogroup" aria-label="역할" className="flex flex-col gap-1.5">
            {roles.map((r) => {
              const on = r.id === roleId;
              return (
                <label key={r.id} className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 ${on ? "border-ink bg-raised" : "border-line hover:bg-raised"}`}>
                  <input type="radio" name="role" checked={on} onChange={() => pick({ roleId: r.id, namespaces: [] })} className="mt-1 accent-ink" />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-semibold text-ink">{r.name}</span>
                      {changes(r.statements, me.catalog) ? <span className="rounded bg-st-degraded-soft px-1.5 py-0.5 text-[11px] font-bold text-st-degraded">바뀜 포함</span> : null}
                      {r.placeholder && !r.description ? <span className="text-xs text-ink-3">할당할 때 네임스페이스를 정함</span> : null}
                    </span>
                    {r.description ? <span className="mt-0.5 block text-xs text-ink-3">{r.description}</span> : null}
                  </span>
                </label>
              );
            })}
          </div>
          {role ? (
            <div aria-label="담긴 권한" className="rounded-lg bg-sunken px-3 py-2.5">
              <p className="mb-1.5 text-xs font-bold text-ink-3">담긴 권한</p>
              <RoleItems role={role} me={me} units={d.units} />
            </div>
          ) : null}
        </Row>

        {role?.placeholder ? (
          <Row title="어디에" hint="이 역할은 할당할 때 네임스페이스를 정합니다. team-* 처럼 쓰면 나중에 생기는 곳도 들어갑니다.">
            <Combobox
              label="할당할 네임스페이스"
              placeholder="고르거나 입력하고 Enter"
              free
              adder
              value=""
              options={[{ value: ANY, label: "모든 네임스페이스", note: "나중에 생기는 것도" }, ...options]}
              onChange={(v) => {
                const ns = v.trim();
                if (ns && !namespaces.includes(ns) && namespaces.length < 20) pick({ namespaces: [...namespaces, ns] });
              }}
            />
            {namespaces.length > 0 ? (
              <ul aria-label="고른 네임스페이스" className="flex flex-wrap gap-1.5">
                {namespaces.map((ns) => (
                  <li key={ns} className="inline-flex h-7 items-center gap-1 rounded-md border border-line bg-sunken pl-2.5 pr-1 text-xs font-semibold text-ink">
                    {ns === ANY ? "모든 네임스페이스" : ns}
                    <button type="button" aria-label={`${ns} 빼기`} onClick={() => pick({ namespaces: namespaces.filter((v) => v !== ns) })} className="grid size-5 place-items-center rounded text-ink-3 hover:bg-raised hover:text-ink">
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </Row>
        ) : null}

        <Row title="언제까지" hint={needsExpiry ? "바뀌는 동작이 든 역할은 만료를 꼭 정해야 하고, 30일을 넘길 수 없습니다." : "비우면 거둘 때까지 계속 씁니다."}>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="만료 빨리 고르기">
            {EXPIRY.map(([label, ms]) => (
              <button key={label} type="button" onClick={() => pick({ expires: new Date(Math.floor((Date.now() + ms - 60_000) / 60_000) * 60_000).toISOString() })} className={pill(false)}>
                {label}
              </button>
            ))}
            <button type="button" disabled={needsExpiry} onClick={() => pick({ expires: "" })} className={pill(!expires && !needsExpiry)}>
              만료 없음
            </button>
          </div>
          <label className="flex max-w-xs flex-col gap-1 text-sm font-semibold text-ink-2">
            만료
            <input type="datetime-local" value={localTime(expires)} onChange={(e) => pick({ expires: e.target.value ? new Date(e.target.value).toISOString() : "" })} className={`${FIELD} font-normal`} />
          </label>
        </Row>
      </fieldset>

      <section aria-label="고른 것 요약" className="mb-4 rounded-lg border border-line bg-surface p-4 text-sm">
        <p className="leading-7 text-ink-2">
          <b className="font-semibold text-ink">{who ?? "이 대상"}</b>에게 <b className="font-semibold text-ink">{role?.name ?? "(역할을 고르세요)"}</b> 역할을 <b className="font-semibold text-ink">{where}</b>에서{" "}
          <b className="font-semibold text-ink">{until}</b> 할당합니다.
        </p>
        {checked ? (
          <div aria-label="확인한 내용" className="mt-3 border-t border-line pt-3">
            <p className={`font-bold ${allowed ? "text-ink" : "text-st-error"}`}>{allowed ? `권한 ${checked.items.length}개가 이 할당으로 생깁니다` : "줄 수 없는 권한이 있어 할당하지 않습니다"}</p>
            <ul className="mt-1.5 divide-y divide-line">
              {checked.items.map((item, i) => (
                <li key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">{me.catalog.find((p) => p.id === item.permission)?.label ?? item.permission}</p>
                    <p className="break-all text-xs text-ink-3">{grantScopeText(item.permission, item.scope, me.catalog, d.units)}</p>
                  </div>
                  <span className={`text-xs font-bold ${item.result === "ok" ? "text-st-healthy" : "text-st-error"}`}>{GIVE[item.result]}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="mt-2 text-xs text-ink-3">확인하기를 누르면 이 할당으로 생길 권한을 하나씩, 내가 줄 수 있는지와 함께 보여 줍니다.</p>
        )}
        {problem ? (
          <p role="alert" className="mt-2 font-semibold break-words text-st-error">
            {problem}
          </p>
        ) : null}
      </section>

      <SheetFooter note={<Failure error={change.error} />}>
        <button type="button" onClick={onDone} className={BUTTON}>
          닫기
        </button>
        {allowed ? (
          <button type="button" disabled={busy} onClick={assign} className={PRIMARY}>
            역할 할당
          </button>
        ) : (
          <button type="submit" disabled={busy} className={PRIMARY}>
            {checking ? "확인하는 중" : "확인하기"}
          </button>
        )}
      </SheetFooter>
    </form>
  );
}

/** 사용자나 그룹이 역할로 받은 것. 펼치면 할당으로 생긴 권한을 본다. 거두면 그 권한이 모두 사라진다. */
export function Assignments({ me, d, items, canRevoke }: { me: AccessMe; d: AccessDirectory; items: readonly AccessAssignment[]; canRevoke: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const now = useNow();
  return (
    <ul className="divide-y divide-line">
      {items.map((a) => {
        const role = (d.roles ?? []).find((r) => r.id === a.role);
        const grants = d.grants.filter((g) => g.assignment === a.id);
        const expanded = open === a.id;
        const ended = a.expires !== undefined && Date.parse(a.expires) <= now;
        return (
          <li key={a.id} className="px-5 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : a.id)} className="flex min-w-[220px] flex-1 flex-wrap items-center gap-x-2 text-left">
                <span aria-hidden className="text-ink-3">
                  {expanded ? "▾" : "▸"}
                </span>
                <span className="text-base font-semibold text-ink">{role?.name ?? "보이지 않는 역할"}</span>
                {a.namespaces.length > 0 ? <span className="text-sm text-ink-2">{nsText(a.namespaces)}</span> : null}
                <span className={`tnum text-xs ${ended ? "font-bold text-st-error" : "text-ink-3"}`}>{ended ? "만료됨" : untilText(a.expires)}</span>
                <span className="text-xs text-ink-3">{`권한 ${grants.length}개`}</span>
              </button>
              {canRevoke ? (
                <Confirm
                  label="할당 거두기"
                  name={role?.name ?? "역할"}
                  warning="이 할당으로 생긴 권한과, 받은 사람이 거기서 나눠 준 권한이 모두 사라집니다."
                  run={() => api.accessChange("DELETE", `/assignments/${encodeURIComponent(a.id)}`)}
                />
              ) : null}
            </div>
            {expanded ? (
              <div className="mt-2 rounded-md border border-line">
                {grants.length > 0 ? <GrantGroups grants={grants} catalog={me.catalog} units={d.units} /> : <p className="px-4 py-3 text-sm text-ink-3">남은 권한이 없습니다. 근거가 된 권한이 사라졌거나 만료됐을 수 있습니다.</p>}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
