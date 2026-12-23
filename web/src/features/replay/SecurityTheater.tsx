import { useMemo, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { integrationsQuery, quarantineQuery } from "../../api/queries";
import type { WebRequest } from "../../lib/accessLog";
import { useWebRequestReader } from "../security/webRequestReader";
import { formatElapsed } from "../../lib/replay";
import {
  episodeAt,
  linesAt,
  securityEpisodes,
  type Episode,
  type TheaterLine,
} from "../../lib/securityScene";
import { formatClock } from "../../lib/time";
import { ShieldIcon } from "../../components/icons";
import { useView } from "./view";

// 관계 재연 위에 겹치는 보안 장면. 커서가 격리된 파드의 사건 구간에 들어오면
// 파드를 확대해 터미널(또는 웹 요청)에서 친 명령과 Tetragon 의 차단을 보여 주고,
// 격리 시각에는 탐지 → 라벨 패치 → 통신 차단 → 새 Pod 로 넘어간다. 모든 장면은 재연 커서(재생·멈춤·이동)를 따른다.

const delay = (s: number): CSSProperties => ({ animationDelay: `${s}s` });

function policyOf(l: TheaterLine): string {
  return l.policies.find((p) => p.endsWith("-block")) ?? l.policies[0] ?? "";
}

const ENTRY_TITLE: Record<Episode["entry"], (ep: Episode) => string> = {
  terminal: (ep) => `kubectl exec -it ${ep.pod.name} -- sh`,
  exec: (ep) => `kubectl exec ${ep.pod.name} -- …`,
  web: (ep) => `HTTP 요청 → ${ep.launcher} 가 명령을 실행`,
  dropper: () => "내려받은 파일 실행",
  unknown: (ep) => `${ep.pod.name} 안의 실행`,
};

const ENTRY_NOTE: Record<Episode["entry"], string> = {
  terminal: "컨테이너 밖에서 대화형 셸로 들어왔습니다 (kubectl exec -it 등).",
  exec: "컨테이너 밖에서 명령을 넣었습니다 (kubectl exec 등).",
  web: "웹 서버 프로세스가 셸이나 올라온 파일을 실행했습니다. 웹셸 업로드나 명령 주입 같은 취약점을 탄 경로입니다.",
  dropper: "임시 디렉터리에 내려받은 파일을 실행했습니다.",
  unknown: "어디서 들어왔는지는 기록에서 가르지 못했습니다.",
};

function Output({ l, count }: { l: TheaterLine; count: number }) {
  const pol = policyOf(l);
  const times =
    count > 1 ? (
      <span className="ml-2 rounded bg-white/10 px-1.5 tabular-nums">
        ×{count}
      </span>
    ) : null;
  switch (l.outcome) {
    case "blocked":
      return (
        <div className="th-fade th-flash text-[#ff6b6b]" style={delay(0.6)}>
          Killed
          <span className="ml-3 inline-flex items-center gap-1 rounded bg-[#ff6b6b]/15 px-1.5 font-sans text-xs font-bold">
            ⛔ Tetragon {pol}:{" "}
            {l.target ? l.target.split("/").pop() : l.command} {l.verb} 차단
            (SIGKILL)
          </span>
          {times}
        </div>
      );
    case "denied":
      return (
        <div className="th-fade th-flash text-[#ff6b6b]" style={delay(0.6)}>
          Operation not permitted
          <span className="ml-3 rounded bg-[#ff6b6b]/15 px-1.5 font-sans text-xs font-bold">
            ⛔ Tetragon {pol}: {l.target} {l.verb} 거부
          </span>
          {times}
        </div>
      );
    case "logged":
      return (
        <div className="th-fade text-[#9aa4b2]" style={delay(0.6)}>
          <span className="rounded bg-white/10 px-1.5 font-sans text-xs">
            👁 Tetragon {pol}: {l.target || l.command} {l.verb} — 기록만 하고
            막지 않음
          </span>
          {times}
        </div>
      );
    default:
      return (
        <div className="th-fade text-[#f5b94a]" style={delay(0.6)}>
          <span className="rounded bg-[#f5b94a]/15 px-1.5 font-sans text-xs font-bold">
            ⚠ 실행됨 — 막는 정책이 없었습니다
          </span>
          {times}
        </div>
      );
  }
}

/**
 * 웹으로 들어온 사건: 실제 요청(메서드·경로·상태·출발지)을 파드의 접근 로그에서 읽어 길 위에 보인다.
 * 로그 읽기는 감사 기록에 남으므로 누를 때만 읽고, 지금 있는(격리 중인) 파드만 읽을 수 있다.
 */
function WebPath({
  ep,
  t,
  reduced,
  web,
  held,
  istio,
  onLoad,
}: {
  ep: Episode;
  t: number;
  reduced: boolean;
  web: WebRequest[] | null;
  held: boolean;
  istio: boolean;
  onLoad: (items: WebRequest[]) => void;
}) {
  const reader = useWebRequestReader(ep.pod, held, istio);
  const [state, setState] = useState<"idle" | "reading" | "error">("idle");
  const seen = (web ?? []).filter((r) => r.at <= t);
  const last = seen.at(-1);
  const load = async () => {
    setState("reading");
    try {
      onLoad((await reader.read(ep.from - 10 * 60_000, ep.to)).items);
      setState("idle");
    } catch {
      setState("error");
    }
  };
  return (
    <div
      className="flex flex-col gap-1 rounded-lg border border-line bg-raised px-3 py-2 text-xs"
      aria-label="웹 요청 경로"
    >
      <div className="flex items-center gap-2 font-semibold text-ink-2">
        <span
          className="max-w-48 truncate rounded bg-surface px-2 py-1"
          title={last?.agent || undefined}
        >
          🌐 {last?.client || "외부"}
        </span>
        <span className="relative h-0.5 flex-1 bg-line-strong">
          {reduced || !last ? null : (
            <span className="th-packet absolute -top-1 size-2.5 rounded-full bg-st-error" />
          )}
        </span>
        <span className="rounded border border-st-error bg-surface px-2 py-1 text-st-error">
          Pod · {ep.launcher}
        </span>
        <span className="text-st-error">→ sh</span>
      </div>
      {last ? (
        <p className="truncate font-mono text-ink" title={last.raw}>
          {last.method} {last.path} → {last.status ?? "?"}{" "}
          <span className="font-sans text-ink-3">
            · 요청 {seen.length}건째 · 웹 서버 접근 로그
          </span>
        </p>
      ) : web ? (
        <p className="text-ink-3">
          {web.length > 0
            ? "이 시각까지 온 요청이 아직 없습니다."
            : "접근 로그에서 이 사건 앞뒤의 요청을 찾지 못했습니다."}
        </p>
      ) : reader.usable ? (
        <p className="flex flex-wrap items-center gap-2 text-ink-3">
          <button
            type="button"
            disabled={reader.containers.length === 0 || state === "reading"}
            onClick={() => void load()}
            className="rounded border border-line-strong px-2 py-0.5 font-semibold text-ink hover:bg-surface disabled:opacity-50"
          >
            {state === "reading" ? "읽는 중…" : "실제 요청 불러오기"}
          </button>
          파드 로그의 접근 로그에서 어떤 요청이 셸을 띄웠는지 찾습니다. 로그
          읽기는 감사 기록에 남습니다.
          {state === "error" ? (
            <span className="text-st-error">
              로그를 읽지 못했습니다 (‘로그 보기’ 권한이 필요합니다).
            </span>
          ) : null}
        </p>
      ) : (
        <p className="text-ink-3">
          {held
            ? ""
            : "파드가 지워져 접근 로그를 읽을 수 없습니다. 웹 서버가 셸을 띄운 것까지만 보입니다."}
        </p>
      )}
    </div>
  );
}

type Row =
  | { kind: "cmd"; at: number; line: TheaterLine & { shownCount: number } }
  | { kind: "req"; at: number; req: WebRequest };

function Intrude({
  ep,
  t,
  reduced,
  web,
  held,
  istio,
  onLoad,
}: {
  ep: Episode;
  t: number;
  reduced: boolean;
  web: WebRequest[] | null;
  held: boolean;
  istio: boolean;
  onLoad: (items: WebRequest[]) => void;
}) {
  const lines = linesAt(ep, t);
  // 터미널에는 명령과, 웹 사건이면 그 앞의 요청 줄을 시각 순으로 (사건 1분 전부터)
  const rows: Row[] = [
    ...lines.map((line) => ({ kind: "cmd" as const, at: line.at, line })),
    ...(web ?? [])
      .filter((r) => r.at <= t && r.at >= ep.start - 60_000)
      .map((req) => ({ kind: "req" as const, at: req.at, req })),
  ].sort((a, b) => a.at - b.at);
  const shown = rows.slice(-7);
  const prompt =
    ep.entry === "web"
      ? `${ep.launcher}> `
      : `${ep.user === "root" ? "root" : "app"}@${ep.pod.name.slice(-5)}:/$ `;
  const blocked = lines
    .filter((l) => l.outcome === "blocked" || l.outcome === "denied")
    .reduce((n, l) => n + l.shownCount, 0);
  const ran = lines.filter((l) => l.outcome === "ran").length;
  const logged = lines
    .filter((l) => l.outcome === "logged")
    .reduce((n, l) => n + l.shownCount, 0);
  const lastAlarm = [...lines].reverse().find((l) => l.outcome !== "ran");
  return (
    <div
      className={`grid h-full min-h-0 gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_280px] ${reduced ? "" : "th-zoom"}`}
    >
      <div className="flex min-h-0 flex-col gap-3">
        {ep.entry === "web" ? (
          <WebPath
            ep={ep}
            t={t}
            reduced={reduced}
            web={web}
            held={held}
            istio={istio}
            onLoad={onLoad}
          />
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[#2a3240] bg-[#0b0f14] shadow-xl">
          <div className="flex items-center gap-2 border-b border-[#2a3240] bg-[#141a22] px-3 py-1.5">
            <span className="size-2.5 rounded-full bg-[#ff5f57]" />
            <span className="size-2.5 rounded-full bg-[#febc2e]" />
            <span className="size-2.5 rounded-full bg-[#28c840]" />
            <span className="ml-2 truncate font-mono text-xs text-[#c9d1d9]">
              {ENTRY_TITLE[ep.entry](ep)}
            </span>
            <span className="ml-auto shrink-0 font-mono text-2xs text-[#9aa4b2]">
              {ep.user}
            </span>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-hidden p-3 font-mono text-sm leading-relaxed text-[#c9d1d9]">
            {rows.length > shown.length ? (
              <div className="text-[#6b7685]">
                … 앞의 {rows.length - shown.length}줄
              </div>
            ) : null}
            {shown.map((r) =>
              r.kind === "req" ? (
                <div
                  key={`req-${r.at}-${r.req.path}`}
                  className={`truncate text-[#79c0ff] ${reduced ? "" : "th-fade"}`}
                  title={r.req.raw}
                >
                  ← {r.req.method} {r.req.path} {r.req.status ?? ""}{" "}
                  <span className="text-[#6b7685]">{r.req.client}</span>
                </div>
              ) : (
                <div key={`${r.at}-${r.line.command}`}>
                  <div className="flex min-w-0">
                    <span className="shrink-0 whitespace-pre text-[#7ee787]">
                      {prompt}
                    </span>
                    <span className={`truncate ${reduced ? "" : "th-type"}`}>
                      {r.line.command}
                    </span>
                  </div>
                  <Output l={r.line} count={r.line.shownCount} />
                </div>
              ),
            )}
            <div className="flex">
              <span className="whitespace-pre text-[#7ee787]">{prompt}</span>
              <span
                className={`inline-block h-4 w-2 translate-y-0.5 bg-[#c9d1d9] ${reduced ? "" : "th-caret"}`}
              />
            </div>
          </div>
        </div>
        <p className="text-xs text-ink-3">{ENTRY_NOTE[ep.entry]}</p>
      </div>
      <aside className="flex flex-col gap-3" aria-label="Tetragon 감시">
        <div
          className={`rounded-lg border-2 p-3 ${lastAlarm ? "border-st-error bg-st-error-soft" : "border-line bg-raised"}`}
          key={lastAlarm ? `${lastAlarm.at}` : "idle"}
        >
          <p
            className={`flex items-center gap-2 text-sm font-bold ${lastAlarm ? "text-st-error" : "text-ink-2"}`}
          >
            <span
              className={
                lastAlarm && !reduced ? "th-shield text-xl" : "text-xl"
              }
            >
              🛡
            </span>
            Tetragon (커널)
          </p>
          <p className="mt-1 text-xs text-ink-2">
            {lastAlarm
              ? `${policyOf(lastAlarm) || "정책"} 이 ${lastAlarm.outcome === "logged" ? "기록" : "차단"}`
              : "실행을 지켜보는 중"}
          </p>
        </div>
        <dl className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-md border border-line bg-raised p-2">
            <dt className="text-2xs text-ink-3">차단</dt>
            <dd className="tnum text-lg font-bold text-st-error">{blocked}</dd>
          </div>
          <div className="rounded-md border border-line bg-raised p-2">
            <dt className="text-2xs text-ink-3">못 막음</dt>
            <dd className="tnum text-lg font-bold text-st-degraded">{ran}</dd>
          </div>
          <div className="rounded-md border border-line bg-raised p-2">
            <dt className="text-2xs text-ink-3">기록만</dt>
            <dd className="tnum text-lg font-bold text-ink-2">{logged}</dd>
          </div>
        </dl>
        <div className="rounded-lg border border-dashed border-line-strong p-3 text-xs text-ink-2">
          <p className="font-semibold text-ink">탐지 대기</p>
          <p className="mt-1">
            {ep.firstAlarm !== null && t >= ep.firstAlarm
              ? `첫 경고 뒤 ${formatElapsed(t - ep.firstAlarm)}. Tetragon 기록이 로그로 모여 경보 규칙${ep.alert ? ` ${ep.alert}` : ""} 에 걸리면 자동 대응이 시작됩니다.`
              : "아직 정책에 걸린 실행이 없습니다."}
          </p>
          <p className="tnum mt-2 text-ink-3">
            격리까지 {formatElapsed(Math.max(0, ep.jailAt - t))}
          </p>
        </div>
      </aside>
    </div>
  );
}

// 탐지 흐름의 단계와 그 시각. 시각을 아는 단계(Tetragon 첫 경고, 격리, 새 Pod)는 재연 커서가 그 시각에 닿으면 켜진다.
// 로그 수집·경보 규칙은 따로 시각이 남지 않아 격리 시각에 함께 켜진다 (그 전에 일어난 일이다).
const PIPE = (
  ep: Episode,
): Array<{
  icon: string;
  name: string;
  note: string;
  at: number;
  known: boolean;
}> => [
  {
    icon: "🛡",
    name: "Tetragon (커널)",
    note: "실행·차단 기록",
    at: ep.firstAlarm ?? ep.start,
    known: true,
  },
  {
    icon: "📜",
    name: "로그 수집 (Loki)",
    note: "export-stdout",
    at: ep.jailAt,
    known: false,
  },
  {
    icon: "🚨",
    name: ep.alert ? `경보 ${ep.alert}` : "경보 규칙",
    note: "규칙에 걸림",
    at: ep.jailAt,
    known: false,
  },
  {
    icon: "⚙",
    name:
      ep.jailer && ep.jailer !== "kubescope"
        ? `${ep.jailer} 자동 대응`
        : "자동 대응",
    note: "격리 작업",
    at: ep.jailAt,
    known: true,
  },
  {
    icon: "☸",
    name: "쿠버네티스 API",
    note: "Pod 라벨 패치",
    at: ep.jailAt,
    known: true,
  },
];

/** 격리 라벨과 어노테이션 이름. backend 가 알려 주고(QUARANTINE_LABEL), 모르면 기본값 */
interface JailNames {
  label: string;
  originalLabels: string;
  reason: string;
}
const DEFAULT_JAIL: JailNames = {
  label: "kubescope.io/quarantine",
  originalLabels: "kubescope.io/original-labels",
  reason: "kubescope.io/reason",
};

/**
 * 격리 장면. 따로 도는 영상이 아니라 재연 커서를 따른다: 커서가 각 단계의 시각에 닿으면 켜지고(그때 한 번 반짝),
 * 멈추면 그대로 멈춘다. 오른쪽 단계 기록의 같은 시각 줄과 같은 일이다.
 */
function Respond({
  ep,
  app,
  names,
  reduced,
  t,
  refTime,
}: {
  ep: Episode;
  app: string | null;
  names: JailNames;
  reduced: boolean;
  t: number;
  refTime: number;
}) {
  const on = (at: number) => t >= at;
  const a = reduced ? "" : "th-fade";
  const steps = PIPE(ep);
  const swapped = ep.replacement !== null && on(ep.replacement.at);
  return (
    <div
      className={`flex h-full min-h-0 flex-col gap-3 overflow-auto p-3 ${reduced ? "" : "th-zoom"}`}
    >
      <section aria-label="탐지 흐름">
        <h3 className="text-sm font-bold text-ink">
          ① 탐지{" "}
          <span className="ml-2 text-xs font-normal text-ink-3">
            {ep.firstAlarm !== null
              ? `첫 경고에서 격리까지 ${formatElapsed(ep.jailAt - ep.firstAlarm)}`
              : ""}
          </span>
        </h3>
        <ol className="mt-1.5 flex items-stretch gap-1.5">
          {steps.map((s, i) => (
            <li
              key={s.name}
              className="flex min-w-0 flex-1 items-center gap-1.5"
            >
              <span
                className={`flex min-w-0 flex-1 flex-col rounded-lg border-2 px-2 py-1.5 ${on(s.at) ? `border-st-error bg-st-error-soft ${reduced ? "" : "th-light"}` : "border-line bg-raised opacity-60"}`}
                title={
                  s.known
                    ? undefined
                    : "이 단계는 시각이 따로 남지 않습니다. 격리 전에 일어난 일입니다."
                }
              >
                <span
                  className="truncate text-xs font-bold text-ink"
                  title={s.name}
                >
                  {s.icon} {s.name}
                </span>
                <span className="truncate text-2xs text-ink-2">
                  {s.note}
                  {s.known ? (
                    <span className="tnum ml-1 text-ink-3">
                      {formatClock(s.at, refTime)}
                    </span>
                  ) : null}
                </span>
              </span>
              {i < steps.length - 1 ? (
                <span className="shrink-0 font-bold text-st-error">→</span>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
      <div className="grid gap-3 lg:grid-cols-2">
        <section aria-label="라벨 패치" className={a}>
          <h3 className="text-sm font-bold text-ink">
            ② 격리 라벨 (PATCH {ep.pod.name})
          </h3>
          <pre className="mt-1.5 overflow-x-auto rounded-lg border border-[#2a3240] bg-[#0b0f14] px-3 py-2 font-mono text-xs leading-relaxed text-[#c9d1d9]">
            <div>metadata:</div>
            <div>{"  "}labels:</div>
            <div
              className={`text-[#ff7b72] ${reduced ? "line-through" : "th-strike"}`}
            >
              {"-   "}
              {app ? `app: ${app}` : "(원래 라벨들)"}
            </div>
            <div className={`text-[#7ee787] ${a}`}>
              {"+   "}
              {names.label}: "true"
            </div>
            <div>{"  "}annotations:</div>
            <div className={`text-[#7ee787] ${a}`}>
              {"+   "}
              {names.originalLabels}: …
            </div>
            <div className={`text-[#7ee787] ${a}`}>
              {"+   "}
              {names.reason}: {ep.alert ?? "…"}
            </div>
          </pre>
          <p className="mt-1 text-xs text-ink-3">
            원래 라벨을 떼어 ReplicaSet·Service 가 이 파드를 놓습니다. 라벨 값은
            증거 보존용 주석에 남습니다.
          </p>
        </section>
        <section aria-label="통신 차단" className={a}>
          <h3 className="text-sm font-bold text-ink">③ 통신 차단과 교체</h3>
          <div className="mt-1.5 flex flex-col gap-2.5 rounded-lg border border-line bg-raised p-3 text-sm">
            {[
              ["Service", "트래픽"],
              ["외부·다른 노드", "들어오는 통신"],
            ].map(([who, what]) => (
              <div key={who} className="flex items-center gap-2">
                <span className="w-28 shrink-0 rounded border border-line bg-surface px-2 py-1 text-center text-xs font-semibold">
                  {who}
                </span>
                <span className="relative h-0.5 flex-1 bg-st-healthy">
                  <span
                    className={`absolute inset-0 bg-st-error ${reduced ? "" : "th-cut"}`}
                  />
                  <span
                    className={`absolute -top-3 left-1/2 -translate-x-1/2 text-lg font-black text-st-error ${a}`}
                  >
                    ✕
                  </span>
                </span>
                <span className="inline-flex w-40 shrink-0 items-center justify-center gap-1 truncate rounded border border-st-error/40 bg-st-error-soft px-2 py-1 text-xs font-bold text-st-error">
                  <ShieldIcon width={12} height={12} aria-hidden />
                  {ep.pod.name.slice(-5)}
                </span>
                <span className="sr-only">{`${who} 의 ${what} 끊김`}</span>
              </div>
            ))}
            <p className="text-xs text-ink-2">
              격리 라벨을 고르는 네트워크 정책이 통신을 막습니다. 파드는 지우지
              않고 증거로 남깁니다.
            </p>
            {ep.replacement ? (
              swapped ? (
                <div
                  className={`flex items-center gap-2 rounded-md border-2 border-st-healthy bg-st-healthy-soft px-2 py-1.5 text-xs font-bold text-st-healthy ${a}`}
                >
                  ✚ 새 Pod {ep.replacement.name} 가 대신 섰습니다{" "}
                  <span className="tnum font-normal">
                    {formatClock(ep.replacement.at, refTime)}
                  </span>
                </div>
              ) : (
                <div className="rounded-md border border-dashed border-line-strong px-2 py-1.5 text-xs text-ink-3">
                  새 Pod 기다리는 중 · {formatClock(ep.replacement.at, refTime)}{" "}
                  에 섭니다
                </div>
              )
            ) : null}
          </div>
        </section>
      </div>
    </div>
  );
}

/** 관계 재연 위에 겹친다. 보안 사건 구간이 아니면 아무것도 그리지 않는다. */
export function SecurityTheater() {
  const { story, cursor, refTime, reduced, seek, playing } = useView();
  const eps = useMemo(() => securityEpisodes(story), [story]);
  const now = episodeAt(eps, cursor);
  const [hidden, setHidden] = useState<string | null>(null);
  // 불러온 웹 요청은 파드마다 둔다 (대응 장면으로 넘어갔다 돌아와도 다시 읽지 않는다)
  const [web, setWeb] = useState<Record<string, WebRequest[]>>({});
  const integ = useQuery(integrationsQuery());
  const istio =
    integ.data?.items.some((i) => i.id === "istio" && i.state === "on") ??
    false;
  const ns = now?.ep.pod.namespace ?? null;
  const q = useQuery({ ...quarantineQuery(ns, null), enabled: ns !== null });
  if (!now) return null;
  const { ep, phase } = now;
  const mine = q.data?.items.find((x) => x.pod.uid === ep.pod.uid);
  const app = mine?.app || null;
  const held = mine?.state === "held";
  const names: JailNames = {
    label: q.data?.label ?? DEFAULT_JAIL.label,
    originalLabels:
      q.data?.annotations?.originalLabels ?? DEFAULT_JAIL.originalLabels,
    reason: q.data?.annotations?.reason ?? DEFAULT_JAIL.reason,
  };
  if (hidden === ep.pod.uid) {
    return (
      <button
        type="button"
        onClick={() => setHidden(null)}
        className="absolute top-3 right-14 z-20 rounded-full border border-st-error bg-surface px-3 py-1 text-xs font-bold text-st-error shadow hover:bg-st-error-soft"
      >
        <ShieldIcon width={12} height={12} aria-hidden className="mr-1 inline" />
        보안 장면 보기
      </button>
    );
  }
  return (
    <section
      aria-label="보안 장면"
      className={`absolute inset-0 z-20 flex min-h-0 flex-col bg-surface/95 backdrop-blur-sm ${playing ? "" : "th-paused"}`}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2">
        <span className="inline-flex items-center gap-1 rounded bg-st-error-soft px-1.5 text-xs font-bold text-st-error">
          <ShieldIcon width={12} height={12} aria-hidden />
          보안 장면
        </span>
        <span className="text-sm font-bold text-ink">
          {phase === "intrude"
            ? `${ep.pod.name} 안에서 일어난 일`
            : `탐지와 격리 — ${ep.pod.name}`}
        </span>
        <span className="tnum text-xs text-ink-3">
          {formatClock(cursor, refTime)}
        </span>
        <span className="ml-auto flex gap-2">
          {phase === "intrude" ? (
            <button
              type="button"
              onClick={() => seek(ep.jailAt)}
              className="rounded-md border border-line px-2 py-1 text-xs font-semibold text-ink-2 hover:bg-raised"
            >
              격리 순간으로
            </button>
          ) : (
            <button
              type="button"
              onClick={() => seek(ep.start)}
              className="rounded-md border border-line px-2 py-1 text-xs font-semibold text-ink-2 hover:bg-raised"
            >
              침입부터
            </button>
          )}
          <button
            type="button"
            onClick={() => setHidden(ep.pod.uid)}
            className="rounded-md border border-line px-2 py-1 text-xs font-semibold text-ink-2 hover:bg-raised"
          >
            그래프로 보기
          </button>
        </span>
      </header>
      <div className="min-h-0 flex-1" key={`${ep.pod.uid}-${phase}`}>
        {phase === "intrude" ? (
          <Intrude
            ep={ep}
            t={cursor}
            reduced={reduced}
            web={web[ep.pod.uid] ?? null}
            held={held}
            istio={istio}
            onLoad={(items) => setWeb((w) => ({ ...w, [ep.pod.uid]: items }))}
          />
        ) : (
          <Respond
            ep={ep}
            app={app}
            names={names}
            reduced={reduced}
            t={cursor}
            refTime={refTime}
          />
        )}
      </div>
    </section>
  );
}
