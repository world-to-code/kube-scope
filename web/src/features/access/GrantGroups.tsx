import { useState } from "react";
import type { AccessGrant, AccessPermission, AccessUnit } from "../../api/types";
import { alertScopeText, ANY, scopeText } from "../../lib/access";
import { AREAS, areaOf } from "../../lib/grantDraft";
import { formatFull, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { BUTTON, DANGER, Failure } from "./parts";

interface Row {
  target: string;
  grants: AccessGrant[];
}
interface Group {
  key: string;
  title: string;
  rows: Row[];
}

const CLUSTER_BAD = new Set(["denied", "missing", "conflict", "error"]);

/** 네임스페이스(관리 권한은 영역)마다, 같은 대상끼리 묶는다. */
function groupGrants(grants: readonly AccessGrant[], catalog: readonly AccessPermission[], units: readonly AccessUnit[]): Group[] {
  const groups = new Map<string, Group>();
  for (const g of grants) {
    const p = catalog.find((v) => v.id === g.permission);
    const area = p && areaOf(p);
    const s = g.scope;
    const key = s.channel ? `channel:${s.channel}` : s.unit ? `unit:${s.unit}` : `ns:${s.namespace}`;
    const title = s.channel
      ? `# ${g.channelName || "채널"}`
      : s.unit
      ? `${units.find((u) => u.id === s.unit)?.name ?? "관리 영역"} 영역과 그 아래`
      : s.namespace === ANY
        ? "모든 네임스페이스"
        : s.namespace === ""
          ? "클러스터 범위"
          : s.namespace;
    const target = s.channel ? alertScopeText(s) : s.unit ? (AREAS.find((a) => a.id === area)?.label ?? "관리") : p?.cluster ? "쿠버네티스 권한 (네임스페이스 전체)" : scopeText(s, units).split(" › ").slice(1).join(" › ");
    const group = groups.get(key) ?? { key, title, rows: [] };
    const row = group.rows.find((r) => r.target === target);
    if (row) row.grants.push(g);
    else group.rows.push({ target, grants: [g] });
    groups.set(key, group);
  }
  // 모든 네임스페이스, 패턴, 이름, 채널 순. 관리 영역은 맨 뒤.
  const order = (g: Group) => (g.key.startsWith("unit:") ? 4 : g.key.startsWith("channel:") ? 3 : g.title === "모든 네임스페이스" ? 0 : g.title.includes(ANY) ? 1 : 2);
  return [...groups.values()].sort((a, b) => order(a) - order(b) || a.title.localeCompare(b.title));
}

/**
 * 받은 권한을 네임스페이스 › 대상 › 동작으로 묶어서 보여 준다. 동작 칩의 ×를 누르면 한 번 더 확인하고 거둔다.
 * revoke 가 없으면 보기만 한다.
 */
export function GrantGroups({ grants, catalog, units, revoke }: {
  grants: readonly AccessGrant[];
  catalog: readonly AccessPermission[];
  units: readonly AccessUnit[];
  revoke?: { warning: (g: AccessGrant) => string; run: (g: AccessGrant) => Promise<void> };
}) {
  const [asking, setAsking] = useState<AccessGrant | null>(null);
  const change = useChange();
  const label = (id: string) => catalog.find((p) => p.id === id)?.label ?? id;
  return (
    <div className="flex flex-col divide-y divide-line">
      {groupGrants(grants, catalog, units).map((group) => (
        <section key={group.key} aria-label={group.title} className="px-5 py-3">
          <h4 className="mb-2 flex items-baseline gap-2 text-sm font-bold text-ink">
            {group.title}
            <span className="text-xs font-semibold text-ink-3">{`권한 ${group.rows.reduce((n, r) => n + r.grants.length, 0)}개`}</span>
          </h4>
          <ul className="flex flex-col gap-2">
            {group.rows.map((row) => (
              <li key={row.target} className="grid gap-1.5 sm:grid-cols-[minmax(140px,220px)_minmax(0,1fr)] sm:gap-3">
                <p className="pt-1 text-sm break-all text-ink-2">{row.target}</p>
                <div className="flex flex-col gap-2">
                  <ul className="flex flex-wrap gap-1.5">
                    {row.grants.map((g) => {
                      const until = parseTime(g.expires);
                      const notes = [
                        until ? `${formatFull(until)}까지` : "",
                        g.delegable ? "나눠 줄 수 있음" : "",
                        g.cluster && g.cluster !== "applied" && g.cluster !== "none" ? (CLUSTER_BAD.has(g.cluster) ? "쿠버네티스 권한 연결 실패" : "쿠버네티스 권한 연결 중") : "",
                      ].filter(Boolean);
                      const bad = g.cluster !== undefined && CLUSTER_BAD.has(g.cluster);
                      return (
                        <li
                          key={g.id}
                          title={notes.join(" · ") || undefined}
                          className={`inline-flex h-7 items-center gap-1 rounded-full border pl-2.5 text-xs font-semibold ${revoke ? "pr-1" : "pr-2.5"} ${
                            asking?.id === g.id ? "border-st-error bg-st-error-soft text-st-error" : bad ? "border-st-error text-ink" : "border-line-strong bg-raised text-ink"
                          }`}
                        >
                          {label(g.permission)}
                          {until ? <span className="font-normal text-ink-3">{`~${formatFull(until).slice(5, 16)}`}</span> : null}
                          {g.delegable ? <span className="text-accent" aria-label="나눠 줄 수 있음">↗</span> : null}
                          {bad ? <span className="text-st-error" aria-label="쿠버네티스 권한 연결 실패">!</span> : null}
                          {revoke ? (
                            <button
                              type="button"
                              aria-label={`${label(g.permission)} 거두기`}
                              onClick={() => {
                                change.reset();
                                setAsking(g);
                              }}
                              className="grid size-5 place-items-center rounded-full text-ink-3 hover:bg-st-error-soft hover:text-st-error"
                            >
                              ×
                            </button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                  {revoke && asking && row.grants.some((g) => g.id === asking.id) ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-md bg-st-error-soft px-3 py-2">
                      <p className="text-sm text-ink">{`${label(asking.permission)}: ${revoke.warning(asking)}`}</p>
                      <button type="button" disabled={change.isPending} onClick={() => change.mutate(() => revoke.run(asking), { onSuccess: () => setAsking(null) })} className={DANGER}>
                        거두기
                      </button>
                      <button type="button" onClick={() => setAsking(null)} className={BUTTON}>
                        취소
                      </button>
                      <Failure error={change.error} />
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
