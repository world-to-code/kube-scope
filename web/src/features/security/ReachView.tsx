import { useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { reachQuery, securityQuery, type ReachRequest } from "../../api/queries";
import type { ReachWorkload } from "../../api/types";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { SidePanel } from "../../components/SidePanel";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { useUrlState } from "../../lib/params";
import { policyGroups } from "../../lib/policyMap";
import { NS_PREFIX, workloadKey } from "../../lib/reach";
import { FlowMap, PolicyNames } from "./FlowMap";
import { ReachGraph } from "./ReachGraph";
import { ReachMatrixCard } from "./ReachMatrixCard";
import { ReachSpaces } from "./ReachSpaces";
import { ReachPath } from "./ReachPath";
import { ReachTestCard } from "./ReachTestCard";
import { EnforcementLine } from "./EnforcementLine";

const SHUT: Record<ReachWorkload["ingress"], [string, string]> = {
  covered: ["제한", "text-ink-2"],
  none: ["모두 허용", "text-st-degraded"],
  exempt: ["대상 아님", "text-ink-3"],
  unknown: ["알 수 없음", "text-ink-3"],
};

function WorkloadRow({ workload: w, selected, onPick }: { workload: ReachWorkload; selected: boolean; onPick: () => void }) {
  const tag = (name: string, value: ReachWorkload["ingress"]) => (
    <span className="whitespace-nowrap">
      {name} <span className={SHUT[value][1]}>{SHUT[value][0]}</span>
    </span>
  );
  return (
    <li>
      <button type="button" aria-current={selected ? "true" : undefined} onClick={onPick} className={`flex w-full flex-col gap-1 border-b border-line px-4 py-2 text-left focus-visible:outline-offset-[-2px] ${selected ? "bg-accent-soft" : "hover:bg-raised"}`}>
        <span className="flex w-full min-w-0 items-center gap-2">
          <KindBadge kind={w.target.kind} />
          <span className="min-w-0 truncate text-sm font-bold text-ink">{w.target.name}</span>
        </span>
        <span className="flex flex-wrap gap-x-3 text-xs text-ink-3">
          {tag("들어옴", w.ingress)}
          {tag("나감", w.egress)}
        </span>
      </button>
    </li>
  );
}

/** 걸린 정책이 같은 파드끼리 묶어, 묶음마다 규칙을 그림으로 보인다. */
function PolicyMaps({ scope, namespace, onPick, onPair }: { scope: string; namespace: string; onPick: (uid: string) => void; onPair: (from: string, to: string) => void }) {
  const [url] = useUrlState();
  const query = useQuery(securityQuery(namespace, url.at));
  const whole = scope.startsWith(NS_PREFIX);
  const groups = useMemo(
    () => (query.data ? policyGroups(query.data.pods, query.data.policies).filter((g) => (whole ? g.namespace === namespace : g.members.some((m) => m.target.uid === scope))) : []),
    [query.data, whole, namespace, scope],
  );
  if (query.isPending) return <SkeletonRows rows={5} height={48} />;
  if (!query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  const split = !whole && groups.length > 1;
  return (
    <section aria-label="정책에 적힌 규칙" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-base font-bold text-ink">정책에 적힌 규칙</h3>
        {split ? <span className="text-sm font-semibold text-st-degraded">같은 워크로드인데 파드마다 걸린 정책이 다릅니다.</span> : null}
      </div>
      <div className={`grid items-start gap-4 ${groups.length > 1 ? "min-[2200px]:grid-cols-2" : "max-w-[1200px]"}`}>
      {groups.map((g) => {
        // 한 워크로드만 볼 때는 같은 정책을 쓰는 이웃을 빼고 그린다
        const members = whole ? g.members : g.members.filter((m) => m.target.uid === scope);
        const [only] = members;
        const mine = members.length === 1 && only ? only.target.uid : NS_PREFIX + g.namespace;
        return (
          <article key={g.key} aria-label={members.map((m) => m.target.name).join(", ")} className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 shadow-card">
            <PolicyNames policies={g.policies} />
            <FlowMap
              incoming={g.incoming}
              outgoing={g.outgoing}
              members={members}
              many={g.policies.length > 1}
              {...(whole ? { onMember: onPick } : {})}
              onPick={(f, way) => {
                const peer = NS_PREFIX + (f.kind === "same" ? g.namespace : f.title);
                if (way === "in") onPair(peer, mine);
                else onPair(mine, peer);
              }}
            />
          </article>
        );
      })}
      </div>
    </section>
  );
}

/** 모두 늘어놓은 표. 필요할 때만 편다. */
function Table({ title, children, initial = false }: { title: string; children: ReactNode; initial?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <section className="max-w-[1200px] overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-12 w-full items-center gap-2 px-5 text-left text-sm font-bold text-ink hover:bg-raised">
        <ChevronRightIcon width={14} height={14} className={`text-ink-3 ${open ? "rotate-90" : ""}`} />
        {title}
      </button>
      {open ? <div className="border-t border-line">{children}</div> : null}
    </section>
  );
}

/** 네임스페이스나 워크로드가 어디와 통하는지, 그리고 어떤 주소로 나갈 수 있는지를 정책으로 계산해 보여 준다. */
export function ReachView() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState("");
  const test = sp.get("part") === "test";
  // 처음에는 통하는 곳만 그린다. 표에서 고른 상대가 막힌 곳일 수 있으므로 그때는 모두 보인다.
  const blocked = sp.has("blocked") ? sp.get("blocked") === "1" : sp.has("peer");
  const covered = sp.has("w") || test; // 좁은 화면에서 목록 대신 내용을 보인다
  const list = useQuery(reachQuery(url.namespace, "", url.at));
  // 네임스페이스를 골라 두었으면 그 네임스페이스부터 본다. 빈 값은 클러스터 전체.
  const whole = url.namespace ? NS_PREFIX + url.namespace : "";
  const asked = sp.get("w") ?? whole;
  // 위에서 다른 네임스페이스로 바꾸면 그 네임스페이스를 따라간다.
  const stray = whole !== "" && asked !== whole && list.data !== undefined && !list.isPlaceholderData && !list.data.workloads.some((w) => w.target.uid === asked);
  const scope = stray ? whole : asked;
  const everywhere = useQuery(reachQuery(null, "", url.at));
  const picked = useQuery({ ...reachQuery(url.namespace, scope, url.at), enabled: scope !== "" });
  const data = list.data;
  const subject = scope !== "" && picked.data?.subject?.target.uid === scope ? picked.data.subject : null;
  const own = scope.startsWith(NS_PREFIX) ? scope.slice(NS_PREFIX.length) : (subject?.target.namespace ?? "");
  const [folded, setFolded] = useState<ReadonlyMap<string, boolean>>(new Map());
  const set = (patch: Record<string, string | null>) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) next.delete(k);
        else next.set(k, v);
      }
      return next;
    });
  // 표에서 칸을 누르면 그 둘 사이의 답까지 연다.
  const pick = (w: string, peer: string | null = null, inbound = false) => {
    const pair = peer !== null && peer !== "*" ? [w, NS_PREFIX + peer] : [null, null];
    set({ w, peer, from: pair[inbound ? 1 : 0] ?? null, to: pair[inbound ? 0 : 1] ?? null, port: null, proto: null });
  };
  const needle = q.trim().toLowerCase();
  const groups = useMemo(() => {
    const out = new Map<string, ReachWorkload[]>();
    for (const w of data?.workloads ?? []) if (`${w.target.namespace}/${w.target.name}`.toLowerCase().includes(needle)) out.set(w.target.namespace, [...(out.get(w.target.namespace) ?? []), w]);
    return [...out.entries()];
  }, [data, needle]);

  if (list.isPending) return <SkeletonRows rows={8} height={48} />;
  if (!data) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  if (data.workloads.length === 0) return <EmptyState title="실행 중인 파드가 없습니다" />;
  const request: ReachRequest | null = sp.get("from") && sp.get("to") ? { from: sp.get("from") ?? "", to: sp.get("to") ?? "", port: sp.get("port") ?? "", protocol: sp.get("proto") ?? "TCP" } : null;
  const all = everywhere.data?.workloads ?? data.workloads;
  const keyOf = (uid: string) => all.filter((w) => w.target.uid === uid).map(workloadKey)[0] ?? uid;
  const openTest = (r: ReachRequest) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      for (const k of ["from", "to", "port", "proto", "s", "t", "x", "only"]) next.delete(k);
      next.set("part", "test");
      next.set("s", keyOf(r.from));
      next.set("t", keyOf(r.to));
      return next;
    });
  const isNamespace = scope.startsWith(NS_PREFIX);
  const pair = (from: string, to: string) => set({ w: scope, from, to, port: null, proto: null });
  return (
    <div className="flex h-full min-h-0">
      {/* 요청 시험은 출발지와 도착지를 그 안에서 고르므로 목록을 두지 않는다. */}
      {test ? null : <SidePanel id="reach" name="워크로드" covered={covered}>
        <div className="shrink-0 border-b border-line px-4 py-3">
          <div className="relative">
            <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="워크로드 찾기" placeholder="네임스페이스나 워크로드 찾기" className="h-9 w-full rounded-md border border-line-strong bg-surface pr-2.5 pl-8 text-sm text-ink hover:border-ink-3" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-6">
          {url.namespace === null && needle === "" ? (
            <button type="button" aria-current={scope === "" ? "true" : undefined} onClick={() => pick("")} className={`flex h-11 w-full items-center border-b border-line px-4 text-left text-sm font-bold text-ink focus-visible:outline-offset-[-2px] ${scope === "" ? "bg-accent-soft" : "hover:bg-raised"}`}>
              클러스터 전체
            </button>
          ) : null}
          {groups.length === 0 ? <EmptyState title="맞는 워크로드가 없습니다" /> : null}
          {groups.map(([ns, items]) => {
            const open = needle !== "" || (folded.get(ns) ?? ns === own);
            const current = scope === NS_PREFIX + ns;
            return (
              <section key={ns} aria-label={ns}>
                <h3 className={`sticky top-0 z-10 flex items-center border-b border-line ${current ? "bg-accent-soft" : "bg-raised"}`}>
                  <button type="button" aria-expanded={open} aria-label={`${ns} 워크로드 ${open ? "접기" : "펼치기"}`} onClick={() => setFolded(new Map(folded).set(ns, !open))} className="inline-flex h-10 w-9 shrink-0 items-center justify-center text-ink-3 hover:text-ink">
                    <ChevronRightIcon width={13} height={13} className={open ? "rotate-90" : ""} />
                  </button>
                  <button type="button" aria-current={current ? "true" : undefined} onClick={() => pick(NS_PREFIX + ns)} className="flex h-10 min-w-0 flex-1 items-center gap-2 pr-4 text-left text-sm font-bold text-ink hover:text-accent">
                    <span className="min-w-0 truncate">{ns}</span>
                    <span className="tnum ml-auto text-xs font-normal text-ink-3">{items.length}</span>
                  </button>
                </h3>
                {open ? (
                  <ul className="unfold">
                    {items.map((w) => (
                      <WorkloadRow key={w.target.uid} workload={w} selected={w.target.uid === scope} onPick={() => pick(w.target.uid)} />
                    ))}
                  </ul>
                ) : null}
              </section>
            );
          })}
        </div>
      </SidePanel>}
      <div className={`min-h-0 min-w-0 flex-1 flex-col bg-bg md:flex ${covered ? "flex" : "hidden"}`}>
        <div className={`${test ? "hidden" : "flex"} min-h-11 shrink-0 flex-wrap items-center gap-x-5 border-b border-line bg-surface px-5`}>
          <button type="button" onClick={() => set({ w: null, from: null, to: null })} className={`inline-flex h-11 items-center gap-1 text-sm font-bold text-accent md:hidden`}>
            <ChevronLeftIcon width={14} height={14} />
            목록
          </button>
          <h2 className="flex min-w-0 items-center gap-2 py-2.5 text-base font-bold text-ink">
            {scope === "" ? (
              "클러스터 전체"
            ) : (
              <>
                {subject ? <KindBadge kind={subject.target.kind} /> : null}
                <span className="truncate">{subject?.target.name ?? own}</span>
                {subject && !isNamespace ? <span className="text-sm font-normal text-ink-3">{own}</span> : null}
              </>
            )}
          </h2>
          <span className="ml-auto hidden text-xs text-ink-3 lg:inline">네트워크 정책으로 계산하며, 요청을 실제로 보내지 않습니다.</span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={`flex flex-col gap-6 p-5 ${test ? "" : "max-w-[1200px] min-[2200px]:max-w-none"}`}>
          {data.enforcement ? <EnforcementLine e={data.enforcement} unenforced={data.unenforced} /> : null}
          {subject?.networks?.length ? (
            <p className="text-sm text-ink-2" data-testid="secondary-networks">
              보조 네트워크 <span className="font-semibold text-ink">{subject.networks.join(", ")}</span> 은 이 계산 밖입니다. 아래 결과는 주 네트워크(파드 주소)의 것입니다.
            </p>
          ) : null}
          {!data.collected ? <p className="text-sm font-semibold text-st-degraded">네트워크 정책이 없거나 아직 수집되지 않아 판단할 수 없습니다.</p> : null}
          {!test && scope !== "" && picked.data && !subject && !picked.isPlaceholderData ? <EmptyState title="실행 중인 파드가 없습니다" hint="왼쪽에서 다른 네임스페이스나 워크로드를 고르세요." /> : null}
          {test ? (
            <ReachTestCard initial={scope} workloads={all} cilium={data.cilium} />
          ) : (
            <>
              {scope === "" ? (
                <>
                  {/* 네임스페이스 사이 칸 표를 펼친 채 맨 위에. 칸을 누르면 아래에서 까닭이 열린다 */}
                  <Table title="모든 네임스페이스 표" initial>
                    <ReachMatrixCard title="네임스페이스 사이의 통신" namespace={null} onPick={pick} />
                  </Table>
                  <ReachSpaces onPick={pick} />
                </>
              ) : subject && picked.data ? (
                <>
                  {isNamespace ? null : (
                    <section aria-label="통하는 곳" className="flex max-w-[1200px] flex-col gap-4 rounded-xl border border-line bg-surface p-5 shadow-card">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <h3 className="text-base font-bold text-ink">통하는 곳</h3>
                        <span className="text-sm text-ink-2">상대 쪽 정책까지 계산했습니다.</span>
                        <div className="ml-auto">
                          <Toggle checked={blocked} onChange={(v) => set({ blocked: v ? "1" : "0" })}>
                            막힌 곳도 보기
                          </Toggle>
                        </div>
                      </div>
                      <ReachGraph key={`${scope}|${sp.get("peer") ?? ""}`} data={picked.data} subject={subject} blocked={blocked} peer={sp.get("peer") ?? ""} picked={{ from: request?.from ?? "", to: request?.to ?? "" }} onPick={pair} />
                    </section>
                  )}
                  <PolicyMaps scope={scope} namespace={own} onPick={pick} onPair={pair} />
                  {isNamespace ? (
                    <Table title={`${own} 워크로드마다 통하는 곳`}>
                      <ReachMatrixCard title={`${own} 워크로드마다 통하는 곳`} namespace={own} onPick={pick} />
                    </Table>
                  ) : null}
                </>
              ) : picked.isPending ? (
                <SkeletonRows rows={6} height={40} />
              ) : null}
            </>
          )}
        </div>
        </div>
        {request && !test ? (
          <div className="max-h-[52%] shrink-0 overflow-y-auto border-t-2 border-line-strong bg-surface px-5 py-4">
            <ReachPath
              key={`${request.from}|${request.to}|${request.port}`}
              request={request}
              peers={(request.from === scope ? picked.data?.out : picked.data?.in)?.filter((p) => NS_PREFIX + p.target.namespace === (request.from === scope ? request.to : request.from)) ?? []}
              onOpen={(uid) => pick(uid)}
              onTest={() => openTest(request)}
              onClose={() => set({ from: null, to: null, port: null, proto: null })}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
