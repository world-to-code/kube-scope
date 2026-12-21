import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { securityQuery } from "../../api/queries";
import { ErrorState, SkeletonRows } from "../../components/States";
import { useUrlState } from "../../lib/params";
import { isOpenSide, policyGroups, type FlowSide, type PolicyGroup } from "../../lib/policyMap";
import { NS_PREFIX } from "../../lib/reach";

const NAMES = 3;
const GRID = "grid gap-x-6 gap-y-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.5fr)]";
const limits = (g: PolicyGroup) => !isOpenSide(g.incoming) || !isOpenSide(g.outgoing);

function Flows({ side, label }: { side: FlowSide; label: string }) {
  const open = side.flows.filter((f) => !f.deny);
  const denied = side.flows.filter((f) => f.deny);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-ink-3 md:hidden">{label}</span>
      {side.state === "unknown" || side.unread.length > 0 ? (
        <span className="text-sm text-ink-3">판단할 수 없음</span>
      ) : isOpenSide(side) && denied.length === 0 ? (
        <span className="text-sm text-ink-3">제한 없음</span>
      ) : open.length === 0 ? (
        <span className="text-sm font-bold text-st-error">모두 막힘</span>
      ) : (
        <ul aria-label={label} className="flex flex-wrap gap-1.5">
          {open.map((f) => (
            <li key={f.key} title={[f.title, f.detail, f.ports || "모든 포트"].filter(Boolean).join(", ")} className="inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-md bg-raised px-2 text-sm text-ink">
              <span className="truncate font-semibold">{f.title}</span>
              {f.ports ? <span className="tnum shrink-0 text-ink-2">{f.ports}</span> : null}
              {f.detail ? <span className="shrink-0 text-xs text-ink-3">일부</span> : null}
            </li>
          ))}
        </ul>
      )}
      {denied.length > 0 ? <span className="text-xs text-st-error">{`차단: ${denied.map((f) => f.title).join(", ")}`}</span> : null}
    </div>
  );
}

/** 통신을 제한하는 네임스페이스를 먼저, 걸린 정책이 같은 워크로드끼리 묶어 보인다. 제한하지 않는 곳은 이름만 모은다. */
export function ReachSpaces({ onPick }: { onPick: (uid: string) => void }) {
  const [url] = useUrlState();
  const query = useQuery(securityQuery(url.namespace, url.at));
  const data = query.data;
  const spaces = useMemo(() => {
    const by = new Map<string, PolicyGroup[]>();
    for (const g of data ? policyGroups(data.pods, data.policies) : []) by.set(g.namespace, [...(by.get(g.namespace) ?? []), g]);
    return [...by].map(([name, groups]) => ({ name, groups }));
  }, [data]);
  if (query.isPending) return <SkeletonRows rows={5} height={64} />;
  if (!data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const shut = spaces.filter((s) => s.groups.some(limits));
  const free = spaces.filter((s) => !s.groups.some(limits));
  const workloads = (list: readonly PolicyGroup[]) => new Set(list.flatMap((g) => g.members.map((m) => m.target.uid))).size;
  return (
    <>
      <section aria-label="통신을 제한하는 네임스페이스" className="flex flex-col gap-3">
        <h3 className="text-base font-bold text-ink">
          통신을 제한하는 네임스페이스 <span className="tnum text-sm font-normal text-ink-3">{`${spaces.length}개 중 ${shut.length}개`}</span>
        </h3>
        {shut.length === 0 ? <p className="rounded-xl border border-line bg-surface p-5 text-sm text-ink-2">통신을 제한하는 네트워크 정책이 없어 모든 파드가 서로 통하고 클러스터 밖으로도 나갑니다.</p> : null}
        <div className={`grid items-start gap-4 ${shut.length > 1 ? "min-[2200px]:grid-cols-2" : "max-w-[1200px]"}`}>
        {shut.map((s) => (
          <article key={s.name} aria-label={s.name} className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
            <header className="flex flex-wrap items-center gap-x-3 border-b border-line px-5 py-3">
              <button type="button" onClick={() => onPick(NS_PREFIX + s.name)} className="text-base font-bold text-ink hover:text-accent hover:underline">
                {s.name}
              </button>
              <span className="tnum text-sm text-ink-3">{`워크로드 ${workloads(s.groups)}개${s.groups.length > 1 ? `, 정책이 서로 다른 ${s.groups.length}묶음` : ""}`}</span>
              <button type="button" onClick={() => onPick(NS_PREFIX + s.name)} className="ml-auto text-sm font-semibold text-accent hover:underline">
                그림으로 보기
              </button>
            </header>
            <div className={`${GRID} hidden px-5 pt-3 text-xs font-semibold text-ink-3 md:grid`}>
              <span>워크로드</span>
              <span>들어올 수 있는 곳</span>
              <span>나갈 수 있는 곳</span>
            </div>
            <ul>
              {s.groups.map((g) => (
                <li key={g.key} className={`${GRID} border-b border-line px-5 py-3 last:border-b-0`}>
                  <span className="flex min-w-0 flex-wrap content-start gap-x-3 gap-y-0.5 text-sm">
                    {g.members.slice(0, NAMES).map((m) => (
                      <button key={m.target.uid} type="button" title={m.target.name} onClick={() => onPick(m.target.uid)} className="max-w-full truncate font-bold text-ink hover:text-accent hover:underline">
                        {m.target.name}
                        {m.pods < m.total ? <span className="tnum ml-1 text-xs font-normal text-ink-3">{`파드 ${m.pods}/${m.total}`}</span> : null}
                      </button>
                    ))}
                    {g.members.length > NAMES ? (
                      <span className="text-ink-3" title={g.members.slice(NAMES).map((m) => m.target.name).join("\n")}>
                        {`외 ${g.members.length - NAMES}개`}
                      </span>
                    ) : null}
                  </span>
                  <Flows side={g.incoming} label="들어올 수 있는 곳" />
                  <Flows side={g.outgoing} label="나갈 수 있는 곳" />
                </li>
              ))}
            </ul>
          </article>
        ))}
        </div>
      </section>
      {free.length > 0 && shut.length > 0 ? (
        <section aria-label="제한하지 않는 네임스페이스" className="flex max-w-[1200px] flex-col gap-3">
          <h3 className="text-base font-bold text-ink">
            제한하지 않는 네임스페이스 <span className="tnum text-sm font-normal text-ink-3">{free.length}</span>
          </h3>
          <div className="rounded-xl border border-line bg-surface p-5 shadow-card">
            <p className="mb-3 text-sm text-ink-2">제한하는 정책이 없어, 상대 쪽이 막지 않으면 어디와도 통합니다.</p>
            <ul className="flex flex-wrap gap-2">
              {free.map((s) => (
                <li key={s.name}>
                  <button type="button" onClick={() => onPick(NS_PREFIX + s.name)} className="inline-flex h-8 items-center gap-2 rounded-full border border-line-strong px-3 text-sm font-semibold text-ink hover:border-accent hover:text-accent">
                    {s.name}
                    <span className="tnum text-xs font-normal text-ink-3">{workloads(s.groups)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
    </>
  );
}
