import { useMemo } from "react";
import { Link } from "react-router";
import { useInfiniteQuery } from "@tanstack/react-query";
import { catalogObjectsQuery } from "../../api/queries";
import type { CatalogKind, CatalogObject } from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { browseCell, detailedKind, groupName, kindKey } from "../../lib/browse";
import { useNow } from "../../lib/clock";
import { namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { formatAge } from "../../lib/resourceTable";
import { formatFull, parseTime } from "../../lib/time";

const num = (n: number) => n.toLocaleString("ko-KR");
const TONE = { good: "text-st-healthy", warn: "font-bold text-st-degraded" } as const;

/** 커서로 나눠 받는 목록. kind 가 없으면 모든 종류에서 찾은 결과다. */
export function Objects({ kind, kinds, q, onPick }: { kind: CatalogKind | null; kinds: ReadonlyMap<string, CatalogKind>; q: string; onPick: (k: CatalogKind) => void }) {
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
