import { useCluster } from "../../lib/cluster";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { catalogKindsQuery } from "../../api/queries";
import type { CatalogKind, Kind } from "../../api/types";
import { ArrowRightIcon, ChevronLeftIcon, SearchIcon } from "../../components/icons";
import { KindGlyph } from "../../components/KindGlyph";
import { SidePanel } from "../../components/SidePanel";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { useNow } from "../../lib/clock";
import { ACCESS_TEXT, detailedKind, groupName, groupKinds, kindKey, type CategoryGroup } from "../../lib/browse";
import { useDebouncedCallback } from "../../lib/hooks";
import { carrySearch, useUrlState } from "../../lib/params";
import { formatRelative, parseTime } from "../../lib/time";
import { Objects } from "./Objects";
import { SecretsView } from "./Secrets";
import { hasMatch, parseSearch } from "../../lib/search";

const num = (n: number) => n.toLocaleString("ko-KR");

function SearchBox({ value, onChange, label, className = "" }: { value: string; onChange: (v: string) => void; label: string; className?: string }) {
  return (
    <div className={`relative ${className}`}>
      <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label}
        aria-label={label}
        className="h-9 w-full rounded-md border border-line-strong bg-surface pr-2 pl-8 text-sm hover:border-ink-3"
      />
    </div>
  );
}

function KindCount({ kind }: { kind: CatalogKind }) {
  if (kind.group === "" && kind.resource === "secrets") return <span className="shrink-0 text-xs text-ink-3">열 때 읽음</span>;
  if (kind.access !== "allowed") return <span className="shrink-0 text-xs text-ink-3">{kind.access === "excluded" ? "읽지 않음" : "권한 없음"}</span>;
  return <span className="tnum shrink-0 text-xs text-ink-3">{kind.count === null ? "확인 중" : `${num(kind.count)}${kind.truncated ? "+" : ""}`}</span>;
}

/** 왼쪽: 용도별로 묶은 종류 */
function KindNav({ groups, active, onPick }: { groups: readonly CategoryGroup[]; active: string | null; onPick: (k: CatalogKind) => void }) {
  return (
    <nav aria-label="리소스 종류" className="min-h-0 flex-1 overflow-y-auto pb-4">
      {groups.map((g) => (
        <details key={g.key} open className="group border-t border-line">
          <summary className="flex min-h-10 cursor-pointer items-center gap-2 bg-raised px-4 text-sm font-bold text-ink">
            {g.label}
            <span className="tnum ml-auto text-xs font-medium text-ink-3">종류 {g.kinds.length}개</span>
          </summary>
          <ul>
            {g.kinds.map((k) => {
              const on = kindKey(k) === active;
              return (
                <li key={kindKey(k)}>
                  <button
                    type="button"
                    aria-current={on ? "true" : undefined}
                    onClick={() => onPick(k)}
                    className={`flex min-h-11 w-full items-center gap-2 px-4 py-1 text-left focus-visible:outline-offset-[-2px] ${on ? "bg-accent-soft" : "hover:bg-raised"}`}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className={`truncate text-sm font-semibold ${k.access === "allowed" ? "text-ink" : "text-ink-3"}`}>{k.kind}</span>
                      <span className="truncate text-xs text-ink-3">{groupName(k.group)}</span>
                    </span>
                    <KindCount kind={k} />
                  </button>
                </li>
              );
            })}
          </ul>
        </details>
      ))}
    </nav>
  );
}

/** 종류를 고르지 않았을 때: 모든 종류를 표 하나로. 분류는 위의 칩으로 거른다. 고르면 이 목록이 옆으로 간다. */
function Summary({ groups, onPick }: { groups: readonly CategoryGroup[]; onPick: (k: CatalogKind) => void }) {
  const [only, setOnly] = useState<string | null>(null);
  const shown = only === null ? groups : groups.filter((g) => g.key === only);
  const total = groups.reduce((n, g) => n + g.kinds.length, 0);
  const chip = (on: boolean) =>
    `inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${on ? "border-ink bg-ink text-surface" : "border-line-strong bg-surface text-ink-2 hover:border-ink-3 hover:text-ink"}`;
  return (
    <div className="flex flex-col gap-3 p-5">
      <div role="group" aria-label="분류" className="flex flex-wrap gap-1.5">
        <button type="button" aria-pressed={only === null} onClick={() => setOnly(null)} className={chip(only === null)}>
          전체 <span className="tnum text-xs opacity-80">{num(total)}</span>
        </button>
        {groups.map((g) => (
          <button key={g.key} type="button" aria-pressed={only === g.key} title={g.hint} onClick={() => setOnly(only === g.key ? null : g.key)} className={chip(only === g.key)}>
            {g.label} <span className="tnum text-xs opacity-80">{num(g.kinds.length)}</span>
          </button>
        ))}
      </div>
      <nav aria-label="리소스 종류" className="overflow-hidden rounded-lg border border-line bg-surface">
        <table className="w-full table-fixed text-sm">
          <thead className="bg-raised text-left text-xs font-semibold text-ink-2">
            <tr>
              <th className="px-4 py-2.5">종류</th>
              <th className="w-[22%] px-4 py-2.5 max-md:hidden">분류</th>
              <th className="w-[30%] px-4 py-2.5 max-md:hidden">API 그룹</th>
              <th className="w-[110px] px-4 py-2.5 text-right">개수</th>
            </tr>
          </thead>
          <tbody>
            {shown.flatMap((g) =>
              g.kinds.map((k) => (
                <tr key={kindKey(k)} className="border-t border-line hover:bg-raised">
                  <td className="px-4 py-1.5">
                    <button type="button" onClick={() => onPick(k)} title={`${k.resource}.${groupName(k.group)}`} className={`flex max-w-full items-center gap-2 text-left font-semibold hover:text-accent hover:underline ${k.access === "allowed" ? "text-ink" : "text-ink-3"}`}>
                      <KindGlyph kind={detailedKind(k)?.kind ?? ("CustomResource" as Kind)} size={15} className="text-ink-3" />
                      <span className="truncate">{k.kind}</span>
                    </button>
                  </td>
                  <td className="truncate px-4 py-1.5 text-ink-2 max-md:hidden">{g.label}</td>
                  <td className="truncate px-4 py-1.5 text-ink-3 max-md:hidden">
                    {groupName(k.group)}/{k.version}
                  </td>
                  <td className="px-4 py-1.5 text-right">
                    <KindCount kind={k} />
                  </td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </nav>
    </div>
  );
}

export default function BrowsePage() {
  const cluster = useCluster();
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const now = useNow();
  const kindsQuery = useQuery(catalogKindsQuery());
  const [kindFilter, setKindFilter] = useState("");
  const [showEmpty, setShowEmpty] = useState(false);
  const active = sp.get("type");
  const q = url.q;
  const [text, setText] = useState(q);
  const [lastQ, setLastQ] = useState(q);
  if (lastQ !== q) {
    setLastQ(q);
    setText(q);
  }
  const setParams = (type: string | null, nextQ: string, replace: boolean) =>
    setSp(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (type) next.set("type", type);
        else next.delete("type");
        if (nextQ) next.set("q", nextQ);
        else next.delete("q");
        return next;
      },
      { replace },
    );
  const pushQ = useDebouncedCallback((type: string | null, v: string) => setParams(type, v.trim(), true), 250);

  const all = useMemo(() => kindsQuery.data?.items ?? [], [kindsQuery.data]);
  const byKey = useMemo(() => new Map(all.map((k) => [kindKey(k), k])), [all]);
  const groups = useMemo(() => groupKinds(all, { q: kindFilter, showEmpty }), [all, kindFilter, showEmpty]);
  const overview = useMemo(() => groupKinds(all, { q: "", showEmpty: false }), [all]);
  const kind = active ? (byKey.get(active) ?? null) : null;
  // Secret 은 수집하지 않고 그때 사용자의 권한으로 읽는다.
  const secrets = kind !== null && kind.group === "" && kind.resource === "secrets";
  const pick = (k: CatalogKind) => setParams(kindKey(k), "", false);

  if (kindsQuery.isPending) return <SkeletonRows rows={12} height={44} />;
  if (kindsQuery.isError && all.length === 0) return <ErrorState error={kindsQuery.error} onRetry={() => void kindsQuery.refetch()} />;
  if (all.length === 0) return <EmptyState title="아직 수집된 목록이 없습니다" hint="에이전트에서 KUBESCOPE_CATALOG를 켜면 잠시 뒤 나타납니다." />;

  const detail = kind ? detailedKind(kind) : null;
  const listed = parseTime(kind?.listedAt);
  const unknown = active !== null && kind === null;
  const searching = kind === null && !unknown && q.length >= 2;
  const landing = active === null && !searching;
  const kindTools = (
    <>
      <SearchBox value={kindFilter} onChange={setKindFilter} label={landing ? "종류 찾기 (예: Certificate, kyverno)" : "종류 이름으로 찾기"} className={landing ? "w-[300px] max-w-full" : ""} />
      <Toggle checked={showEmpty} onChange={setShowEmpty}>
        비어 있는 종류도 보기
      </Toggle>
    </>
  );

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-surface md:flex-row">
      {active === null ? null : (
        <SidePanel id="browse" name="API 종류" covered>
          <div className="flex shrink-0 flex-col gap-1.5 px-4 py-3">{kindTools}</div>
          {groups.length > 0 ? <KindNav groups={groups} active={active} onPick={pick} /> : <EmptyState title="맞는 종류가 없습니다" />}
        </SidePanel>
      )}

      <section className="flex min-h-0 min-w-0 flex-1 flex-col md:h-full">
        <div className="flex shrink-0 flex-col gap-2.5 border-b border-line px-5 py-3">
          {active ? (
            <button type="button" onClick={() => setParams(null, "", false)} className="inline-flex h-8 items-center gap-1 self-start rounded-md text-sm font-bold text-accent hover:underline">
              <ChevronLeftIcon width={14} height={14} />
              전체 종류
            </button>
          ) : null}
          {kind ? (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="display text-xl text-ink">{kind.kind}</h2>
              <span className="text-sm text-ink-2">
                {groupName(kind.group)} {kind.version}, {kind.namespaced ? "네임스페이스 안의 리소스" : "클러스터 공통 리소스"}
              </span>
              {kind.count !== null ? <span className="tnum text-sm font-bold text-ink">전체 {num(kind.count)}개</span> : null}
              {detail ? (
                <Link to={{ pathname: `/resources/${detail.section}`, search: carrySearch(url, { kinds: [detail.kind] }) }} className="ml-auto inline-flex items-center gap-1.5 text-sm font-bold text-accent hover:underline">
                  상태와 관계까지 보기
                  <ArrowRightIcon width={14} height={14} />
                </Link>
              ) : null}
            </div>
          ) : unknown ? null : (
            <p className="text-sm text-ink-2">
              API 종류 <b className="tnum text-ink">{num(all.length)}개</b>, 이름을 볼 수 있는 리소스 <b className="tnum text-ink">{num(overview.reduce((n, g) => n + g.objects, 0))}개</b>
            </p>
          )}
          {unknown || (kind && kind.access !== "allowed" && !secrets) ? null : (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <SearchBox
                value={text}
                onChange={(v) => {
                  setText(v);
                  pushQ(active, v);
                }}
                label={kind ? `${kind.kind} 이름으로 찾기` : "모든 종류에서 이름으로 찾기 (두 글자 이상)"}
                className="w-[360px] max-w-full"
              />
              {hasMatch(parseSearch(text).match) ? (
                <span role="status" className="text-xs font-semibold text-st-degraded">
                  라벨·어노테이션·이미지·노드 검색은 탐색과 리소스 화면에서 됩니다. 여기서는 이름만 찾습니다.
                </span>
              ) : null}
              {landing ? kindTools : null}
              {secrets ? null : <span className="text-xs text-ink-3">
                {url.at ? "과거 시점을 보는 중이어도 여기는 최근에 읽은 목록을 보여 줍니다. " : ""}
                {listed !== null ? `${formatRelative(listed, now)} 읽음, 10분마다 갱신` : "약 10분마다 갱신"}
              </span>}
            </div>
          )}
          {kind?.truncated ? <p className="text-sm font-semibold text-st-degraded">리소스가 너무 많아 앞부분만 읽었습니다.</p> : null}
        </div>
        <div className={`min-h-0 flex-1 overflow-auto ${landing ? "bg-bg" : ""}`}>
          {unknown ? (
            <EmptyState title="이 종류가 지금 클러스터에 없습니다" hint={active ?? undefined} />
          ) : secrets && cluster !== "" ? (
            <EmptyState title="다른 클러스터의 Secret 은 여기서 볼 수 없습니다" hint="Secret 은 저장하지 않고 누를 때 읽습니다. 지금 값은 KubeScope 가 설치된 클러스터에서만 읽습니다." />
          ) : secrets ? (
            <SecretsView namespace={url.namespace} q={text} />
          ) : kind && kind.access !== "allowed" ? (
            <EmptyState title={`${kind.kind} 목록은 볼 수 없습니다`} hint={ACCESS_TEXT[kind.access]} />
          ) : kind && kind.listedAt === null ? (
            <EmptyState title="아직 목록을 끝까지 읽지 못했습니다" hint="잠시 뒤 자동으로 다시 확인합니다." />
          ) : kind || searching ? (
            <Objects key={kind ? kindKey(kind) : "search"} kind={kind} kinds={byKey} q={q} onPick={pick} />
          ) : (
            groups.length > 0 ? <Summary groups={groups} onPick={pick} /> : <EmptyState title="맞는 종류가 없습니다" />
          )}
        </div>
      </section>
    </div>
  );
}

