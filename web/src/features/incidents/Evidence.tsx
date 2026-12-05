import { useQuery } from "@tanstack/react-query";
import { incidentEvidenceQuery } from "../../api/queries";
import type { Incident, IncidentEvidence, IncidentFinding } from "../../api/types";
import { ErrorState, SkeletonRows } from "../../components/States";
import { TimeText } from "../../components/TimeText";
import { UsageChart } from "../../components/UsageChart";
import { JailStories } from "../security/JailStories";
import { findingText, LEVEL_LABEL } from "../../lib/incidents";
import { parseTime } from "../../lib/time";
import { indexUsage, pointsOf } from "../../lib/usage";

const LEVEL_CLASS: Record<IncidentFinding["level"], string> = {
  cause: "border-st-error text-st-error",
  likely: "border-st-degraded text-st-degraded",
  context: "border-line-strong text-ink-3",
};

function Finding({ f, start }: { f: IncidentFinding; start: string }) {
  const t = findingText(f, start);
  return (
    <li className="flex min-w-0 gap-2.5 py-1.5">
      <span className={`mt-0.5 inline-flex h-5 shrink-0 items-center rounded border px-1.5 text-[11px] font-bold ${LEVEL_CLASS[f.level]}`}>{LEVEL_LABEL[f.level]}</span>
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-ink">{t.title}</span>
        {t.detail ? (
          <span className="block text-xs break-words text-ink-2" title={t.detail}>
            {t.detail}
          </span>
        ) : null}
      </span>
    </li>
  );
}

type Restart = IncidentEvidence["restarts"][number];

/** 재시작: 컨테이너마다 한 줄로 묶고(횟수, 처음·마지막, 종료 이유별 횟수), 시각별 목록은 펼쳐 본다. 같은 줄 수십 개가 화면을 덮지 않게. */
function Restarts({ restarts }: { restarts: Restart[] }) {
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
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full min-w-[560px] text-sm">
        <caption className="px-3 pt-2 text-left text-sm font-bold text-ink">재시작 {restarts.length}번</caption>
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
              <td className="truncate px-3 py-1.5 text-ink">
                {g.pod} / {g.container}
              </td>
              <td className="tnum px-3 py-1.5 text-right font-semibold text-ink">{g.count}</td>
              <td className="px-3 py-1.5 text-ink-2">
                <TimeText iso={g.first} relative={false} />
                {g.last !== g.first ? (
                  <>
                    {" ~ "}
                    <TimeText iso={g.last} relative={false} />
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
                <TimeText iso={r.at} relative={false} />
                {` ${groups.size > 1 ? `${r.pod.name} / ${r.container} · ` : ""}${r.reason || "이유 모름"}${r.exitCode !== null ? ` (${r.exitCode})` : ""}`}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/** 사용량을 그릴 Pod: 장애에 든 파드(재시작한 것 먼저), 많아야 둘. 장애와 상관없는 파드로 채우지 않는다. */
function chartPods(ev: IncidentEvidence, it: Incident): string[] {
  const items = new Set((ev.usage?.items ?? []).map((p) => p.uid));
  const members = it.members.filter((m) => m.resource.kind === "Pod").map((m) => m.resource.uid);
  const restarted = [...new Set(ev.restarts.map((r) => r.pod.uid))];
  const wanted = [...new Set([...restarted.filter((u) => members.includes(u)), ...members, ...restarted])];
  return wanted.filter((uid) => items.has(uid)).slice(0, 2);
}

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

export function Evidence({ it }: { it: Incident }) {
  const q = useQuery(incidentEvidenceQuery({ root: it.root.uid, start: it.start, end: it.end }));
  if (q.isPending) return <SkeletonRows rows={3} height={40} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const ev = q.data;
  const usage = indexUsage(ev.usage ?? undefined);
  const start = parseTime(it.start) ?? 0;
  const pods = chartPods(ev, it);
  const memberPods = it.members.filter((m) => m.resource.kind === "Pod");
  const main = ev.findings.filter((f) => f.level !== "context");
  const context = ev.findings.filter((f) => f.level === "context");
  // 격리된 파드: 근거의 보안 경고, 또는 장애 이유가 Quarantined 인 파드 (경고 이벤트가 근거 구간 밖에 있어도)
  const jailed = [
    ...new Set([
      ...ev.findings.filter((f) => f.code === "security" && f.resource).map((f) => f.resource?.uid ?? ""),
      ...it.members.filter((m) => m.resource.kind === "Pod" && m.reasons.includes("Quarantined")).map((m) => m.resource.uid),
    ]),
  ];
  // 보안 사건이면 사건 경과가 곧 근거다: 규칙으로 찾은 단서 가운데 보안 경고 자체는 겹치므로 뺀다.
  const clues = jailed.length > 0 ? main.filter((f) => f.code !== "security") : main;
  return (
    <section aria-label="근거" className="mt-3 space-y-4">
      {jailed.length > 0 ? (
        <div>
          <h3 className="text-sm font-bold text-ink">보안 사건 경과</h3>
          <p className="mb-2 text-xs text-ink-3">파드 안에서 무엇을 실행했고 Tetragon 이 무엇을 막았는지, 알림과 격리(누가 했는지), 새 파드, 조사, 격리 뒤에 생긴 일을 시각 순으로 봅니다.</p>
          <JailStories namespace={it.root.namespace} pods={jailed} />
        </div>
      ) : null}
      <div>
        <h3 className="text-sm font-bold text-ink">{jailed.length > 0 ? "그 밖에 규칙으로 찾은 단서" : "규칙으로 찾은 단서"}</h3>
        {ev.findings.length > 0 ? (
          <>
            {clues.length > 0 ? (
              <ul className="mt-1 divide-y divide-line">
                {clues.map((f, i) => (
                  <Finding key={`${f.code}-${i}`} f={f} start={it.start} />
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-sm text-ink-2">원인으로 볼 만한 기록은 없고, 장애 앞 2시간 안의 변경만 참고로 있습니다.</p>
            )}
            {context.length > 0 ? (
              <details className="mt-1" open={main.length === 0 && context.length <= 3}>
                <summary className="cursor-pointer text-sm font-semibold text-ink-2">장애 30분보다 앞의 변경 {context.length}건 (참고)</summary>
                <ul className="divide-y divide-line">
                  {context.map((f, i) => (
                    <Finding key={`${f.code}-${i}`} f={f} start={it.start} />
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        ) : (
          <p className="mt-1 text-sm text-ink-2">
            규칙으로 찾은 근거가 없습니다. 장애 앞 2시간 동안 이미지·한도·복제본 변경, kubectl 직접 수정, 배포, ConfigMap 변경이 기록되지 않았고, 재시작·볼륨·스케줄링 경고도 없습니다. 재연과 이벤트에서 그때의 흐름을 보세요.
          </p>
        )}
        {ev.truncated ? <p className="mt-1 text-xs text-ink-3">관측이 많아 최근 것만 살폈습니다.</p> : null}
      </div>
      {usage && pods.length === 0 && memberPods.length > 0 ? (
        <p className="text-xs text-ink-3">{`장애에 든 파드(${memberPods.map((m) => m.resource.name).join(", ")})의 사용량 측정이 그 구간에 없어 그래프를 그리지 않습니다.`}</p>
      ) : null}
      {usage && pods.length > 0 ? (
        <div>
          <h3 className="text-sm font-bold text-ink">그때의 사용량</h3>
          <p className="text-xs text-ink-3">장애 30분 전부터. 빨간 점선은 한도, 세로선은 재시작(빨강은 OOM)과 장애 시작입니다. 30초마다 측정한 값이라 짧은 치솟음은 안 보일 수 있습니다.</p>
          {pods.map((uid) => {
            const pod = usage.pods.get(uid);
            const marks = [
              { t: start, label: "장애 시작", tone: "warn" as const },
              ...ev.restarts
                .filter((r) => r.pod.uid === uid)
                .map((r) => ({ t: parseTime(r.at) ?? 0, label: `${r.container} 재시작 (${r.reason || "이유 모름"}${r.exitCode !== null ? `, ${r.exitCode}` : ""})`, tone: r.reason === "OOMKilled" ? ("error" as const) : ("warn" as const) })),
            ];
            return (
              <div key={uid} className="mt-2">
                <p className="truncate text-sm font-semibold text-ink-2">
                  {pod?.name ?? uid}
                  {pod?.deleted ? <span className="ml-1.5 text-xs font-normal text-ink-3">(지금은 지워짐)</span> : null}
                </p>
                <div className="grid gap-4 lg:grid-cols-2">
                  <UsageChart metric="memory" points={pointsOf(pod, "memory")} from={usage.from} to={usage.to} step={usage.step} request={null} live={false} limit={podLimit(ev, uid, "memory")} marks={marks} />
                  <UsageChart metric="cpu" points={pointsOf(pod, "cpu")} from={usage.from} to={usage.to} step={usage.step} request={null} live={false} limit={podLimit(ev, uid, "cpu")} marks={marks} />
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      {ev.restarts.length > 0 ? <Restarts restarts={ev.restarts} /> : null}
    </section>
  );
}
