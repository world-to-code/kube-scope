import { Link, useLocation, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { fixesQuery, incidentsQuery } from "../../api/queries";
import type { Fix, Incident } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { MidName } from "../../components/MidName";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { TimeText } from "../../components/TimeText";
import { useNow } from "../../lib/clock";
import { DEFAULT_SPAN, SPANS, durationText, headline, incidentFixes, spanOf } from "../../lib/incidents";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { incidentMatches } from "../../lib/recordLinks";
import { useFixesVisible } from "../../lib/useFixesVisible";
import { useSearchText } from "../../lib/useSearchText";
import { StateBadge } from "../fixes/StateBadge";

const NO_FIXES: Fix[] = [];

/** 목록의 한 줄: 어디서, 무슨 일이, 얼마나. 나머지는 상세에 있다. */
function Row({ it, now, fixes, search }: { it: Incident; now: number; fixes: Fix[]; search: string }) {
  const open = it.end === null;
  const [fix] = incidentFixes(it, fixes, now);
  return (
    <li className="border-b border-line">
      <Link to={{ pathname: `/incidents/${encodeURIComponent(it.id)}`, search }} className="grid grid-cols-[20px_minmax(0,1fr)_16px] items-start gap-x-3 px-4 py-3 hover:bg-raised focus-visible:outline-offset-[-2px] sm:grid-cols-[20px_minmax(0,1fr)_auto_16px] sm:gap-x-4 sm:px-5">
        <span className="flex h-6 items-center">
          <StatusIcon status={open ? (it.severe ? "error" : "degraded") : "healthy"} size={18} decorative className={open ? "" : "opacity-60"} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-h-6 min-w-0 items-center gap-2">
            <MidName name={it.root.name} className="text-base font-bold text-ink" />
            <KindBadge kind={it.root.kind} className="h-5! w-auto! px-1.5!" />
            <span className="max-w-[35%] shrink-0 truncate text-xs text-ink-3">{namespaceLabel(it.root.namespace)}</span>
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className={open ? `font-semibold ${it.severe ? "text-st-error" : "text-st-degraded"}` : "text-ink-2"}>{headline(it)}</span>
            {fix ? <StateBadge fix={fix} /> : null}
          </span>
          <span className="tnum text-xs text-ink-3 sm:hidden">{`${durationText(it, now)} · `}<TimeText iso={it.start} relative={false} dated /></span>
        </span>
        <span className="tnum hidden flex-col items-end sm:flex">
          <span className={`text-sm leading-6 font-semibold ${open ? "text-ink" : "text-ink-2"}`}>{durationText(it, now)}</span>
          <span className="inline-flex items-baseline gap-1 text-xs text-ink-3">
            <TimeText iso={it.start} relative={false} dated className="[&>span]:text-xs [&>span]:font-normal [&>span]:text-ink-3" />
            시작
          </span>
        </span>
        <ChevronRightIcon width={16} height={16} className="mt-1 text-ink-3" />
      </Link>
    </li>
  );
}

function Section({ title, items, tone = "text-ink-2", ...row }: { title: string; items: Incident[]; tone?: string; now: number; fixes: Fix[]; search: string }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title}>
      <h2 className={`sticky top-0 z-10 border-b border-line bg-raised px-4 py-1.5 text-sm font-bold sm:px-5 ${tone}`}>
        {title} <span className="tnum font-semibold">{items.length}</span>
      </h2>
      <ul aria-label={title}>
        {items.map((it) => (
          <Row key={it.id} it={it} {...row} />
        ))}
      </ul>
    </section>
  );
}

export default function IncidentsPage() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const now = useNow();
  const span = spanOf(sp);
  const query = useQuery(incidentsQuery({ namespace: url.namespace, spanMs: span.ms, at: url.at }));
  // 챗봇 수정안 (로그인했고 이 KubeScope 의 클러스터일 때만. 못 보면 없는 것처럼)
  const fixesVisible = useFixesVisible();
  const fixNamespace = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "";
  const fixes = useQuery({ ...fixesQuery(false, fixNamespace), enabled: fixesVisible }).data?.items ?? NO_FIXES;
  const [text, setText] = useSearchText();
  const found = text.trim();
  const all = query.data?.items ?? [];
  const items = all.filter((i) => incidentMatches(i, found));
  const row = { now, fixes, search: location.search };
  const scope = url.namespace ? `${namespaceLabel(url.namespace)} 네임스페이스, ` : "";
  const until = url.at ? "보고 있는 시점까지 " : "최근 ";

  const setSpan = (key: string) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (key === DEFAULT_SPAN) next.delete("span");
        else next.set("span", key);
        return next;
      },
      { replace: true },
    );

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3">
        <p className="min-w-0 text-sm text-ink-2">
          <span className="font-bold text-ink">
            {scope}
            {until}
            {span.label} 동안의 {found ? `‘${found}’ ` : ""}장애{query.data ? ` ${items.length}건` : ""}
          </span>
          <span className="ml-2">배포 중 잠깐 생겼다 회복한 것은 제외</span>
        </p>
        <input
          type="search"
          aria-label="장애 찾기"
          placeholder="리소스 이름으로 찾기"
          maxLength={120}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="ml-auto h-8 w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3 sm:w-56"
        />
        <div role="group" aria-label="구간" className="inline-flex shrink-0 overflow-hidden rounded-md border border-line-strong">
          {SPANS.map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={s.key === span.key}
              onClick={() => setSpan(s.key)}
              className={`h-8 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${s.key === span.key ? "bg-ink text-surface" : "bg-surface text-ink-2 hover:bg-raised"}`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
      {query.isPending ? (
        <SkeletonRows rows={6} height={68} />
      ) : query.isError && !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : items.length === 0 && all.length > 0 ? (
        <EmptyState
          title={`‘${found}’ 의 장애가 없습니다`}
          hint={`${until}${span.label} 동안의 장애 ${all.length}건에는 이 이름이 없습니다.`}
          action={
            <button type="button" onClick={() => setText("")} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
              전체 장애 보기
            </button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState
          title={`${until}${span.label} 동안 장애가 없습니다`}
          hint="컨테이너 재시작, 크래시 루프, OOM, 이미지·볼륨·스케줄링 실패, 몇 분 넘게 이어진 준비 안 됨이 생기면 여기에 나옵니다. 배포 중의 잠깐 전환은 장애로 세지 않습니다."
          action={
            span.key !== "7d" ? (
              <button type="button" onClick={() => setSpan("7d")} className="inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold hover:bg-raised">
                7일로 넓혀 보기
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <Section title="진행 중" items={items.filter((i) => i.end === null)} tone="text-st-error" {...row} />
          <Section title="끝남" items={items.filter((i) => i.end !== null)} {...row} />
          {query.data?.more ? <p className="px-5 py-3 text-sm text-ink-3">장애가 많아 앞의 200건만 보여 줍니다. 구간을 줄이거나 네임스페이스를 고르세요.</p> : null}
          {query.isError ? <p className="px-5 py-3 text-sm text-st-error">갱신에 실패해 이전 결과를 보여 주고 있습니다.</p> : null}
        </div>
      )}
    </div>
  );
}
