import { useState } from "react";
import type { Incident, IncidentEvidence } from "../../api/types";
import { KindGlyph } from "../../components/KindGlyph";
import { TimeText } from "../../components/TimeText";
import { UsageChart } from "../../components/UsageChart";
import { parseTime } from "../../lib/time";
import { indexUsage, pointsOf } from "../../lib/usage";

type Restart = IncidentEvidence["restarts"][number];

/** 재시작: 컨테이너마다 한 줄로 묶고(횟수, 처음·마지막, 종료 이유별 횟수), 시각별 목록은 펼쳐 본다. 같은 줄 수십 개가 화면을 덮지 않게. */
export function Restarts({ restarts }: { restarts: Restart[] }) {
  const groups = new Map<string, { pod: string; container: string; count: number; first: string; last: string; why: Map<string, number>; oom: boolean }>();
  for (const r of restarts) {
    const key = `${r.pod.uid}/${r.container}`;
    const g = groups.get(key) ?? { pod: r.pod.name, container: r.container, count: 0, first: r.at, last: r.at, why: new Map<string, number>(), oom: false };
    g.count += r.count;
    if (r.at < g.first) g.first = r.at;
    if (r.at > g.last) g.last = r.at;
    const why = `${r.reason || "이유 모름"}${r.exitCode !== null ? ` (${r.exitCode})` : ""}`;
    g.why.set(why, (g.why.get(why) ?? 0) + r.count);
    g.oom ||= r.reason === "OOMKilled";
    groups.set(key, g);
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface">
      <table className="phone-stack w-full min-w-[560px] text-sm">
        <caption className="px-4 max-sm:block pt-3 pb-1 text-left text-base font-bold text-ink">재시작 {restarts.reduce((n, r) => n + r.count, 0)}번</caption>
        <thead className="text-xs text-ink-2">
          <tr>
            <th scope="col" className="px-3 py-1.5 text-left font-semibold">Pod / 컨테이너</th>
            <th scope="col" className="px-3 py-1.5 text-right font-semibold">횟수</th>
            <th scope="col" className="px-3 py-1.5 text-left font-semibold">처음 ~ 마지막</th>
            <th scope="col" className="px-3 py-1.5 text-left font-semibold">직전 종료 (종료 코드)</th>
          </tr>
        </thead>
        <tbody>
          {[...groups.entries()].map(([key, g]) => (
            <tr key={key} className="border-t border-line">
              <td className="stack-main truncate px-3 py-1.5 text-ink">
                {g.pod} / {g.container}
              </td>
              <td data-label="횟수" className="tnum px-3 py-1.5 text-right font-semibold text-ink">{g.count}</td>
              <td className="px-3 py-1.5 text-ink-2">
                <TimeText iso={g.first} relative={false} dated />
                {g.last !== g.first ? (
                  <>
                    {" ~ "}
                    <TimeText iso={g.last} relative={false} dated />
                  </>
                ) : null}
              </td>
              <td className={`px-3 py-1.5 font-semibold ${g.oom ? "text-st-error" : "text-ink-2"}`}>
                {[...g.why.entries()].map(([w, n]) => (g.why.size > 1 || n > 1 ? `${w} ×${n}` : w)).join(", ")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {restarts.length > groups.size ? (
        <details className="border-t border-line px-3 py-1.5">
          <summary className="cursor-pointer text-xs font-semibold text-ink-2">시각별로 보기</summary>
          <ul aria-label="재시작 시각" className="mt-1 columns-1 gap-6 text-xs text-ink-2 sm:columns-2 lg:columns-3">
            {restarts.map((r, i) => (
              <li key={`${r.at}-${r.pod.uid}-${r.container}-${i}`} className="tnum py-0.5">
                <TimeText iso={r.at} relative={false} dated />
                {` ${groups.size > 1 ? `${r.pod.name} / ${r.container} · ` : ""}${r.reason || "이유 모름"}${r.exitCode !== null ? ` (${r.exitCode})` : ""}`}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** 사용량을 그릴 Pod: 장애에 든 파드, 재시작이 많은 것 먼저. 장애와 상관없는 파드로 채우지 않는다. 처음에는 둘만 보인다. */
function chartPods(ev: IncidentEvidence, it: Incident): string[] {
  const items = new Set((ev.usage?.items ?? []).map((p) => p.uid));
  const members = it.members.filter((m) => m.resource.kind === "Pod").map((m) => m.resource.uid);
  const count = new Map<string, number>();
  for (const r of ev.restarts) count.set(r.pod.uid, (count.get(r.pod.uid) ?? 0) + 1);
  const restarted = [...count.keys()].sort((a, b) => (count.get(b) ?? 0) - (count.get(a) ?? 0));
  const wanted = [...new Set([...restarted.filter((u) => members.includes(u)), ...members, ...restarted])];
  return wanted.filter((uid) => items.has(uid));
}

const FIRST_PODS = 2;

/** Pod 의 컨테이너 한도 합. 하나라도 한도가 없으면 null (합이 한도가 아니다). */
function podLimit(ev: IncidentEvidence, pod: string, metric: "cpu" | "memory"): number | null {
  const own = ev.containers.filter((c) => c.pod?.uid === pod);
  const cs = own.length > 0 ? own : ev.containers.filter((c) => !c.pod);
  if (cs.length === 0) return null;
  let sum = 0;
  for (const c of cs) {
    const v = metric === "memory" ? c.memoryLimitBytes : c.cpuLimitMicro;
    if (!v) return null;
    sum += metric === "memory" ? v : v / 1e6;
  }
  return sum;
}

/** 그때의 사용량. 그릴 파드가 없으면 null (탭을 두지 않는다). */
export function usageOf(ev: IncidentEvidence, it: Incident) {
  const usage = indexUsage(ev.usage ?? undefined);
  const pods = usage ? chartPods(ev, it) : [];
  return usage && pods.length > 0 ? { usage, pods } : null;
}

export function UsageView({ ev, it, shown }: { ev: IncidentEvidence; it: Incident; shown: NonNullable<ReturnType<typeof usageOf>> }) {
  const { usage } = shown;
  const [all, setAll] = useState(false);
  const pods = all ? shown.pods : shown.pods.slice(0, FIRST_PODS);
  const more = shown.pods.length - pods.length;
  const start = parseTime(it.start) ?? 0;
  return (
    <div className="flex flex-col gap-4">
      {pods.map((uid) => {
        const pod = usage.pods.get(uid);
        const marks = [
          { t: start, label: "장애 시작", tone: "warn" as const },
          ...ev.restarts
            .filter((r) => r.pod.uid === uid)
            .map((r) => ({ t: parseTime(r.at) ?? 0, label: `${r.container} 재시작 (${r.reason || "이유 모름"}${r.exitCode !== null ? `, ${r.exitCode}` : ""})`, tone: r.reason === "OOMKilled" ? ("error" as const) : ("warn" as const) })),
        ];
        return (
          <section key={uid} aria-label={`${pod?.name ?? uid} 사용량`} className="rounded-lg border border-line bg-surface px-5 py-4">
            <p className="mb-2 flex min-w-0 items-center gap-2 text-base font-bold text-ink">
              <KindGlyph kind="Pod" size={15} className="text-ink-3" />
              <span className="truncate">{pod?.name ?? uid}</span>
              {pod?.deleted ? <span className="text-xs font-normal text-ink-3">(지금은 지워짐)</span> : null}
            </p>
            <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-2">
              <UsageChart metric="memory" points={pointsOf(pod, "memory")} from={usage.from} to={usage.to} step={usage.step} request={null} live={false} limit={podLimit(ev, uid, "memory")} marks={marks} />
              <UsageChart metric="cpu" points={pointsOf(pod, "cpu")} from={usage.from} to={usage.to} step={usage.step} request={null} live={false} limit={podLimit(ev, uid, "cpu")} marks={marks} />
            </div>
            <p className="mt-2 text-xs text-ink-3">붉은 점선은 한도, 세로선은 장애 시작과 재시작입니다. 30초마다 잰 값이라 짧은 치솟음은 안 보일 수 있습니다.</p>
          </section>
        );
      })}
      {more > 0 ? (
        <button type="button" onClick={() => setAll(true)} className="self-start rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm font-semibold text-ink hover:bg-raised">
          Pod {more}개 더 보기
        </button>
      ) : null}
    </div>
  );
}
