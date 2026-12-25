import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import { clusterInfoQuery, momentsQuery, nodeWarningsQuery, resourceDetailQuery } from "../../api/queries";
import type { Incident, IncidentEvidence, KubeEvent, Kind } from "../../api/types";
import { ChangesIcon, ShieldIcon, WarnIcon } from "../../components/icons";
import { KindGlyph } from "../../components/KindGlyph";
import { StatusPill } from "../../components/StatusIcon";
import { Tag } from "../../components/Tag";
import { TimeText } from "../../components/TimeText";
import { reasonLine } from "../../lib/feedText";
import type { Cause } from "../../lib/incidentDetail";
import { LEVEL_LABEL, durationText, nodeWarningRows, warningReplay, warningTitle } from "../../lib/incidents";
import { carrySearch, useUrlState, withView } from "../../lib/params";
import { formatElapsed } from "../../lib/replay";
import { bytesText, parseQuantity } from "../../lib/resourceTable";
import { formatClock, parseTime, toIso } from "../../lib/time";
import { pointsOf, type UsagePoint } from "../../lib/usage";
import type { usageOf } from "./Evidence";

const CARD = "rounded-lg border border-line bg-surface";

export { Tag } from "../../components/Tag";

export function Nothing({ text }: { text: string }) {
  return <p className="rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-sm text-ink-3">{text}</p>;
}

function Card({ title, label, aside, children, className = "" }: { title: string; label?: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={label ?? title} className={`${CARD} px-5 py-4 ${className}`}>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h3 className="text-base font-bold text-ink">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

const minute = (ms: number) => Math.floor(ms / 60_000) * 60_000;

/** 막대 묶음: 구간을 몇 칸으로 나누어 칸마다 값 */
function bins(from: number, to: number, max = 20) {
  const span = Math.max(60_000, to - from);
  const size = Math.max(60_000, Math.ceil(span / max / 60_000) * 60_000);
  const start = minute(from);
  const n = Math.max(1, Math.ceil((to - start) / size));
  return { start, size, n };
}

/** 경과 옆: 한눈에 (변경에서 장애까지, 첫 재시작, 재시작, 회복), 분마다 재시작, 같은 시각 다른 곳 */
export function CourseSide({ it, ev, changeAt, now }: { it: Incident; ev: IncidentEvidence | undefined; changeAt: string | undefined; now: number }) {
  const start = parseTime(it.start) ?? now;
  const change = changeAt ? parseTime(changeAt) : null;
  const restarts = (ev?.restarts ?? []).map((r) => ({ t: parseTime(r.at) ?? 0, n: r.count })).filter((r) => r.t > 0);
  const first = restarts.map((r) => r.t).sort((a, b) => a - b)[0];
  const end = it.end === null ? now : (parseTime(it.end) ?? now);
  const facts: { k: string; v: ReactNode }[] = [
    { k: "변경에서 장애까지", v: change === null ? "—" : formatElapsed(Math.abs(start - change)) },
    { k: "첫 재시작", v: first === undefined ? "없음" : formatClock(first, now) },
    {
      k: "재시작",
      v: (
        <>
          <b className={it.restarts > 0 ? "text-st-error" : ""}>{it.restarts}회</b>
          {it.oomKills > 0 ? <span className="font-normal text-ink-2"> · 메모리 부족 {it.oomKills}</span> : null}
        </>
      ),
    },
    { k: "회복", v: it.end === null ? <span className="text-st-error">아직</span> : `${durationText(it, now).replace(" 동안", "")} 만에` },
  ];
  const from = Math.min(start - 5 * 60_000, change ?? start);
  const b = bins(from, end);
  const counts = Array.from({ length: b.n }, (_, i) => restarts.filter((r) => r.t >= b.start + i * b.size && r.t < b.start + (i + 1) * b.size).reduce((s, r) => s + r.n, 0));
  const top = Math.max(1, ...counts);
  return (
    <div className="flex flex-col gap-4">
      <Card title="한눈에" label="경과 요약">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          {facts.map((f) => (
            <div key={f.k} className="flex flex-col gap-0.5">
              <dt className="text-xs text-ink-3">{f.k}</dt>
              <dd className="tnum font-bold text-ink">{f.v}</dd>
            </div>
          ))}
        </dl>
      </Card>
      {restarts.length > 0 ? (
        <Card title="재시작 · 분마다" label="분마다 재시작">
          <div className="flex h-16 items-end gap-[3px]" role="img" aria-label={`재시작 ${restarts.reduce((s, r) => s + r.n, 0)}번의 시각 분포`}>
            {counts.map((c, i) => (
              <span key={i} className={`flex-1 rounded-t-[2px] ${c > 0 ? "bg-st-error" : "bg-line"}`} style={{ height: c > 0 ? `${Math.max(12, (c / top) * 100)}%` : "2px" }} title={`${formatClock(b.start + i * b.size, now)} ${c}번`} />
            ))}
          </div>
          <div className="tnum mt-1.5 flex justify-between text-xs text-ink-3">
            <span>{formatClock(b.start, now)}</span>
            <span>{formatClock(b.start + b.n * b.size, now)}</span>
          </div>
        </Card>
      ) : null}
      <Elsewhere it={it} start={start} />
    </div>
  );
}

/** 장애 Pod 이 있던 노드 (Pod 상세의 노드 이름 → 클러스터 정보의 노드). 재시작 많은 Pod 5개까지만 본다. */
function useIncidentNodes(it: Incident): { name: string; uid: string }[] {
  const pods = it.members.filter((m) => m.resource.kind === "Pod").slice(0, 5);
  const details = useQueries({ queries: pods.map((m) => resourceDetailQuery(m.resource.uid, it.start)) });
  const cluster = useQuery({ ...clusterInfoQuery(null), enabled: pods.length > 0 });
  const names = [...new Set(details.map((d) => d.data?.resource?.summary?.node).filter((n): n is string => Boolean(n)))].sort();
  return names.flatMap((name) => {
    const uid = cluster.data?.nodes?.find((n) => n.node.name === name)?.node.uid;
    return uid ? [{ name, uid }] : [];
  });
}

/** 장애 Pod 이 있던 노드의 경고 이벤트 */
function useNodeWarnings(it: Incident, from: number, to: number): { nodes: { name: string; uid: string }[]; events: KubeEvent[] } {
  const nodes = useIncidentNodes(it);
  const q = useQuery(nodeWarningsQuery(nodes.map((n) => n.uid), toIso(from), toIso(to)));
  return { nodes, events: q.data ?? [] };
}

/** 장애 30분 전부터 시작까지: 같은 네임스페이스의 다른 리소스, 장애 Pod 이 있던 노드에 있었던 일 */
function Elsewhere({ it, start }: { it: Incident; start: number }) {
  const ns = it.root.namespace || null;
  const q = useQuery(momentsQuery(ns, toIso(start - 30 * 60_000), toIso(start + 60_000)));
  const node = useNodeWarnings(it, start - 30 * 60_000, start + 60_000);
  const mine = new Set([it.root.uid, ...it.members.map((m) => m.resource.uid)]);
  const rows = [
    ...node.events.map((e) => ({ key: `n${e.id}`, at: e.ts, kind: "Node", text: `노드 ${e.object.name} ${e.reason}`, warn: true })),
    ...(q.data?.changes ?? [])
      .filter((c) => !mine.has(c.resource.uid) && !(c.root && mine.has(c.root.uid)) && c.status !== "healthy")
      .map((c) => ({ key: `c${c.id}`, at: c.observedAt, kind: c.resource.kind, text: `${c.resource.kind} ${c.resource.name} ${c.reason || "바뀜"}`, warn: false })),
    ...(q.data?.events ?? [])
      .filter((e) => !mine.has(e.object.uid) && !(e.root && mine.has(e.root.uid)))
      .map((e) => ({ key: `e${e.id}`, at: e.ts, kind: e.object.kind, text: `${e.object.name} ${e.reason}`, warn: true })),
  ]
    .sort((a, b) => (parseTime(b.at) ?? 0) - (parseTime(a.at) ?? 0))
    .slice(0, 5);
  return (
    <Card title="같은 시각 다른 곳">
      {rows.length === 0 ? (
        <p className="text-sm text-ink-3">{q.isPending ? "찾는 중" : "다른 곳에서 있었던 일이 없습니다."}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <li key={r.key} className="flex min-w-0 items-center gap-2 text-sm">
              {r.warn ? <WarnIcon width={14} height={14} className="shrink-0 text-st-degraded" /> : <ChangesIcon width={14} height={14} className="shrink-0 text-ink-3" />}
              <span className="min-w-0 flex-1 truncate text-ink" title={r.text}>
                {r.text}
              </span>
              <TimeText iso={r.at} relative={false} className="shrink-0 font-mono [&>span]:text-xs [&>span]:font-normal [&>span]:text-ink-3" />
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-ink-3">
        {node.nodes.length > 0 ? `같은 네임스페이스와 노드 ${node.nodes.map((n) => n.name).join(", ")} 에서` : "같은 네임스페이스에서"} 장애 30분 전부터 있었던 일
      </p>
    </Card>
  );
}

const LEVEL_TONE: Record<Cause["level"], "error" | "warn" | "neutral"> = { cause: "error", likely: "warn", context: "neutral" };

/** 원인 카드: 확신 정도, 설명, 근거 줄(3줄까지), 이어지는 곳 */
export function CauseCard({ c, usageTab, ask }: { c: Cause; usageTab: (() => void) | null; ask: ReactNode }) {
  const [all, setAll] = useState(false);
  const proof = all ? c.proof : c.proof.slice(0, 3);
  return (
    <li className={`${CARD} flex flex-col gap-2.5 px-5 py-4`}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Tag tone={LEVEL_TONE[c.level]}>{LEVEL_LABEL[c.level]}</Tag>
        <span className="min-w-0 flex-1 text-base font-bold break-words text-ink max-sm:basis-full">{c.title}</span>
        {c.where[0] ? (
          <span className="text-xs text-ink-3" title={c.where.join("\n")}>
            {c.where[0]}
            {c.where.length > 1 ? ` 외 ${c.where.length - 1}곳` : ""}
          </span>
        ) : null}
      </div>
      {c.detail ? <p className="text-sm break-words text-ink-2">{c.detail}</p> : null}
      {c.proof.some((p) => p.at) ? (
        <ul aria-label="근거" className="flex flex-col gap-1 rounded-md bg-raised px-3 py-2 text-sm">
          {proof.map((p, i) => (
            <li key={i} className="flex min-w-0 items-center gap-3 max-sm:items-baseline">
              <span className="min-w-0 flex-1 break-words text-ink-2 sm:truncate">{p.text}</span>
              {p.at ? <TimeText iso={p.at} relative={false} className="shrink-0 font-mono [&>span]:text-xs [&>span]:font-normal [&>span]:text-ink-3" /> : null}
            </li>
          ))}
          {c.proof.length > 3 && !all ? (
            <li>
              <button type="button" onClick={() => setAll(true)} className="text-xs font-semibold text-link hover:underline">
                {c.proof.length - 3}줄 더 보기
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold">
        {c.href ? (
          <Link to={c.href} className="text-link hover:underline">
            {c.hrefLabel}
          </Link>
        ) : null}
        {usageTab && (c.code === "oom" || c.code === "cpu" || c.code === "throttle" || c.code === "capacity") ? (
          <button type="button" onClick={usageTab} className="text-link hover:underline">
            사용량 탭
          </button>
        ) : null}
        {ask}
      </div>
    </li>
  );
}

const OWNER_RANK = (k: Kind) => (["Deployment", "StatefulSet", "DaemonSet", "Job", "CronJob"].includes(k) ? 0 : k === "ReplicaSet" ? 1 : k === "Pod" ? 2 : 3);
const BAD = /Crash|OOM|Error|Fail|BackOff|Evicted|Unschedulable|Quarantined/;

/** 리소스 탭: 나빠진 리소스 표(소유 순서), 고른 리소스 요약 */
export function MembersTab({ it, ev, restarts }: { it: Incident; ev: IncidentEvidence | undefined; restarts: ReactNode }) {
  const members = useMemo(() => [...it.members].sort((a, b) => OWNER_RANK(a.resource.kind) - OWNER_RANK(b.resource.kind) || b.restarts - a.restarts), [it.members]);
  const fallback = members.filter((m) => m.resource.kind === "Pod").sort((a, b) => b.restarts - a.restarts)[0] ?? members[0];
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = members.find((m) => m.resource.uid === picked) ?? fallback;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex min-w-0 flex-col gap-4">
        <h3 className="text-base font-bold text-ink">나빠진 리소스 {it.memberCount}</h3>
        <div className={`${CARD} overflow-x-auto`}>
          <table className="phone-stack w-full min-w-[620px] text-sm">
            <caption className="sr-only">장애에 든 리소스</caption>
            <thead className="bg-raised text-xs text-ink-2">
              <tr>
                <th scope="col" className="px-4 py-2.5 text-left font-semibold">리소스</th>
                <th scope="col" className="px-4 py-2.5 text-left font-semibold">이유</th>
                <th scope="col" className="px-4 py-2.5 text-left font-semibold">나빴던 때</th>
                <th scope="col" className="px-4 py-2.5 text-left font-semibold">재시작</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const start = parseTime(m.start) ?? 0;
                const end = m.end === null ? null : (parseTime(m.end) ?? start);
                const on = chosen?.resource.uid === m.resource.uid;
                return (
                  <tr key={m.resource.uid} aria-selected={on} onClick={() => setPicked(m.resource.uid)} className="cursor-pointer border-t border-line align-middle hover:bg-raised aria-selected:bg-accent-soft">
                    <td className="stack-main px-4 py-2.5">
                      <button type="button" onClick={() => setPicked(m.resource.uid)} className="flex min-w-0 items-center gap-2 text-left" title={`${m.resource.name} 고르기`}>
                        <KindGlyph kind={m.resource.kind} size={15} className="text-ink-3" />
                        <span className="truncate font-bold text-ink">{m.resource.name}</span>
                        <span className="shrink-0 text-xs text-ink-3">{m.resource.kind}</span>
                      </button>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="flex flex-wrap gap-1">
                        {m.reasons.map((r) => (
                          <span key={r} title={reasonLine(r)}>
                            <Tag tone={BAD.test(r) ? "error" : "warn"}>{r}</Tag>
                          </span>
                        ))}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-ink-2">
                      <TimeText iso={m.start} relative={false} className="[&>span]:font-normal" />
                      {end === null ? " 부터 지금까지" : end === start ? " 순간" : ` 부터 ${formatElapsed(end - start)}`}
                    </td>
                    <td data-label="재시작" className="tnum px-4 py-2.5">
                      {m.restarts > 0 ? <b className="text-ink">{m.restarts}회</b> : <span className="text-ink-3">—</span>}
                      {m.oomKills > 0 ? <span className="ml-1.5 text-xs text-ink-3">OOM {m.oomKills}</span> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {it.memberCount > it.members.length ? <p className="border-t border-line px-4 py-2 text-xs text-ink-3">리소스가 많아 {it.members.length}개만 보여 줍니다 (모두 {it.memberCount}개).</p> : null}
        </div>
        {restarts}
      </div>
      {chosen ? <Picked it={it} ev={ev} uid={chosen.resource.uid} name={chosen.resource.name} kind={chosen.resource.kind} /> : null}
    </div>
  );
}

function Picked({ it, ev, uid, name, kind }: { it: Incident; ev: IncidentEvidence | undefined; uid: string; name: string; kind: Kind }) {
  const [url] = useUrlState();
  const at = it.end === null ? url.at : it.start;
  const q = useQuery(resourceDetailQuery(uid, at));
  const r = q.data?.resource;
  const cs = (ev?.containers ?? []).filter((c) => c.pod?.uid === uid);
  const image = cs[0]?.image ?? r?.summary?.images?.[0];
  const sum = (key: "requests" | "limits", res: "memory" | "cpu") => {
    let total = 0;
    for (const c of cs) {
      const v = parseQuantity(c[key]?.[res]);
      if (v === null) return null;
      total += v;
    }
    return cs.length > 0 ? total : null;
  };
  const mem = (v: number | null) => (v === null ? "없음" : bytesText(v).replace(".0", ""));
  const cpu = (v: number | null) => (v === null ? "없음" : `${Math.round(v * 1000)}m`);
  const inspect = `/inspect/${encodeURIComponent(uid)}`;
  const rows: [string, ReactNode][] = [
    ["상태", r ? <StatusPill status={r.status} reason={r.reason || undefined} className="py-0.5! text-xs!" /> : "—"],
    ...(r?.summary?.node ? ([["노드", r.summary.node]] as [string, ReactNode][]) : []),
    ...(image ? ([["이미지", <span className="font-mono text-xs break-all">{image}</span>]] as [string, ReactNode][]) : []),
    ...(cs.length > 0
      ? ([
          ["메모리 요청 / 한도", `${mem(sum("requests", "memory"))} / ${mem(sum("limits", "memory"))}`],
          ["CPU 요청 / 한도", `${cpu(sum("requests", "cpu"))} / ${cpu(sum("limits", "cpu"))}`],
        ] as [string, ReactNode][])
      : []),
    ...(r ? ([["처음 본 때", <TimeText iso={r.firstSeenAt} relative={false} dated className="[&>span]:font-normal" />]] as [string, ReactNode][]) : []),
  ];
  return (
    <section aria-label="고른 리소스" className={`${CARD} flex flex-col gap-3 self-start px-5 py-4`}>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-base font-bold text-ink">고른 리소스</h3>
        <Link to={{ pathname: inspect, search: carrySearch(url) }} className="text-sm font-semibold text-link hover:underline">
          자세히 보기
        </Link>
      </div>
      <p className="flex min-w-0 items-center gap-2 text-base font-bold text-ink">
        <KindGlyph kind={kind} size={16} className="text-st-error" />
        <span className="truncate">{name}</span>
      </p>
      <dl className="flex flex-col gap-2.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex flex-col gap-0.5">
            <dt className="text-xs text-ink-3">{k}</dt>
            <dd className="text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex gap-4 text-sm font-semibold">
        {kind === "Pod" ? (
          <Link to={{ pathname: inspect, search: withView(carrySearch(url), "logs") }} className="text-link hover:underline">
            로그
          </Link>
        ) : null}
        <Link to={{ pathname: "/explore", search: carrySearch(url, { uid, tab: "graph", at: it.start }) }} className="text-link hover:underline">
          관계 그래프
        </Link>
      </div>
    </section>
  );
}

function maxOf(points: readonly UsagePoint[]): UsagePoint | null {
  return points.reduce<UsagePoint | null>((m, p) => (m === null || p.v > m.v ? p : m), null);
}

/** 사용량 탭: 숫자 넷(메모리 최고, CPU 최고, CPU 제한 걸림, 요청보다 많이 쓴 때)과 Pod 마다 메모리·CPU */
export function UsageTab({ ev, it, shown, now, chart }: { ev: IncidentEvidence; it: Incident; shown: NonNullable<ReturnType<typeof usageOf>>; now: number; chart: ReactNode }) {
  const { usage, pods } = shown;
  const start = parseTime(it.start) ?? 0;
  const limitOf = (uid: string, res: "memory" | "cpu") => {
    const cs = ev.containers.filter((c) => c.pod?.uid === uid);
    let total = 0;
    for (const c of cs) {
      const v = res === "memory" ? c.memoryLimitBytes : c.cpuLimitMicro;
      if (!v) return null;
      total += res === "memory" ? v : v / 1e6;
    }
    return cs.length > 0 ? total : null;
  };
  const requestOf = (uid: string) => {
    const cs = ev.containers.filter((c) => c.pod?.uid === uid);
    let total = 0;
    for (const c of cs) {
      const v = parseQuantity(c.requests?.memory);
      if (v === null) return null;
      total += v;
    }
    return cs.length > 0 ? total : null;
  };
  let mem: { p: UsagePoint; limit: number | null } | null = null;
  let cpu: { p: UsagePoint; limit: number | null } | null = null;
  let over = 0;
  let during = 0;
  let request: number | null = null;
  for (const uid of pods) {
    const pod = usage.pods.get(uid);
    const m = maxOf(pointsOf(pod, "memory"));
    const c = maxOf(pointsOf(pod, "cpu"));
    if (m && (!mem || m.v > mem.p.v)) mem = { p: m, limit: limitOf(uid, "memory") };
    if (c && (!cpu || c.v > cpu.p.v)) cpu = { p: c, limit: limitOf(uid, "cpu") };
    const req = requestOf(uid);
    if (req !== null) {
      request = request === null ? req : Math.min(request, req);
      for (const p of pointsOf(pod, "memory")) {
        if (p.t < start) continue;
        during++;
        if (p.v > req) over++;
      }
    }
  }
  const throttle = ev.throttle && ev.throttle.length > 0 ? Math.max(...ev.throttle.map((t) => t.ratio)) : null;
  const pct = (v: number, of: number | null) => (of ? Math.round((v / of) * 100) : null);
  const memPct = mem ? pct(mem.p.v, mem.limit) : null;
  const cpuPct = cpu ? pct(cpu.p.v, cpu.limit) : null;
  const overPct = during > 0 ? Math.round((over / during) * 100) : null;
  const cards: { k: string; v: string; sub: string; tone: string }[] = [
    { k: "메모리 최고", v: mem ? bytesText(mem.p.v).replace(".0", "") : "—", sub: mem ? `${memPct !== null ? `한도의 ${memPct}% · ` : ""}${formatClock(mem.p.t, now)}` : "기록 없음", tone: memPct !== null && memPct >= 90 ? "text-st-error" : "text-ink" },
    { k: "CPU 최고", v: cpu ? `${Math.round(cpu.p.v * 1000)}m` : "—", sub: cpu ? (cpuPct !== null ? `한도의 ${cpuPct}%` : "한도 없음") : "기록 없음", tone: cpuPct !== null && cpuPct >= 90 ? "text-st-error" : "text-ink" },
    { k: "CPU 제한 걸림", v: throttle === null ? "—" : `${Math.round(throttle * 100)}%`, sub: throttle === null ? "throttle 기록 없음" : "장애 앞뒤 가장 많이 막힌 비율", tone: throttle !== null && throttle >= 0.25 ? "text-st-degraded" : "text-ink" },
    { k: "요청보다 많이 쓴 때", v: overPct === null ? "—" : `${overPct}%`, sub: request === null ? "메모리 요청 없음" : `장애 동안 요청 ${bytesText(request).replace(".0", "")} 넘음`, tone: overPct !== null && overPct >= 50 ? "text-st-degraded" : "text-ink" },
  ];
  return (
    <div className="flex flex-col gap-4">
      <dl aria-label="사용량 요약" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((c) => (
          <div key={c.k} className={`${CARD} flex flex-col gap-1 px-5 py-4`}>
            <dt className="text-xs font-semibold text-ink-2">{c.k}</dt>
            <dd className={`tnum text-2xl font-bold ${c.tone}`}>{c.v}</dd>
            <dd className="text-xs text-ink-3">{c.sub}</dd>
          </div>
        ))}
      </dl>
      {chart}
    </div>
  );
}

const REASON_COLOR = ["bg-st-degraded", "bg-st-error", "bg-accent", "bg-ink-3"];

/** 경고 탭: 분마다 막대(이유별 색), 이유 칩, 표 */
export function WarningsTab({ it, now }: { it: Incident; now: number }) {
  const [reason, setReason] = useState<string | null>(null);
  const start = parseTime(it.start) ?? now;
  const end = it.end === null ? now : (parseTime(it.end) ?? now);
  const ns = it.root.namespace || null;
  const q = useQuery(momentsQuery(ns, toIso(start - 5 * 60_000), toIso(end)));
  const node = useNodeWarnings(it, start - 5 * 60_000, end);
  const mine = new Set([it.root.uid, ...it.members.map((m) => m.resource.uid)]);
  // 노드 경고도 함께: 장애 Pod 이 있던 노드의 것
  const events = [...(q.data?.events ?? []).filter((e) => mine.has(e.object.uid) || (e.root && mine.has(e.root.uid))), ...node.events];
  const warnings = useMemo(() => [...(it.warnings ?? []), ...nodeWarningRows(node.events)], [it.warnings, node.events]);
  const reasons = [...new Map(warnings.map((w) => [w.reason, 0])).keys()].map((r) => ({ r, n: warnings.filter((w) => w.reason === r).reduce((s, w) => s + w.count, 0) })).sort((a, b) => b.n - a.n);
  const color = (r: string) => REASON_COLOR[Math.max(0, reasons.findIndex((x) => x.r === r)) % REASON_COLOR.length] ?? "bg-ink-3";
  const b = bins(start - 5 * 60_000, end, 24);
  const stacks = Array.from({ length: b.n }, (_, i) => {
    const lo = b.start + i * b.size;
    const hi = lo + b.size;
    const by = new Map<string, number>();
    for (const e of events) {
      const t = parseTime(e.ts) ?? 0;
      if (t >= lo && t < hi) by.set(e.reason, (by.get(e.reason) ?? 0) + Math.max(1, e.count));
    }
    return by;
  });
  const top = Math.max(1, ...stacks.map((s) => [...s.values()].reduce((a, v) => a + v, 0)));
  const total = reasons.reduce((s, r) => s + r.n, 0);
  const shown = reason ? warnings.filter((w) => w.reason === reason) : warnings;
  const firstOf = (r: string, uid: string) => {
    const ts = events.filter((e) => e.reason === r && e.object.uid === uid).map((e) => parseTime(e.firstTs ?? e.ts) ?? Infinity);
    const t = Math.min(...ts);
    return Number.isFinite(t) ? t : null;
  };
  if (warnings.length === 0) return <Nothing text="장애 동안 나온 경고가 없습니다." />;
  return (
    <div className="flex flex-col gap-4">
      {events.length > 0 ? (
        <Card
          title="분마다 경고"
          aside={
            <span className="flex flex-wrap gap-3 text-xs text-ink-2">
              {reasons.slice(0, 4).map((r) => (
                <span key={r.r} className="inline-flex items-center gap-1.5">
                  <span aria-hidden className={`h-2 w-3 rounded-sm ${color(r.r)}`} />
                  {r.r}
                </span>
              ))}
            </span>
          }
        >
          <div role="img" aria-label="분마다 경고 수" className="flex h-16 items-end gap-[3px]">
            {stacks.map((s, i) => {
              const sum = [...s.values()].reduce((a, v) => a + v, 0);
              return (
                <span key={i} className="flex h-full flex-1 flex-col-reverse" title={`${formatClock(b.start + i * b.size, now)} ${sum}건`}>
                  {sum === 0 ? <span className="h-[2px] bg-line" /> : [...s.entries()].map(([r, n]) => <span key={r} className={color(r)} style={{ height: `${(n / top) * 100}%` }} />)}
                </span>
              );
            })}
          </div>
          <div className="tnum mt-1.5 flex justify-between text-xs text-ink-3">
            <span>{formatClock(b.start, now)}</span>
            <span>{formatClock(b.start + b.n * b.size, now)}</span>
          </div>
        </Card>
      ) : null}
      <div role="group" aria-label="이유로 거르기" className="flex flex-wrap gap-2">
        {[{ r: null as string | null, label: "모두", n: total }, ...reasons.map((x) => ({ r: x.r as string | null, label: x.r, n: x.n }))].map((c) => (
          <button key={c.label} type="button" aria-pressed={reason === c.r} onClick={() => setReason(c.r)} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 text-sm font-semibold text-ink hover:bg-raised aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-ink">
            {c.label}
            <span className="tnum text-xs font-normal opacity-75">{c.n}</span>
          </button>
        ))}
      </div>
      <div className={`${CARD} overflow-x-auto`}>
        <table aria-label="장애 동안의 경고" className="phone-stack w-full min-w-[720px] text-sm">
          <thead className="bg-raised text-xs text-ink-2">
            <tr>
              <th scope="col" className="px-4 py-2.5 text-left font-semibold">이유</th>
              <th scope="col" className="px-4 py-2.5 text-left font-semibold">횟수</th>
              <th scope="col" className="px-4 py-2.5 text-left font-semibold">내용</th>
              <th scope="col" className="px-4 py-2.5 text-left font-semibold">리소스</th>
              <th scope="col" className="px-4 py-2.5 text-left font-semibold">처음 ~ 마지막</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((w, i) => {
              const first = firstOf(w.reason, w.resource.uid);
              const last = parseTime(w.last);
              return (
                <tr key={`${w.resource.uid}-${w.reason}-${i}`} className="border-t border-line align-top">
                  <td className="stack-main px-4 py-2.5">
                    <span className="flex items-center gap-2 font-bold text-ink" title={warningTitle(w.reason, w.probe)}>
                      <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${color(w.reason)}`} />
                      {w.reason}
                    </span>
                  </td>
                  <td data-label="횟수" className="tnum px-4 py-2.5 font-bold text-ink">{w.count}</td>
                  <td className="px-4 py-2.5 break-words text-ink-2">{w.message}</td>
                  <td className="px-4 py-2.5 text-ink-2">{w.resource.kind === "Node" ? `노드 ${w.resource.name}` : w.resource.name}</td>
                  <td className="tnum px-4 py-2.5 whitespace-nowrap text-ink-2">
                    {(() => {
                      const span = `${first !== null && last !== null && first < last ? `${formatClock(first, now)} ~ ` : ""}${last !== null ? formatClock(last, now) : "—"}`;
                      // 줄의 시각을 누르면 그 경고 앞뒤를 재연으로
                      const to = last !== null ? warningReplay(it.root, first ?? last, now, ns) : null;
                      return to ? (
                        <Link to={to} title="이 경고 앞뒤 5분을 재연으로 봅니다" className="underline decoration-line-strong underline-offset-4 hover:text-ink">
                          {span}
                        </Link>
                      ) : (
                        span
                      );
                    })()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 보안 사건 탭: 무엇을 살폈는지 세 숫자, 있으면 격리 이야기 */
export function SecurityTab({ it, ev, jailed, now, stories }: { it: Incident; ev: IncidentEvidence | undefined; jailed: number; now: number; stories: ReactNode }) {
  const runtime = (ev?.findings ?? []).filter((f) => f.code === "security").length;
  const blocked = (it.warnings ?? []).filter((w) => /Denied|Blocked|PolicyVerdict/i.test(w.reason)).reduce((s, w) => s + w.count, 0);
  const cards = [
    { k: "격리된 파드", v: jailed, sub: "런타임 탐지로 격리된 것" },
    { k: "런타임 탐지", v: runtime, sub: "프로세스·파일·네트워크" },
    { k: "막힌 요청", v: blocked, sub: "네트워크 정책이 막은 것" },
  ];
  const none = jailed + runtime + blocked === 0;
  return (
    <div className="flex flex-col gap-4">
      <section aria-label="살핀 것" className={`${CARD} flex flex-col gap-5 px-5 py-6`}>
        {none ? (
          <div className="flex flex-col items-center gap-2 text-center">
            <ShieldIcon width={28} height={28} className="text-st-healthy" />
            <p className="text-base font-bold text-ink">이 장애 동안 보안 사건이 없습니다</p>
            <p className="text-sm text-ink-2">
              {formatClock(parseTime(it.start) ?? now, now)} 부터 {it.end === null ? "지금" : formatClock(parseTime(it.end) ?? now, now)}까지 {it.root.name} 의 Pod 에서 격리·탐지·막힌 요청이 없었습니다.
            </p>
          </div>
        ) : null}
        <dl className="grid gap-3 sm:grid-cols-3">
          {cards.map((c) => (
            <div key={c.k} className="flex flex-col gap-1 rounded-md bg-raised px-4 py-3">
              <dt className="text-xs text-ink-2">{c.k}</dt>
              <dd className={`tnum text-xl font-bold ${c.v > 0 ? "text-st-error" : "text-ink"}`}>{c.v}</dd>
              <dd className="text-xs text-ink-3">{c.sub}</dd>
            </div>
          ))}
        </dl>
      </section>
      {stories}
    </div>
  );
}
