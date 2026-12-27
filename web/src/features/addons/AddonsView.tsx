import { useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { catalogKindsQuery, clusterInfoQuery, crdsQuery } from "../../api/queries";
import type { ResourceRef } from "../../api/types";
import { ChevronDownIcon, ChevronLeftIcon, SearchIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { SidePanel } from "../../components/SidePanel";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusIcon } from "../../components/StatusIcon";
import { STATUS_TEXT } from "../../components/statusClasses";
import { buildAddons, filterAddons, hasTrouble, wantedVersion, type Addon, type AddonKind } from "../../lib/addons";
import { ACCESS_TEXT, detailedKind, kindKey } from "../../lib/browse";
import { carrySearch, useUrlState } from "../../lib/params";
import { explainReason } from "../../lib/problems";
import { formatAge } from "../../lib/resourceTable";
import { STATUS_LABEL, isProblem } from "../../lib/status";
import { formatFull, parseTime } from "../../lib/time";
import { useRefTime } from "../../lib/useRefTime";
import { Objects } from "../browse/Objects";

const num = (n: number) => n.toLocaleString("ko-KR");
const NO_KINDS: AddonKind[] = [];
const versionOf = (a: Addon) => a.chart?.version || (a.chart?.app?.chart === a.chart?.chart ? a.chart?.app?.version : "") || "";
const empty = (k: AddonKind) => k.kind?.count === 0;

function InspectLink({ target }: { target: ResourceRef }) {
  const [url] = useUrlState();
  return (
    <Link to={{ pathname: `/inspect/${encodeURIComponent(target.uid)}`, search: carrySearch(url) }} className="min-w-0 truncate font-semibold text-accent hover:underline" title={target.name}>
      {target.name}
    </Link>
  );
}

function AddonRow({ addon: a, selected, onPick }: { addon: Addon; selected: boolean; onPick: () => void }) {
  const bad = a.workloads.filter((w) => isProblem(w.status)).length;
  const version = versionOf(a);
  return (
    <li>
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={onPick}
        className={`flex w-full items-start gap-2.5 border-b border-line px-4 py-2.5 text-left focus-visible:outline-offset-[-2px] ${selected ? "bg-accent-soft" : "hover:bg-raised"}`}
      >
        <StatusIcon status={hasTrouble(a) ? (a.workloads.find((w) => isProblem(w.status))?.status ?? "degraded") : a.workloads.length > 0 || a.app ? "healthy" : "unknown"} size={16} decorative className="mt-0.5 shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 truncate text-sm font-bold text-ink">{a.name}</span>
            {version ? <span className="ml-auto max-w-[45%] shrink-0 truncate font-mono text-xs text-ink-3">{version}</span> : null}
          </span>
          <span className="tnum flex flex-wrap gap-x-3 text-xs text-ink-3">
            {bad > 0 ? <span className="font-bold text-st-degraded">문제 {bad}</span> : null}
            {a.namespace ? <span className="truncate">{a.namespace}</span> : null}
            {a.kinds.length > 0 ? <span>{`CRD ${a.kinds.length} · 리소스 ${num(a.objects)}`}</span> : null}
          </span>
        </span>
      </button>
    </li>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="min-w-0 text-sm break-words text-ink">{children}</dd>
    </div>
  );
}

/** 더한 종류 하나. 펼치면 그 종류로 만든 리소스가 그 자리에 나온다. */
function KindRow({ item }: { item: AddonKind }) {
  const [url] = useUrlState();
  const [open, setOpen] = useState(false);
  const k = item.kind;
  const group = item.name.slice(item.name.indexOf(".") + 1);
  const label = k?.kind ?? item.name.slice(0, item.name.indexOf("."));
  const detail = k ? detailedKind(k) : null;
  const readable = k !== undefined && k.access === "allowed" && k.count !== 0;
  const kinds = useMemo(() => new Map(k ? [[kindKey(k), k] as const] : []), [k]);
  const count = !k ? "—" : k.access !== "allowed" ? "권한 없음" : k.count === null ? "확인 중" : `${num(k.count)}${k.truncated ? "+" : ""}`;
  const line = (
    <>
      <span className="min-w-0 truncate text-sm font-semibold text-ink">{label}</span>
      <span className="min-w-0 truncate text-xs text-ink-3" title={item.name}>
        {group}
      </span>
      <span className="tnum text-right text-sm font-semibold text-ink-2" title={k && k.access !== "allowed" ? ACCESS_TEXT[k.access] : undefined}>
        {count}
      </span>
      <span className="flex w-4 justify-end text-ink-3">{readable ? <ChevronDownIcon width={16} height={16} className={`transition-transform ${open ? "rotate-180" : ""}`} /> : null}</span>
    </>
  );
  const grid = "grid min-h-10 w-full grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] items-center gap-3 px-4 py-1.5 text-left";
  return (
    <li className="border-t border-line first:border-t-0">
      {readable ? (
        <button type="button" aria-expanded={open} aria-label={`${label} ${count}개 ${open ? "접기" : "보기"}`} onClick={() => setOpen(!open)} className={`${grid} hover:bg-raised focus-visible:outline-offset-[-2px]`}>
          {line}
        </button>
      ) : (
        <div className={grid}>{line}</div>
      )}
      {open && k ? (
        <div className="border-t border-line">
          <div className="max-h-[420px] overflow-auto">
            <Objects kind={k} kinds={kinds} q="" onPick={() => undefined} />
          </div>
          <p className="flex flex-wrap gap-4 border-t border-line px-4 py-2 text-sm font-semibold text-accent">
            <Link to={{ pathname: "/browse", search: `?${new URLSearchParams([...new URLSearchParams(carrySearch(url)), ["type", kindKey(k)]]).toString()}` }} className="hover:underline">
              이름으로 찾기
            </Link>
            {detail ? (
              <Link to={{ pathname: `/resources/${detail.section}`, search: carrySearch(url, { kinds: [detail.kind] }) }} className="hover:underline">
                상태와 관계 보기
              </Link>
            ) : null}
          </p>
        </div>
      ) : null}
    </li>
  );
}

const CARD = "overflow-hidden rounded-xl border border-line bg-surface shadow-card";
const TITLE = "flex items-baseline gap-2 text-base font-bold text-ink";

function Detail({ addon: a }: { addon: Addon }) {
  const now = useRefTime();
  const [showEmpty, setShowEmpty] = useState(false);
  const oldest = parseTime(a.chart?.oldest);
  const synced = parseTime(a.chart?.app?.syncedAt);
  const wanted = a.chart ? wantedVersion(a.chart) : null;
  const used = a.kinds.filter((k) => !empty(k));
  const unused = a.kinds.length - used.length;
  const shown = showEmpty ? a.kinds : used.length > 0 ? used : NO_KINDS;
  return (
    <div className="flex flex-col gap-6 px-5 py-5">
      <div className="flex flex-col gap-4">
        <h2 className="display text-xl text-ink">{a.name}</h2>
        {a.via === "unknown" ? (
          <p className="text-sm text-ink-2">설치한 프로그램을 알 수 없는 CRD 입니다. 같은 API 그룹끼리 묶었습니다.</p>
        ) : (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 xl:grid-cols-4">
            {a.chart ? (
              <Field label="차트 버전">
                <span className="font-mono">{versionOf(a) || "알 수 없음"}</span>
                {wanted ? <span className="block text-xs font-semibold text-st-degraded">앱 설정은 {wanted}</span> : null}
              </Field>
            ) : null}
            {a.chart?.appVersion ? (
              <Field label="앱 버전">
                <span className="font-mono">{a.chart.appVersion}</span>
              </Field>
            ) : null}
            {a.namespace ? <Field label="네임스페이스">{a.namespace}</Field> : null}
            <Field label={a.via === "argo" ? "Argo CD 앱" : "Helm 릴리스"}>
              {a.app ? <InspectLink target={a.app} /> : a.release}
              {a.app ? <span className={`block text-xs ${a.app.health === "Degraded" || a.app.health === "Missing" ? "font-semibold text-st-degraded" : "text-ink-3"}`}>{[a.app.sync, a.app.health].filter(Boolean).join(", ")}</span> : null}
            </Field>
            {synced !== null ? (
              <Field label="마지막 동기화">
                <span className="tnum" title={formatFull(synced)}>{`${formatAge(now - synced)} 전`}</span>
              </Field>
            ) : null}
            {oldest !== null ? (
              <Field label="가장 오래된 워크로드">
                <span className="tnum" title={formatFull(oldest)}>{`${formatAge(now - oldest)} 전`}</span>
              </Field>
            ) : null}
            {a.subcharts.length > 0 ? <Field label="함께 설치된 차트">{a.subcharts.map((c) => `${c.chart} ${c.version}`.trim()).join(", ")}</Field> : null}
          </dl>
        )}
      </div>

      {a.workloads.length > 0 ? (
        <section aria-label="워크로드" className="flex flex-col gap-2">
          <h3 className={TITLE}>
            워크로드 <span className="tnum text-sm font-normal text-ink-3">{a.workloads.length}</span>
          </h3>
          <ul className={`${CARD} grid sm:grid-cols-2`}>
            {a.workloads.map((w) => (
              <li key={w.uid} className="-mt-px flex min-h-10 min-w-0 items-center gap-2.5 border-t border-line px-4 py-1.5 text-sm">
                <StatusIcon status={w.status} size={15} />
                <KindBadge kind={w.kind} />
                <InspectLink target={w} />
                {isProblem(w.status) ? <span className={`ml-auto shrink-0 text-xs font-semibold ${STATUS_TEXT[w.status]}`}>{explainReason(w.reason) ?? STATUS_LABEL[w.status]}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {a.kinds.length > 0 ? (
        <section aria-label="CRD" className="flex flex-col gap-2">
          <h3 className={TITLE}>
            CRD <span className="tnum text-sm font-normal text-ink-3">{a.kinds.length}</span>
            {a.guessed ? (
              <span className="text-xs font-normal text-ink-3" title="설치한 도구의 표시가 없는 CRD 가 있어, API 그룹과 차트의 이름이 같은 것으로 이었습니다.">
                일부는 이름으로 이음
              </span>
            ) : null}
            {unused > 0 ? (
              <button type="button" aria-expanded={showEmpty} onClick={() => setShowEmpty(!showEmpty)} className="ml-auto text-sm font-semibold text-accent hover:underline">
                {showEmpty ? "빈 종류 숨기기" : `빈 종류 ${unused}개 보기`}
              </button>
            ) : null}
          </h3>
          {shown.length > 0 ? (
            <ul className={CARD}>
              {shown.map((k) => (
                <KindRow key={k.name} item={k} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-2">아직 만든 리소스가 없습니다.</p>
          )}
        </section>
      ) : null}
    </div>
  );
}

/** 설치된 프로그램(Helm 차트, Argo CD 앱)과 그것이 더한 CRD, 그 CRD 로 만든 리소스. */
export function AddonsView() {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const info = useQuery(clusterInfoQuery(url.at));
  const crds = useQuery(crdsQuery());
  const kinds = useQuery(catalogKindsQuery());
  const [q, setQ] = useState("");
  const all = useMemo(() => (info.data ? buildAddons(info.data, crds.data ?? [], kinds.data?.items ?? []) : []), [info.data, crds.data, kinds.data]);
  const shown = useMemo(() => filterAddons(all, q), [all, q]);
  const wanted = sp.get("addon");
  const picked = all.find((a) => a.id === wanted) ?? null;
  const current = picked ?? shown[0] ?? null;
  const pick = (id: string | null) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      if (id) next.set("addon", id);
      else next.delete("addon");
      return next;
    });

  const loading = info.isPending || crds.isPending || kinds.isPending;
  if (!loading && !info.data) return <ErrorState error={info.error} onRetry={() => void info.refetch()} />;
  const partial = crds.error ?? kinds.error;
  if (!loading && all.length === 0) return partial ? <ErrorState error={partial} onRetry={() => void Promise.all([crds.refetch(), kinds.refetch()])} /> : <EmptyState title="찾은 프로그램이 없습니다" hint="Helm 차트의 라벨이 있는 워크로드, Argo CD 앱, CRD 를 찾습니다." />;
  const known = shown.filter((a) => a.via !== "unknown");
  const loose = shown.filter((a) => a.via === "unknown");
  const list = (items: readonly Addon[], label: string) => (
    <ul aria-label={label}>
      {items.map((a) => (
        <AddonRow key={a.id} addon={a} selected={a === current} onPick={() => pick(a.id)} />
      ))}
    </ul>
  );
  return (
    <div className="flex h-full min-h-0">
      <SidePanel id="addons" name="프로그램" covered={picked !== null}>
        <div className="shrink-0 border-b border-line px-4 py-3">
          <div className="relative">
            <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="프로그램이나 CRD 찾기" placeholder="프로그램이나 CRD 찾기" className="h-9 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm hover:border-ink-3" />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-6">
          {loading ? <SkeletonRows rows={10} height={56} /> : null}
          {!loading && shown.length === 0 ? <EmptyState title="맞는 프로그램이 없습니다" /> : null}
          {!loading && known.length > 0 ? list(known, "설치된 프로그램") : null}
          {!loading && loose.length > 0 ? (
            <>
              <h3 className="border-b border-line bg-raised px-4 py-2 text-xs font-bold text-ink-2" title="Argo CD 나 Helm 의 표시가 없는 CRD. kubectl 로 넣었거나, 차트의 crds 폴더로 설치된 것입니다.">
                설치한 곳을 모르는 CRD
              </h3>
              {list(loose, "설치한 곳을 모르는 CRD")}
            </>
          ) : null}
        </div>
      </SidePanel>
      <section aria-label={current?.name ?? "프로그램"} className={`min-h-0 min-w-0 flex-1 overflow-y-auto bg-bg md:block ${picked ? "" : "hidden"}`}>
        {picked ? (
          <button type="button" onClick={() => pick(null)} className="mx-5 mt-4 inline-flex items-center gap-1 text-sm font-bold text-accent md:hidden">
            <ChevronLeftIcon width={14} height={14} />
            애드온
          </button>
        ) : null}
        {partial ? <p className="mx-5 mt-4 text-sm font-semibold text-st-degraded">CRD 목록을 읽지 못해 프로그램만 보여 줍니다.</p> : null}
        {loading ? <SkeletonRows /> : current ? <Detail key={current.id} addon={current} /> : null}
      </section>
    </div>
  );
}
