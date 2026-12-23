import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { integrationsQuery } from "../../api/queries";
import type { WebRequest } from "../../lib/accessLog";
import { useWebRequestReader, type WebFound } from "./webRequestReader";
import type { FlowList, Quarantine } from "../../api/types";
import { ErrorState, SkeletonRows } from "../../components/States";
import { namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { formatClock, formatFull, parseTime, toIso } from "../../lib/time";
import { after, buildTimeline, facts, flowEntries, isWorld, offset, type Entry, type Fact, type Phase, type Tone } from "./quarantineTimeline";

const DOT: Record<Tone, string> = {
  attempt: "bg-st-degraded",
  blocked: "bg-st-error",
  alert: "bg-st-degraded",
  jail: "bg-st-error ring-4 ring-st-error-soft",
  pod: "bg-ink-3",
  bot: "bg-accent",
  done: "bg-st-healthy",
};

const PHASE: Record<Exclude<Phase, "before">, string> = {
  attack: "공격 · 실행과 차단",
  response: "대응 · 알림, 격리, 조사",
  end: "마무리",
};

const FACT_TONE: Record<NonNullable<Fact["tone"]>, string> = {
  bad: "text-st-error",
  warn: "text-st-degraded",
  ok: "text-st-healthy",
};

const SECURITY_NOTE: Record<string, string> = {
  not_configured: "KubeScope 터미널에서 친 명령만 보입니다. 터미널 밖(웹셸, 명령 주입, kubectl exec)의 실행은 Tetragon·Falco 연동을 켜면 보이고, 누가 kubectl exec 로 들어왔는지는 쿠버네티스 감사 로그 연동으로 보입니다 (integrations.tetragon, falco, audit).",
  forbidden: "실행한 명령은 로그와 같이 다룹니다. 이 파드의 ‘로그 보기’ 권한이 있어야 보입니다.",
  unavailable: "Loki 에서 Tetragon 이벤트를 읽지 못했습니다. 잠시 후 다시 열어 보세요.",
};

/**
 * 격리 하나의 경과. 왼쪽은 한눈에 보기(들어온 길, 막은 것, 안 막힌 명령, 대응 시간, 결과),
 * 오른쪽은 공격·대응·마무리 단계로 나눈 시각 순 기록. about 은 카드의 근거·원래 앱·지금.
 */
export function QuarantineStoryPanel({ q, about }: { q: Quarantine; about: ReactNode }) {
  const [web, setWeb] = useState<WebFound | null>(null);
  const story = useQuery({ queryKey: ["security", "quarantine", "story", q.pod.uid], queryFn: ({ signal }) => api.quarantineStory(q.pod.uid, signal), retry: false });
  const at = parseTime(q.quarantinedAt) ?? parseTime(q.stateAt) ?? 0;
  const end = Math.max(parseTime(q.stateAt) ?? at, at) + 30 * 60_000;
  const range = { from: toIso(at - 2 * 3_600_000), to: toIso(Math.min(end, at + 7 * 24 * 3_600_000)) };
  const messages = useQuery({
    queryKey: ["channels", "about", q.pod.namespace, q.pod.name, range.from],
    queryFn: ({ signal }) => api.podMessages({ namespace: q.pod.namespace, pod: q.pod.name, ...range }, signal),
    retry: false,
  });
  const integ = useQuery(integrationsQuery());
  const hubbleOn = integ.data?.items.some((i) => i.id === "hubble" && i.state === "on") ?? false;
  const istioOn = integ.data?.items.some((i) => i.id === "istio" && i.state === "on") ?? false;
  const flowRange = { from: toIso(at - 30 * 60_000), to: toIso(Math.min(at + 30 * 60_000, Date.now())) };
  const flows = useQuery({
    queryKey: ["network", "flows", q.pod.namespace, q.pod.name, flowRange.from],
    queryFn: ({ signal }) => api.networkFlows({ namespace: q.pod.namespace, pod: q.pod.name, ...flowRange }, signal),
    enabled: hubbleOn,
    retry: false,
  });
  const aside = (children: ReactNode) => (
    <div className="grid gap-5 border-t border-line p-4 lg:grid-cols-[minmax(260px,360px)_minmax(0,1fr)] lg:gap-8">
      <aside className="flex min-w-0 flex-col gap-4">{about}{children}</aside>
      {story.isPending ? <SkeletonRows rows={5} height={40} /> : story.data ? null : <ErrorState error={story.error} onRetry={() => void story.refetch()} />}
    </div>
  );
  if (!story.data) return aside(null);
  const msgs = messages.data?.items ?? [];
  const entries = [...buildTimeline(story.data, msgs), ...(web ? webEntries(web.items) : []), ...(flows.data?.state === "ok" ? flowEntries(flows.data.items, at) : [])].sort((a, b) => a.at - b.at);
  const sec = story.data.security;
  const start = entries.find((e) => e.phase === "attack")?.at ?? at;
  const born = entries.find((e) => e.phase === "before");
  return (
    <div className="grid gap-5 border-t border-line p-4 lg:grid-cols-[minmax(260px,360px)_minmax(0,1fr)] lg:gap-8">
      <aside className="flex min-w-0 flex-col gap-4">
        {about}
        <section aria-label="한눈에 보기" className="rounded-lg bg-raised p-3">
          <h3 className="mb-2 text-xs font-bold text-ink-3">한눈에 보기</h3>
          <dl className="flex flex-col gap-2.5 text-sm">
            {facts(story.data, msgs, after).map((f) => (
              <div key={f.label}>
                <dt className="text-xs text-ink-3">{f.label}</dt>
                <dd className={`font-semibold ${f.tone ? FACT_TONE[f.tone] : "text-ink"}`}>{f.value}</dd>
                {f.code?.map((c) => (
                  <dd key={c} className="mt-1 w-fit max-w-full rounded bg-sunken px-2 py-0.5 font-mono text-xs break-all text-ink">
                    {c}
                  </dd>
                ))}
              </div>
            ))}
          </dl>
        </section>
        <NextSteps q={q} thread={msgs.find((m) => m.channel)} />
        {sec.state !== "ok" ? <p className="rounded-md bg-raised px-3 py-2 text-xs text-ink-2">{SECURITY_NOTE[sec.state]}</p> : null}
        {sec.truncated ? <p className="text-xs text-st-degraded">이벤트가 많아 앞부분만 읽었습니다.</p> : null}
        {messages.isError ? <p className="text-xs text-ink-3">알림·챗봇 글을 불러오지 못했습니다 (채널 권한이 없을 수 있습니다).</p> : null}
        {hubbleOn ? <FlowNote flows={flows.data} pending={flows.isPending} failed={flows.isError} /> : null}
        <WebRequests q={q} from={start - 10 * 60_000} to={at + 60_000} found={web} onFound={setWeb} istio={istioOn} />
      </aside>
      <section aria-label="사건 경과" className="flex min-w-0 flex-col gap-5">
        {born ? (
          <p className="text-xs text-ink-3">
            {`파드 생성 ${formatFull(born.at)} · 격리 ${after(at - born.at).replace(" 뒤", "")} 전`}
          </p>
        ) : null}
        {(["attack", "response", "end"] as const).map((p) => {
          const list = entries.filter((e) => e.phase === p);
          if (list.length === 0) return null;
          return (
            <div key={p}>
              <h3 className="mb-2 text-xs font-bold text-ink-3">{PHASE[p]}</h3>
              <ol className="flex flex-col">
                {list.map((e, i) => (
                  <Step key={e.key} e={e} start={start} ref0={at} last={i === list.length - 1} />
                ))}
              </ol>
            </div>
          );
        })}
      </section>
    </div>
  );
}

function Step({ e, start, ref0, last }: { e: Entry; start: number; ref0: number; last: boolean }) {
  const [url] = useUrlState();
  const clock = (ms: number) => formatClock(ms, ref0);
  return (
    <li className="grid grid-cols-[76px_20px_minmax(0,1fr)] gap-x-2">
      <span className="pt-px text-right text-xs leading-5 text-ink-2" title={formatFull(e.at)}>
        <span className="tnum block">{clock(e.at)}</span>
        {e.at > start ? <span className="tnum block text-ink-3">{offset(e.at - start)}</span> : null}
      </span>
      <span className="relative flex justify-center" aria-hidden>
        {last ? null : <span className="absolute top-4 bottom-0 w-px bg-line-strong" />}
        <span className={`relative mt-1.5 h-2.5 w-2.5 rounded-full ${DOT[e.tone]}`} />
      </span>
      <div className={`min-w-0 ${last ? "" : "pb-4"}`}>
        <p className="text-sm leading-5 font-semibold text-ink">
          {e.title}
          {e.until ? <span className="tnum ml-2 text-xs font-normal text-ink-3">{`~ ${clock(e.until)}`}</span> : null}
        </p>
        {e.code ? <code className="mt-1 block w-fit max-w-full rounded bg-sunken px-2 py-1 font-mono text-xs break-all whitespace-pre-wrap text-ink">{e.code}</code> : null}
        {e.meta ? <p className="mt-1 text-xs text-ink-3">{e.meta}</p> : null}
        {e.body ? <Body text={e.body} /> : null}
        {e.link || e.ref ? (
          <p className="mt-1 flex gap-3 text-xs font-semibold">
            {e.link ? (
              <Link to={e.link.to} className="text-accent hover:underline">
                {e.link.label}
              </Link>
            ) : null}
            {e.ref ? (
              <Link to={{ pathname: "/explore", search: carrySearch(url, { namespace: namespaceParam(e.ref.namespace), uid: e.ref.uid }) }} className="text-accent hover:underline">
                새 파드 보기
              </Link>
            ) : null}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** 긴 본문은 두 줄만 보이고 펼친다. */
function Body({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.split("\n").length > 2 || text.length > 160;
  return (
    <div className="mt-1 max-w-[760px]">
      <p className={`text-xs leading-5 whitespace-pre-wrap break-words text-ink-2 ${long && !open ? "line-clamp-2" : ""}`}>{text}</p>
      {long ? (
        <button type="button" onClick={() => setOpen(!open)} className="text-xs font-semibold text-ink-3 hover:text-ink hover:underline">
          {open ? "접기" : "더 보기"}
        </button>
      ) : null}
    </div>
  );
}


/** 같은 요청(방법·경로·상태)이 잇달아 오면 한 줄로. */
function webEntries(items: readonly WebRequest[]): Entry[] {
  const out: Entry[] = [];
  for (const r of items) {
    const title = `웹 요청 ${r.method} → ${r.status ?? "?"}`;
    const last = out.at(-1);
    if (last && last.title === title && last.code === r.path) {
      last.until = r.at;
      continue;
    }
    const meta = [r.client ? `출발 ${r.client}` : "", r.agent ? `User-Agent ${r.agent}` : "", "웹 서버 접근 로그"].filter(Boolean).join(" · ");
    out.push({ key: `web-${r.at}-${out.length}`, at: r.at, tone: r.status !== null && r.status >= 400 ? "blocked" : "attempt", phase: "attack", title, code: r.path, meta });
  }
  return out;
}

/**
 * 웹 요청 찾기: 격리된 파드의 로그(쿠버네티스 API, 내 권한)를 읽어 웹 서버 접근 로그 줄을 경과에 넣는다.
 * 네트워크 플러그인 없이 된다. 로그 읽기는 감사 기록에 남으므로 누를 때만 읽는다.
 */
function WebRequests({ q, from, to, found, onFound, istio }: { q: Quarantine; from: number; to: number; found: WebFound | null; onFound: (f: WebFound) => void; istio: boolean }) {
  const reader = useWebRequestReader(q.pod, q.state === "held", istio);
  const [state, setState] = useState<"idle" | "reading" | "error">("idle");
  if (!reader.usable) return null;
  const { containers } = reader;
  const read = async () => {
    setState("reading");
    try {
      onFound(await reader.read(from, to));
      setState("idle");
    } catch {
      setState("error");
    }
  };
  return (
    <section aria-label="웹 요청" className="rounded-lg border border-line p-3 text-sm">
      <h3 className="mb-1 text-xs font-bold text-ink-3">웹 요청</h3>
      {found ? (
        <p className="text-ink-2">
          {found.items.length > 0
            ? `${found.container} 컨테이너의 접근 로그에서 공격 시각 앞뒤 요청 ${found.items.length}건을 경과에 넣었습니다.`
            : "공격 시각 앞뒤의 접근 로그 줄을 찾지 못했습니다 (웹 서버가 접근 로그를 표준 출력에 남기지 않거나 모르는 모양일 수 있습니다)."}
          {found.truncated ? " 로그가 많아 최근 2000줄만 읽었습니다." : ""}
        </p>
      ) : (
        <>
          <p className="mb-2 text-xs text-ink-3">
            {`파드 로그에서 웹 서버 접근 로그(nginx·apache·uvicorn·Caddy JSON 등${istio ? ", Istio 사이드카" : ""})를 찾아 어떤 요청 뒤에 실행이 일어났는지 경과에 넣습니다. 로그 읽기는 감사 기록에 남습니다.`}
          </p>
          <button
            type="button"
            disabled={containers.length === 0 || state === "reading"}
            onClick={() => void read()}
            className="h-8 rounded-md border border-line-strong px-3 text-sm font-semibold text-ink hover:bg-raised disabled:opacity-50"
          >
            {state === "reading" ? "읽는 중…" : "파드 로그에서 웹 요청 찾기"}
          </button>
          {state === "error" ? <p className="mt-1 text-xs text-st-error">로그를 읽지 못했습니다 (‘로그 보기’ 권한이 필요합니다).</p> : null}
        </>
      )}
    </section>
  );
}


/** Hubble 연동이 켜졌을 때 흐름을 읽은 결과 한 줄. */
function FlowNote({ flows, pending, failed }: { flows: FlowList | undefined; pending: boolean; failed: boolean }) {
  let text: string;
  if (pending) text = "Hubble 에서 네트워크 흐름을 읽는 중…";
  else if (failed || !flows || flows.state === "unavailable") text = "Hubble Relay 에서 흐름을 읽지 못했습니다.";
  else if (flows.state === "forbidden") text = "네트워크 흐름은 이 파드의 ‘로그 보기’ 권한이 있어야 보입니다.";
  else if (flows.state === "not_configured") text = "이 클러스터의 흐름은 읽지 않습니다. Cilium Hubble 을 쓰면 연동(integrations.hubble)을 켜서 파드가 주고받은 연결을 볼 수 있습니다.";
  else {
    const dropped = flows.items.filter((f) => f.verdict === "dropped").reduce((n, f) => n + f.count, 0);
    const world = flows.items.filter((f) => f.direction === "out" && isWorld(f.peer)).length;
    const where = flows.source === "export" ? "흐름 내보내기(Loki)" : "Relay";
    text =
      flows.items.length === 0 && flows.source === "export"
        ? "흐름 내보내기(Loki)에 이 무렵의 흐름이 없습니다. 내보내기를 켜기 전의 사건이거나, 내보내기 거르개(정책 판정·막힘·L7)에 걸리지 않은 것입니다."
        : flows.items.length === 0 && flows.source === "relay"
        ? "Hubble Relay 에 이 무렵의 흐름이 없습니다. Relay 는 노드마다 최근 흐름만 메모리에 둡니다. 지난 사건은 흐름 내보내기를 Loki 로 모으고 integrations.hubble.lokiSelector 를 주면 보입니다."
        : `Hubble ${where}: 격리 앞뒤 30분 흐름 ${flows.items.length}묶음${dropped ? `, 막힌 연결 ${dropped}번` : ""}${world ? `, 바깥 상대 ${world}곳` : ""}. 막힌 연결·바깥 연결·HTTP·DNS 를 경과에 넣었습니다.${flows.truncated ? " 흐름이 많아 앞부분만 읽었습니다." : ""}`;
  }
  return <p className="rounded-md bg-raised px-3 py-2 text-xs text-ink-2">{text}</p>;
}

/** 사람이 할 일과 같은 사건의 다른 기록: 격리는 끝이 아니라 조사의 시작이다. */
function NextSteps({ q, thread }: { q: Quarantine; thread: { id: number; channel: string; channelName: string } | undefined }) {
  const ns = q.pod.namespace;
  return (
    <section aria-label="다음 할 일" className="flex flex-col gap-2 text-sm">
      <h3 className="text-xs font-bold text-ink-3">다음 할 일</h3>
      <ul className="flex flex-col gap-1.5 text-ink">
        <li>
          {"이 파드가 읽을 수 있던 Secret 바꾸기 · "}
          <Link to={`/resources/config?kind=Secret&namespace=${encodeURIComponent(ns)}`} className="font-semibold text-accent hover:underline">
            {`${ns} 의 Secret`}
          </Link>
        </li>
        <li>
          {"같은 이미지를 쓰는 다른 워크로드 확인 · "}
          <Link to={`/inspect/${encodeURIComponent(q.pod.uid)}`} className="font-semibold text-accent hover:underline">
            이미지 보기
          </Link>
        </li>
        <li className="text-ink-2">조사가 끝나면 챗봇 카드의 ‘격리 파드 삭제’ 로 지웁니다.</li>
      </ul>
      <h3 className="mt-1 text-xs font-bold text-ink-3">같은 사건</h3>
      <p className="flex flex-wrap gap-x-4 gap-y-1">
        {thread ? (
          <Link to={`/channels/${encodeURIComponent(thread.channel)}?message=${thread.id}`} className="font-semibold text-accent hover:underline">
            {`채널 글 (${thread.channelName || thread.channel})`}
          </Link>
        ) : null}
        <Link to={`/audit?kind=terminal&q=${encodeURIComponent(q.pod.name)}`} className="font-semibold text-accent hover:underline">
          터미널 감사 기록
        </Link>
      </p>
    </section>
  );
}
