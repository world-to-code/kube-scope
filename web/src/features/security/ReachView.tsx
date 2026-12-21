import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { reachCheckQuery, reachQuery, type ReachRequest } from "../../api/queries";
import type { ReachCheck, ReachVerdict, ReachWorkload } from "../../api/types";
import { ChevronLeftIcon, SearchIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { errorMessage } from "../../lib/errors";
import { carrySearch, useUrlState } from "../../lib/params";
import { STEP_LABEL, stepText, STROKE, VERDICT_LABEL, VERDICT_SENTENCE } from "../../lib/reach";
import { ReachGraph } from "./ReachGraph";

const FIELD = "h-9 rounded-md border border-line-strong bg-surface px-2.5 text-sm text-ink hover:border-ink-3";
const SOFT: Record<ReachVerdict, string> = {
  allow: "border-st-healthy bg-st-healthy-soft text-st-healthy",
  limited: "border-st-degraded bg-st-degraded-soft text-st-degraded",
  mixed: "border-st-degraded bg-st-degraded-soft text-st-degraded",
  deny: "border-st-error bg-st-error-soft text-st-error",
  unknown: "border-line-strong bg-raised text-ink-2",
};
const label = (w: ReachWorkload) => `${w.target.namespace}/${w.target.name}`;

function Endpoint({ caption, name, note }: { caption: string; name: ReactNode; note?: string }) {
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-lg border border-line-strong bg-surface px-3 py-2">
      <span className="text-xs text-ink-3">{caption}</span>
      <span className="truncate text-sm font-bold text-ink">{name}</span>
      {note ? <span className="truncate text-xs text-ink-3">{note}</span> : null}
    </div>
  );
}

/** 요청이 지나는 길: 보내는 곳 → 관문들 → 받는 곳. 막힌 관문에서 선이 끊긴다. */
function Path({ result }: { result: ReachCheck }) {
  const [url] = useUrlState();
  const stop = result.steps.findIndex((s) => s.verdict === "deny");
  const port = result.port > 0 ? `${result.port}/${result.protocol}` : "포트 지정 안 함";
  return (
    <ol className="flex flex-col items-stretch gap-y-2 sm:flex-row sm:flex-wrap sm:gap-y-3" aria-label="요청이 지나는 길">
      <li className="flex flex-1 sm:min-w-[150px]">
        <Endpoint caption="보내는 곳" name={result.from.name} note={result.from.namespace} />
      </li>
      {result.steps.map((s, i) => {
        const past = stop >= 0 && i > stop;
        return (
          <li key={s.kind} className={`flex flex-1 items-center sm:min-w-[170px] ${past ? "opacity-45" : ""}`}>
            <span aria-hidden="true" className={`hidden h-0 w-5 shrink-0 border-t-2 sm:block ${past ? "border-dashed border-line-strong" : "border-ink-3"}`} />
            <div className={`flex h-full min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-lg border px-3 py-2 ${SOFT[s.verdict]}`}>
              <span className="text-xs font-semibold text-ink-2">{STEP_LABEL[s.kind]}</span>
              <span className="text-sm font-bold">{s.kind === "service" && s.verdict === "allow" && result.targetPort ? `파드의 ${result.targetPort.split("/")[0]} 포트로` : stepText(s)}</span>
              {s.policies.length > 0 ? (
                <span className="text-xs break-words text-ink-2">
                  {s.policies.map((p, j) => (
                    <span key={p.uid}>
                      {j > 0 ? ", " : ""}
                      <Link to={{ pathname: "/security", search: `?${new URLSearchParams([...new URLSearchParams(carrySearch(url, { namespace: null })), ["view", "policies"], ["policy", p.uid]]).toString()}` }} className="underline underline-offset-2 hover:text-accent">
                        {p.name}
                      </Link>
                    </span>
                  ))}
                </span>
              ) : null}
              {s.l7.length > 0 && s.kind !== "dns" ? <span className="text-xs text-ink-2">{s.l7.join(", ")} 규칙으로 더 제한</span> : null}
            </div>
          </li>
        );
      })}
      <li className="flex flex-1 items-center sm:min-w-[170px]">
        <span aria-hidden="true" className={`hidden h-0 w-5 shrink-0 border-t-2 sm:block ${stop >= 0 ? "border-dashed border-line-strong" : "border-ink-3"}`} />
        <Endpoint caption="받는 곳" name={result.to.target?.name ?? result.to.host} note={[result.to.target?.namespace ?? "클러스터 밖", port].join(" · ")} />
      </li>
    </ol>
  );
}

function Checker({ workloads, request, onCheck }: { workloads: readonly ReachWorkload[]; request: ReachRequest; onCheck: (r: ReachRequest) => void }) {
  const [url] = useUrlState();
  const nameOf = (value: string) => {
    const w = workloads.find((x) => x.target.uid === value);
    return w ? label(w) : value;
  };
  const [from, setFrom] = useState(nameOf(request.from));
  const [to, setTo] = useState(nameOf(request.to));
  const [port, setPort] = useState(request.port);
  const [protocol, setProtocol] = useState(request.protocol);
  const [error, setError] = useState("");
  const query = useQuery(reachCheckQuery(request, url.at));
  const uidOf = (text: string) => workloads.find((w) => label(w) === text.trim())?.target.uid;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const source = uidOf(from) ?? (workloads.some((w) => w.target.uid === from) ? from : undefined);
    if (!source) return setError("보내는 곳은 목록에 있는 워크로드여야 합니다.");
    // 주소창에서 복사한 URL 을 넣어도 되게 한다.
    const url = /^(https?):\/\/([^/:?#]+)(?::(\d+))?/.exec(to.trim());
    const host = url?.[2] ?? to.trim();
    if (!host) return setError("받는 곳을 적어 주세요.");
    const nextPort = url ? (url[3] ?? (port || (url[1] === "https" ? "443" : "80"))) : port;
    setError("");
    setPort(nextPort);
    setTo(host);
    onCheck({ from: source, to: uidOf(host) ?? host, port: nextPort, protocol });
  };
  const result = query.data;
  return (
    <section aria-label="요청 확인" className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-[180px] flex-1 flex-col gap-1 text-xs font-semibold text-ink-2">
          보내는 곳
          <input list="reach-workloads" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="네임스페이스/워크로드" className={FIELD} />
        </label>
        <label className="flex min-w-[220px] flex-[1.4] flex-col gap-1 text-xs font-semibold text-ink-2">
          받는 곳
          <input list="reach-workloads" value={to} onChange={(e) => setTo(e.target.value)} placeholder="워크로드, Service, 도메인, IP" className={FIELD} />
        </label>
        <label className="flex w-24 flex-col gap-1 text-xs font-semibold text-ink-2">
          포트
          <input inputMode="numeric" pattern="[0-9]{1,5}" value={port} onChange={(e) => setPort(e.target.value.trim())} placeholder="443" className={FIELD} />
        </label>
        <label className="flex w-24 flex-col gap-1 text-xs font-semibold text-ink-2">
          프로토콜
          <select value={protocol} onChange={(e) => setProtocol(e.target.value)} className={FIELD}>
            <option>TCP</option>
            <option>UDP</option>
          </select>
        </label>
        <button type="submit" className="h-9 rounded-md bg-ink px-4 text-sm font-bold text-surface hover:opacity-90">
          확인
        </button>
        <datalist id="reach-workloads">
          {workloads.map((w) => (
            <option key={w.target.uid} value={label(w)} />
          ))}
        </datalist>
      </form>
      {error ? (
        <p role="alert" className="text-sm font-semibold text-st-error">
          {error}
        </p>
      ) : null}
      {request.to && query.isError ? (
        <p role="alert" className="text-sm font-semibold text-st-error">
          {errorMessage(query.error)}
        </p>
      ) : null}
      {request.to && result ? (
        <div className="flex flex-col gap-3" aria-live="polite">
          <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className={`text-lg font-bold ${STROKE[result.verdict]}`}>{VERDICT_SENTENCE[result.verdict]}</span>
            <span className="text-xs text-ink-3">네트워크 정책으로 계산한 값입니다. 요청을 실제로 보내지 않습니다.</span>
          </p>
          <Path result={result} />
        </div>
      ) : null}
    </section>
  );
}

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

/** 워크로드 사이, 그리고 바깥 주소로 요청을 보낼 수 있는지 정책으로 계산해 보여 준다. */
export function ReachView() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const [q, setQ] = useState("");
  const uid = sp.get("w") ?? "";
  const opened = uid !== "" || sp.has("to"); // 좁은 화면에서 목록 대신 상세를 보인다
  const blocked = sp.get("blocked") !== "0";
  const query = useQuery(reachQuery(url.namespace, uid, url.at));
  // 보내는 곳은 다른 네임스페이스일 수도 있으므로 전체 목록에서 고른다.
  const everywhere = useQuery(reachQuery(null, "", url.at));
  const data = query.data;
  const first = data?.workloads.find((w) => w.ingress === "covered" || w.egress === "covered") ?? data?.workloads[0];
  const fallback = useQuery({ ...reachQuery(url.namespace, first?.target.uid ?? "", url.at), enabled: uid === "" && first !== undefined });
  const shownMap = uid === "" ? fallback.data : data;
  const subject = shownMap?.subject ?? null;
  const set = (patch: Record<string, string | null>) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      return next;
    });
  const request: ReachRequest = { from: sp.get("from") ?? subject?.target.uid ?? "", to: sp.get("to") ?? "", port: sp.get("port") ?? "", protocol: sp.get("proto") ?? "TCP" };
  const groups = useMemo(() => {
    const out = new Map<string, ReachWorkload[]>();
    const needle = q.trim().toLowerCase();
    for (const w of data?.workloads ?? []) if (label(w).toLowerCase().includes(needle)) out.set(w.target.namespace, [...(out.get(w.target.namespace) ?? []), w]);
    return [...out.entries()];
  }, [data, q]);

  if (query.isPending) return <SkeletonRows rows={8} height={48} />;
  if (!data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (data.workloads.length === 0) return <EmptyState title="실행 중인 Pod 가 없습니다" />;
  return (
    <div className="flex h-full min-h-0">
      <aside className={`min-h-0 w-full flex-col border-line md:flex md:w-[280px] md:shrink-0 md:border-r ${opened ? "hidden" : "flex"}`}>
        <div className="shrink-0 border-b border-line px-4 py-3">
          <div className="relative">
            <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="워크로드 찾기" placeholder="워크로드 찾기" className={`${FIELD} w-full pl-8`} />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-6">
          {groups.length === 0 ? <EmptyState title="맞는 워크로드가 없습니다" /> : null}
          {groups.map(([ns, list]) => (
            <section key={ns} aria-label={ns}>
              <h3 className="sticky top-0 z-10 border-b border-line bg-raised px-4 py-1.5 text-xs font-bold text-ink-2">{ns}</h3>
              <ul>
                {list.map((w) => (
                  <WorkloadRow key={w.target.uid} workload={w} selected={w.target.uid === subject?.target.uid} onPick={() => set({ w: w.target.uid, from: null, to: null, port: null, proto: null })} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      </aside>
      <div className={`min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto bg-bg p-5 md:flex ${opened ? "flex" : "hidden"}`}>
        <button type="button" onClick={() => set({ w: null, from: null, to: null })} className="inline-flex items-center gap-1 self-start text-sm font-bold text-accent md:hidden">
          <ChevronLeftIcon width={14} height={14} />
          워크로드
        </button>
        {!data.collected ? <p className="text-sm font-semibold text-st-degraded">네트워크 정책이 없거나 아직 수집되지 않아 판단할 수 없습니다.</p> : null}
        {everywhere.data && request.from ? (
          <Checker key={`${request.from}|${request.to}|${request.port}|${request.protocol}`} workloads={subject && !everywhere.data.workloads.some((w) => w.target.uid === subject.target.uid) ? [subject, ...everywhere.data.workloads] : everywhere.data.workloads} request={request} onCheck={(r) => set({ w: uid || (subject?.target.uid ?? null), from: r.from, to: r.to, port: r.port, proto: r.protocol === "TCP" ? null : r.protocol })} />
        ) : null}
        {shownMap && subject ? (
          <section aria-label="통신 관계" className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <h2 className="text-base font-bold text-ink">통신 관계</h2>
              <ul className="flex flex-wrap gap-x-4 text-xs text-ink-2">
                {(["allow", "limited", "deny", "unknown"] as const).map((v) => (
                  <li key={v} className="flex items-center gap-1.5">
                    <svg width="22" height="8" aria-hidden="true" className={STROKE[v]}>
                      <path d="M0,4 H22" stroke="currentColor" strokeWidth="2" strokeDasharray={v === "allow" ? undefined : v === "limited" ? "8 4" : "2 4"} />
                    </svg>
                    {VERDICT_LABEL[v]}
                  </li>
                ))}
              </ul>
              <div className="ml-auto">
                <Toggle checked={blocked} onChange={(v) => set({ blocked: v ? null : "0" })}>
                  막힌 곳도 보기
                </Toggle>
              </div>
            </div>
            <ReachGraph key={subject.target.uid} data={shownMap} subject={subject} blocked={blocked} picked={{ from: request.from, to: request.to }} onPick={(from, to) => set({ w: subject.target.uid, from, to, port: null, proto: null })} />
          </section>
        ) : (
          <SkeletonRows rows={6} height={40} />
        )}
      </div>
    </div>
  );
}
