import { useCluster } from "../../lib/cluster";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { catalogKindsQuery, catalogObjectsQuery } from "../../api/queries";
import type { CatalogKind, CatalogObject } from "../../api/types";
import { ArrowRightIcon, ChevronLeftIcon, SearchIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { useNow } from "../../lib/clock";
import { ACCESS_TEXT, browseCell, detailedKind, groupKinds, kindKey, type CategoryGroup } from "../../lib/browse";
import { useDebouncedCallback } from "../../lib/hooks";
import { namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { formatAge } from "../../lib/resourceTable";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { SecretsView } from "./Secrets";

const num = (n: number) => n.toLocaleString("ko-KR");
const groupName = (group: string) => group || "기본 API";
const TONE = { good: "text-st-healthy", warn: "font-bold text-st-degraded" } as const;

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

/** 종류를 고르지 않았을 때: 용도별 요약 */
function Summary({ groups, onPick }: { groups: readonly CategoryGroup[]; onPick: (k: CatalogKind) => void }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(290px,1fr))] gap-4 p-5">
      {groups.map((g) => {
        const top = [...g.kinds].sort((a, b) => (b.count ?? -1) - (a.count ?? -1)).slice(0, 5);
        return (
          <section key={g.key} aria-label={g.label} className="flex flex-col rounded-lg border border-line-strong bg-surface p-4">
            <h3 className="flex items-baseline gap-2 text-lg font-bold text-ink">
              {g.label}
              <span className="tnum ml-auto text-sm font-semibold text-ink-2">{num(g.objects)}개</span>
            </h3>
            <p className="mb-2 text-sm text-ink-3">{g.hint}</p>
            <ul>
              {top.map((k) => (
                <li key={kindKey(k)}>
                  <button type="button" onClick={() => onPick(k)} title={`${k.resource}.${groupName(k.group)}`} className="-mx-2 flex min-h-9 w-[calc(100%+16px)] items-center gap-2 rounded-md px-2 text-left hover:bg-raised">
                    <span className={`min-w-0 flex-1 truncate text-sm font-semibold ${k.access === "allowed" ? "text-ink" : "text-ink-3"}`}>{k.kind}</span>
                    <KindCount kind={k} />
                  </button>
                </li>
              ))}
            </ul>
            {g.kinds.length > top.length ? <p className="mt-1 text-xs text-ink-3">종류 {g.kinds.length - top.length}개가 왼쪽 목록에 더 있습니다.</p> : null}
          </section>
        );
      })}
    </div>
  );
}

/** 오른쪽: 커서로 나눠 받는 목록. kind 가 없으면 모든 종류에서 찾은 결과다. */
function Objects({ kind, kinds, q, onPick }: { kind: CatalogKind | null; kinds: ReadonlyMap<string, CatalogKind>; q: string; onPick: (k: CatalogKind) => void }) {
  const [url] = useUrlState();
  const now = useNow();
  const namespace = kind && !kind.namespaced ? null : url.namespace;
  const query = useInfiniteQuery(catalogObjectsQuery({ group: kind?.group ?? null, resource: kind?.resource ?? null, namespace, q }));
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  // 종류마다 열이 달라, 모든 종류에서 찾을 때는 값을 한 칸에 모은다.
  // 불러온 리소스 모두 값이 없는 열은 뺀다.
  const columns = (kind?.columns ?? []).filter((c) => items.some((o) => o.cells[c]));
  const showNamespace = !kind || kind.namespaced;

  if (query.isPending) return <SkeletonRows rows={10} height={44} />;
  if (query.isError && items.length === 0) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (items.length === 0) {
    const scope = namespace ? `${namespaceLabel(namespace)} 안에서만 찾았습니다. 위에서 네임스페이스를 '전체'로 바꿔 보세요.` : undefined;
    return <EmptyState title={q ? `이름에 "${q}"이(가) 들어간 리소스가 없습니다` : `${kind?.kind ?? "리소스"}이(가) 없습니다`} hint={scope} />;
  }

  const nameCell = (o: CatalogObject, k: CatalogKind | undefined) => {
    const detail = k && o.uid ? detailedKind(k) : null;
    return detail ? (
      <Link to={{ pathname: `/resources/${detail.section}`, search: carrySearch(url, { kinds: [detail.kind], uid: o.uid }) }} title="상세 정보 보기" className="font-bold break-all text-accent underline-offset-2 hover:underline">
        {o.name}
      </Link>
    ) : (
      <span className="font-semibold break-all text-ink">{o.name}</span>
    );
  };

  const th = "sticky top-0 z-10 h-10 border-b border-line-strong bg-raised px-4 text-left text-xs font-semibold whitespace-nowrap text-ink-2";
  const td = "border-b border-line px-4 py-2.5 align-top text-sm text-ink-2";
  return (
    <>
      <table className="w-full border-separate border-spacing-0" aria-label={kind ? `${kind.kind} 목록` : "검색 결과"}>
        <thead>
          <tr>
            {kind ? null : <th scope="col" className={th}>종류</th>}
            <th scope="col" className={th}>이름</th>
            {showNamespace ? <th scope="col" className={th}>네임스페이스</th> : null}
            {kind ? columns.map((c) => <th key={c} scope="col" className={th}>{c}</th>) : <th scope="col" className={th}>상태</th>}
            <th scope="col" className={`${th} text-right`}>나이</th>
          </tr>
        </thead>
        <tbody>
          {items.map((o) => {
            const k = kinds.get(kindKey(o));
            const created = parseTime(o.createdAt);
            return (
              <tr key={`${kindKey(o)}/${o.namespace}/${o.name}`} className="hover:bg-raised">
                {kind ? null : (
                  <td className={td}>
                    {k ? (
                      <button type="button" onClick={() => onPick(k)} title={groupName(k.group)} className="text-left font-semibold underline-offset-2 hover:text-accent hover:underline">
                        {k.kind}
                      </button>
                    ) : (
                      o.resource
                    )}
                  </td>
                )}
                <td className={`${td} min-w-[220px]`}>{nameCell(o, k)}</td>
                {showNamespace ? <td className={td}>{o.namespace || "—"}</td> : null}
                {kind ? (
                  columns.map((c) => {
                    const cell = browseCell(c, o.cells[c]);
                    return (
                      <td key={c} className={`${td} ${cell.tone ? TONE[cell.tone] : ""}`}>
                        {cell.text}
                      </td>
                    );
                  })
                ) : (
                  <td className={td}>
                    {(k?.columns ?? [])
                      .filter((c) => o.cells[c])
                      .slice(0, 2)
                      .map((c) => {
                        const cell = browseCell(c, o.cells[c]);
                        return (
                          <span key={c} className="mr-3 inline-block">
                            <span className="text-ink-3">{c} </span>
                            <span className={cell.tone ? TONE[cell.tone] : ""}>{cell.text}</span>
                          </span>
                        );
                      })}
                  </td>
                )}
                <td className={`${td} tnum text-right whitespace-nowrap`} title={created === null ? undefined : `${formatFull(created)} 생성`}>
                  {created === null ? "—" : formatAge(now - created)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex items-center gap-3 px-5 py-4 text-sm text-ink-2">
        <span className="tnum" role="status">
          {query.hasNextPage ? `${num(items.length)}개를 불러왔습니다.` : `${num(items.length)}개 모두 불러왔습니다.`}
        </span>
        {query.hasNextPage ? (
          <button
            type="button"
            disabled={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
            className="inline-flex h-9 items-center rounded-md border border-line-strong px-3 font-bold text-ink hover:bg-raised disabled:opacity-60"
          >
            {query.isFetchingNextPage ? "불러오는 중" : "더 보기"}
          </button>
        ) : null}
        {query.isFetchNextPageError ? <span className="font-semibold text-st-error">더 불러오지 못했습니다. 다시 눌러 주세요.</span> : null}
      </div>
    </>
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
  const open = active !== null || searching;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-surface md:flex-row">
      <aside className={`min-h-0 w-full flex-1 flex-col border-line md:flex md:h-full md:w-[300px] md:flex-none md:border-r ${open ? "hidden" : "flex"}`}>
        <div className="flex shrink-0 flex-col gap-1.5 px-4 py-3">
          <SearchBox value={kindFilter} onChange={setKindFilter} label="종류 이름으로 찾기" />
          <Toggle checked={showEmpty} onChange={setShowEmpty}>
            비어 있는 종류도 보기
          </Toggle>
        </div>
        {groups.length > 0 ? <KindNav groups={groups} active={active} onPick={pick} /> : <EmptyState title="맞는 종류가 없습니다" />}
      </aside>

      {/* 좁은 화면에서는 검색창이 위, 종류 목록이 아래다. 고르거나 찾으면 결과만 남는다. */}
      <section className={`order-first flex min-h-0 min-w-0 flex-col md:order-none md:h-full md:flex-1 ${open ? "flex-1" : "shrink-0"}`}>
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
              {secrets ? null : <span className="text-xs text-ink-3">
                {url.at ? "과거 시점을 보는 중이어도 여기는 최근에 읽은 목록을 보여 줍니다. " : ""}
                {listed !== null ? `${formatRelative(listed, now)} 읽음, 10분마다 갱신` : "약 10분마다 갱신"}
              </span>}
            </div>
          )}
          {kind?.truncated ? <p className="text-sm font-semibold text-st-degraded">리소스가 너무 많아 앞부분만 읽었습니다.</p> : null}
        </div>
        <div className={`min-h-0 flex-1 overflow-auto md:block ${open ? "" : "hidden"}`}>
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
            <Summary groups={overview} onPick={pick} />
          )}
        </div>
      </section>
    </div>
  );
}

