import { useState } from "react";
import type { AccessGrant, AccessPermission, AccessUnit } from "../../api/types";
import { Toggle } from "../../components/States";
import type { useGrantDraft } from "../../lib/useGrantDraft";
import { AREAS, areaOf, entryKey, hasTarget, heldOn, includedIn, sectionsOf, usable, type AreaId, type DraftContext, type DraftResult, type GrantDraft, type GrantEntry } from "../../lib/grantDraft";
import { ACTION_BUNDLES } from "../../lib/quickGrant";
import { endAfter, EXPIRY, localTime, pill } from "./form";
import { ChannelTarget, NodeTarget, ResourceTarget, TerminalTarget, UnitTarget } from "./GrantTargets";
import { FIELD } from "./parts";

const BADGE = "shrink-0 rounded-full px-1.5 py-px text-2xs font-bold";

/** 이 권한을 고른 대상에 쓸 수 없는 까닭. */
function whyNot(p: AccessPermission, draft: GrantDraft, kindLabel: (v: string) => string): string {
  if (p.id === "resource.create" && draft.resource.how === "pick") return "네임스페이스로 고를 때만";
  if (p.resources.length > 0 && p.resources.length <= 3) return `${p.resources.map(kindLabel).join(", ")}에만`;
  return "고른 대상에는 쓸 수 없음";
}

/**
 * 권한 부여 화면. 왼쪽에서 분류를 고르고, 가운데에서 대상과 권한을 고르면, 오른쪽에 줄 권한이 하나씩 쌓인다.
 * 분류를 바꿔도 고른 것은 남아서 리소스와 채널 권한을 한 번에 줄 수 있다.
 */
export function GrantBuilder({ draft, derived, offered, units, existing, dropped, canRevoke, onHeld, onChange }: {
  draft: GrantDraft;
  derived: ReturnType<typeof useGrantDraft>;
  offered: readonly AccessPermission[];
  units: readonly AccessUnit[];
  existing: readonly AccessGrant[];
  /** 거두기로 표시한 권한의 ID */
  dropped: ReadonlySet<string>;
  canRevoke: boolean;
  onHeld: (grants: readonly AccessGrant[], keep: boolean) => void;
  onChange: (next: GrantDraft) => void;
}) {
  const { ctx, result, kinds } = derived;
  const areas = AREAS.filter((a) => offered.some((p) => areaOf(p) === a.id));
  const [area, setArea] = useState<AreaId>(areas[0]?.id ?? "resource");
  const set = (patch: Partial<GrantDraft>) => onChange({ ...draft, ...patch });
  const givers = units.filter((u) => u.can.includes("grant.create"));
  const mine = givers.length > 0 ? givers : units;
  const here = areas.find((a) => a.id === area);
  const counts = new Map<AreaId, number>();
  for (const e of result.entries) counts.set(e.area, (counts.get(e.area) ?? 0) + 1);
  const chosen = new Set(draft.actions);
  const keyed = offered.some((p) => p.keyed && chosen.has(p.id));

  /** off 를 끄고 on 을 켠다. 다시 켜면 목록에서 하나씩 뺀 것도 되돌린다. */
  const pick = (on: readonly string[], off: readonly string[]) => {
    const touched = new Set([...on, ...off]);
    set({
      actions: [...draft.actions.filter((id) => !touched.has(id)), ...on],
      excluded: draft.excluded.filter((k) => !touched.has(k.slice(0, k.indexOf("|")))),
    });
  };

  return (
    <div className="grid items-start gap-x-6 gap-y-4 lg:grid-cols-[176px_minmax(0,1fr)] xl:grid-cols-[176px_minmax(0,1fr)_300px]">
      <nav aria-label="권한 분류" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:sticky lg:top-2 lg:flex-col lg:overflow-visible lg:pb-0">
        {areas.map((a) => {
          const n = counts.get(a.id) ?? 0;
          return (
            <button key={a.id} type="button" title={a.hint} aria-current={a.id === area ? "true" : undefined} onClick={(e) => { setArea(a.id); e.currentTarget.closest("form")?.scrollIntoView?.({ block: "start" }); }} className={`flex h-9 shrink-0 items-center justify-between gap-2 rounded-md px-3 text-left text-sm font-semibold ${a.id === area ? "bg-raised text-ink" : "text-ink-2 hover:bg-raised hover:text-ink"}`}>
              {a.label}
              {n > 0 ? <span className="tnum rounded-full bg-ink px-1.5 text-2xs font-bold text-surface" aria-label={`${n}개 고름`}>{n}</span> : null}
            </button>
          );
        })}
      </nav>

      <div className="flex min-h-[420px] min-w-0 flex-col gap-6">
        <section aria-label={`${here?.label ?? ""} 대상`} className="flex flex-col gap-3">
          <h4 className="text-sm font-bold text-ink">대상</h4>
          {area === "resource" ? <ResourceTarget value={draft.resource} kinds={kinds} keyed={keyed} onChange={(v) => set({ resource: { ...draft.resource, ...v } })} /> : null}
          {area === "node" ? <NodeTarget value={draft.node} onChange={(v) => set({ node: { ...draft.node, ...v } })} /> : null}
          {area === "terminal" ? <TerminalTarget value={draft.terminal} onChange={(v) => set({ terminal: { ...draft.terminal, ...v } })} /> : null}
          {area === "channel" ? <ChannelTarget value={draft.channel} units={mine} narrow={offered.some((p) => p.alerts && chosen.has(p.id)) || draft.actions.length === 0} onChange={(v) => set({ channel: { ...draft.channel, ...v } })} /> : null}
          {area === "audit" ? <UnitTarget label="감사 기록의 관리 영역" units={mine} value={draft.auditUnit} hint="이 영역과 아래 영역에 있는 사람의 기록만 보입니다. 맨 위 영역을 고르면 모든 사람의 기록입니다." onChange={(auditUnit) => set({ auditUnit })} /> : null}
          {area === "admin" ? <UnitTarget label="사용자·권한의 관리 영역" units={mine} value={draft.adminUnit} hint="이 영역과 아래 영역의 사용자와 그룹을 다룹니다." onChange={(adminUnit) => set({ adminUnit })} /> : null}
          {area === "siem" || area === "setting" ? <p className="text-sm text-ink-2">{ctx.top ? "KubeScope 전체에 적용됩니다. 대상을 따로 고르지 않습니다." : "맨 위 관리 영역에서 권한을 줄 수 있는 사람만 줄 수 있습니다."}</p> : null}
        </section>
        <Permissions area={area} draft={draft} ctx={ctx} offered={offered} existing={existing} dropped={dropped} canRevoke={canRevoke} chosen={chosen} onPick={pick} onHeld={onHeld} />
      </div>

      <div className="flex min-w-0 flex-col gap-5 rounded-lg border border-line bg-sunken p-4 lg:col-span-2 xl:sticky xl:top-2 xl:col-span-1">
        <Summary area={area} draft={draft} result={result} catalog={ctx.catalog} onRemove={(entries) => set({ excluded: [...draft.excluded, ...entries.map(entryKey)] })} onRestore={() => set({ excluded: [] })} />
        <Period draft={draft} result={result} catalog={ctx.catalog} onChange={set} />
      </div>
    </div>
  );
}

function Permissions({ area, draft, ctx, offered, existing, dropped, canRevoke, chosen, onPick, onHeld }: {
  area: AreaId;
  draft: GrantDraft;
  ctx: DraftContext;
  offered: readonly AccessPermission[];
  existing: readonly AccessGrant[];
  dropped: ReadonlySet<string>;
  canRevoke: boolean;
  chosen: ReadonlySet<string>;
  onPick: (on: readonly string[], off: readonly string[]) => void;
  onHeld: (grants: readonly AccessGrant[], keep: boolean) => void;
}) {
  const [text, setText] = useState("");
  const q = text.trim().toLowerCase();
  // 이름이나 설명으로 찾으면 모든 분류에서 찾는다
  const hit = (p: AccessPermission) => `${p.label} ${p.help ?? ""} ${p.id}`.toLowerCase().includes(q);
  const sections = q
    ? AREAS.map((a) => ({ title: a.label, items: sectionsOf(a.id, offered).flatMap((s) => s.items).filter(hit) })).filter((s) => s.items.length > 0)
    : sectionsOf(area, offered);
  const items = sections.flatMap((s) => s.items);
  const ids = new Set(items.map((p) => p.id));
  const included = includedIn(draft.actions, ctx.catalog);
  const ready = q !== "" || hasTarget(area, draft, ctx);
  const fits = (p: AccessPermission) => usable(p, draft, ctx) !== false;
  return (
    <section aria-label="권한" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-ink">권한</h4>
        {area === "resource" && !q ? (
          <div role="group" aria-label="자주 쓰는 묶음" className="flex flex-wrap gap-1.5">
            {ACTION_BUNDLES.map((b) => {
              const want = items.filter((p) => b.actions.includes(p.id) && fits(p)).map((p) => p.id);
              const on = want.length > 0 && want.every((a) => chosen.has(a)) && [...ids].every((a) => !chosen.has(a) || want.includes(a));
              return want.length === 0 ? null : (
                <button
                  key={b.id}
                  type="button"
                  title={b.hint}
                  aria-pressed={on}
                  // 묶음은 이 분류에서 고른 것만 바꾼다. 다른 분류의 권한은 그대로 둔다
                  onClick={() => onPick(on ? [] : want, [...ids])}
                  className={pill(on)}
                >
                  {b.label}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      <input type="search" aria-label="권한 검색" placeholder="모든 분류에서 권한 검색 (로그, 재시작, siem)" value={text} onChange={(e) => setText(e.target.value)} className={FIELD} />
      {sections.length === 0 ? <p className="text-sm text-ink-3">맞는 권한이 없습니다.</p> : null}
      {ready ? null : <p className="text-xs text-ink-3">대상을 고르면 쓸 수 있는 권한만 남습니다.</p>}
      <div className={sections.length === 0 ? "hidden" : "overflow-hidden rounded-lg border border-line"}>
        {sections.map((s) => {
          const open = s.items.filter(fits);
          const allOn = open.length > 0 && open.every((p) => chosen.has(p.id));
          return (
            <div key={s.title} role="group" aria-label={s.title} className="border-b border-line last:border-b-0">
              <div className="flex min-h-8 items-center justify-between gap-2 bg-sunken pr-2 pl-3">
                <p className="text-xs font-bold text-ink-2">{s.title}</p>
                {open.length > 1 ? (
                  <button type="button" aria-label={`${s.title} ${allOn ? "모두 해제" : "모두 고르기"}`} onClick={() => { const list = open.map((p) => p.id); onPick(allOn ? [] : list, list); }} className="h-7 rounded px-2 text-xs font-bold text-ink-3 hover:bg-raised hover:text-ink">
                    {allOn ? "모두 해제" : "모두 고르기"}
                  </button>
                ) : null}
              </div>
              <ul className="grid sm:grid-cols-2">
                {s.items.map((p) => {
                  const ok = fits(p);
                  const held = heldOn(p, draft, ctx, existing);
                  const full = held.total > 0 && held.grants.length === held.total;
                  const keep = !held.grants.every((g) => dropped.has(g.id ?? ""));
                  const by = included.get(p.id);
                  const on = full ? keep : chosen.has(p.id);
                  const locked = full ? !canRevoke : !ok && !chosen.has(p.id);
                  return (
                    <li key={p.id}>
                      <label className={`flex h-full items-start gap-2.5 px-3 py-2 text-sm ${locked ? "" : "cursor-pointer hover:bg-raised"}`}>
                        <input type="checkbox" className="mt-1" checked={on} disabled={locked} onChange={(e) => (full ? onHeld(held.grants, e.target.checked) : onPick(e.target.checked ? [p.id] : [], [p.id]))} />
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                            <span className={`font-semibold ${ok ? (full && !keep ? "text-ink-3 line-through" : "text-ink") : "text-ink-3"}`}>{p.label}</span>
                            {full ? (
                              <span className={`${BADGE} ${keep ? "bg-raised text-ink-2 ring-1 ring-line" : "bg-st-error-soft text-st-error"}`}>{keep ? "받은 권한" : "거둘 예정"}</span>
                            ) : held.grants.length > 0 ? (
                              <span className={`${BADGE} bg-raised text-ink-2 ring-1 ring-line`}>{`${held.total}곳 중 ${held.grants.length}곳 받음`}</span>
                            ) : by && !chosen.has(p.id) ? (
                              <span className={`${BADGE} bg-raised text-ink-2 ring-1 ring-line`}>{`${by}에 포함`}</span>
                            ) : null}
                            {p.change ? <span className={`${BADGE} bg-st-degraded-soft text-st-degraded`}>기간 필수</span> : null}
                          </span>
                          <span className="block text-xs leading-5 text-ink-3">{ok ? p.help : whyNot(p, draft, ctx.kindLabel)}</span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const SHOWN = 40;

/** 줄 권한을 대상마다 묶어 보여 준다. 여기서 하나씩 뺄 수 있다. */
function Summary({ area, draft, result, catalog, onRemove, onRestore }: { area: AreaId; draft: GrantDraft; result: DraftResult; catalog: readonly AccessPermission[]; onRemove: (entries: readonly GrantEntry[]) => void; onRestore: () => void }) {
  // 딸린 Pod 는 그 워크로드의 줄에 합친다. 지금 보고 있는 분류를 위에 둔다
  const groups = new Map<string, GrantEntry[]>();
  for (const e of [...result.entries].sort((a, b) => Number(b.area === area) - Number(a.area === area))) {
    const key = e.owner?.target ?? e.target;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const rows = [...groups.entries()];
  const label = (id: string) => catalog.find((p) => p.id === id)?.label ?? id;
  return (
    <section aria-label="줄 권한" className="flex flex-col gap-2">
      <h4 className="flex items-baseline justify-between gap-2 text-sm font-bold text-ink">
        줄 권한 <span className="tnum text-ink-2">{`${result.entries.length}개`}</span>
      </h4>
      {rows.length === 0 ? <p className="text-sm text-ink-3">{draft.actions.length > 0 ? "고른 권한을 쓸 대상을 고르세요." : "대상과 권한을 고르면 여기에 쌓입니다."}</p> : null}
      <ul className="flex max-h-[42vh] flex-col gap-3 overflow-y-auto">
        {rows.slice(0, SHOWN).map(([target, entries]) => {
          const owned = [...new Set(entries.flatMap((e) => e.owner?.kind ?? []))];
          return (
          <li key={target}>
            <div className="flex items-start justify-between gap-2">
              <p className="min-w-0 text-xs leading-5 font-semibold break-all text-ink">{target}</p>
              <button type="button" aria-label={`${target} 모두 빼기`} onClick={() => onRemove(entries)} className="grid size-5 shrink-0 place-items-center rounded text-ink-3 hover:bg-raised hover:text-ink">
                ×
              </button>
            </div>
            {owned.length > 0 ? <p className="text-xs leading-5 text-ink-3">{`딸린 ${owned.join(", ")} 포함`}</p> : null}
            <ul className="mt-1 flex flex-wrap gap-1">
              {[...new Set(entries.map((e) => e.permission))].map((id) => (
                <li key={id}>
                  <button type="button" aria-label={`${target} ${label(id)} 빼기`} title="누르면 뺍니다" onClick={() => onRemove(entries.filter((e) => e.permission === id))} className="inline-flex min-h-6 items-center rounded border border-line bg-surface px-1.5 text-left text-xs text-ink-2 hover:border-ink-3 hover:text-ink">
                    {label(id)}
                  </button>
                </li>
              ))}
            </ul>
          </li>
          );
        })}
      </ul>
      {rows.length > SHOWN ? <p className="text-xs text-ink-3">{`그 밖의 대상 ${rows.length - SHOWN}곳`}</p> : null}
      {result.held > 0 ? <p className="text-xs text-ink-3">{`이미 받은 권한 ${result.held}개는 다시 주지 않습니다.`}</p> : null}
      {draft.excluded.length > 0 ? (
        <button type="button" onClick={onRestore} className="self-start text-xs font-bold text-ink-2 underline-offset-2 hover:underline">
          {`뺀 권한 ${draft.excluded.length}개 되돌리기`}
        </button>
      ) : null}
    </section>
  );
}

function Period({ draft, result, catalog, onChange }: { draft: GrantDraft; result: DraftResult; catalog: readonly AccessPermission[]; onChange: (patch: Partial<GrantDraft>) => void }) {
  const [length, setLength] = useState<string>("");
  const label = (id: string) => catalog.find((p) => p.id === id)?.label ?? id;
  const changing = [...new Set(result.entries.map((e) => e.permission))].filter((id) => catalog.find((p) => p.id === id)?.change).map(label);
  const mixed = result.change && result.entries.some((e) => !catalog.find((p) => p.id === e.permission)?.change);
  const pick = (text: string, ms: number) => {
    setLength(text);
    onChange({ expires: endAfter(ms) });
  };
  return (
    <section aria-label="기간" className="flex flex-col gap-2 border-t border-line pt-4">
      <h4 className="text-sm font-bold text-ink">기간</h4>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" disabled={result.change} aria-pressed={!draft.expires} onClick={() => { setLength(""); onChange({ expires: "" }); }} className={pill(!draft.expires && !result.change)}>
          기간 없음
        </button>
        {EXPIRY.map(([text, ms]) => (
          <button key={text} type="button" aria-pressed={draft.expires !== "" && length === text} onClick={() => pick(text, ms)} className={pill(draft.expires !== "" && length === text)}>
            {text}
          </button>
        ))}
      </div>
      <input
        type="datetime-local"
        aria-label="끝나는 시각"
        value={localTime(draft.expires)}
        onChange={(e) => {
          setLength("");
          onChange({ expires: e.target.value ? new Date(e.target.value).toISOString() : "" });
        }}
        className={FIELD}
      />
      {result.change && !draft.expires ? <p className="text-xs leading-5 font-semibold text-st-degraded">{`${changing.length > 2 ? `${changing.slice(0, 2).join(", ")} 외 ${changing.length - 2}개` : changing.join(", ")}: 기간을 정해야 합니다. 최대 30일입니다.`}</p> : null}
      {mixed ? (
        <Toggle checked={draft.viewsForever} onChange={(viewsForever) => onChange({ viewsForever })} title="재시작처럼 기간이 꼭 있어야 하는 권한만 끝나고, 나머지는 계속 남습니다">
          보기 권한은 기간 없이
        </Toggle>
      ) : null}
      <Toggle checked={draft.delegable} onChange={(delegable) => onChange({ delegable })} title="받은 사람이 이 범위 안에서 다른 사람에게 다시 줄 수 있습니다">
        다른 사람에게 나눠 줄 수 있게
      </Toggle>
    </section>
  );
}
