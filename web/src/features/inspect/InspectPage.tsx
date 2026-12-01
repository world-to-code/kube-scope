import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { resourceDetailQuery } from "../../api/queries";
import type { ResourceRef } from "../../api/types";
import { KindBadge } from "../../components/KindBadge";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { StatusPill } from "../../components/StatusIcon";
import { containerNames } from "../../lib/containers";
import { namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { groupOfKind } from "../../lib/resourceTable";
import { useLiveValues } from "../../lib/useLiveValues";
import { PodLogsView } from "../explorer/PodLogs";
import { DescribeView } from "./DescribeView";

const TAB = "inline-flex h-10 items-center border-b-2 px-3 text-sm font-bold";

/** 리소스 하나를 전체 너비로 본다: 정보(describe)와 로그. */
export default function InspectPage() {
  const { uid = "" } = useParams();
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const live = useLiveValues();
  const query = useQuery({ ...resourceDetailQuery(uid, url.at), enabled: uid !== "" });
  const data = query.data;

  if (!data) return query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : <SkeletonRows rows={10} />;
  const r = data.resource;
  const containers = containerNames(r.kind, r.detail);
  const hasLogs = live && !r.deleted && containers.length > 0;
  const logs = hasLogs && sp.get("view") === "logs";
  const show = (view: "describe" | "logs") =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      if (view === "logs") next.set("view", view);
      else next.delete("view");
      return next;
    });
  const onSelect = (next: ResourceRef) => void navigate({ pathname: `/inspect/${encodeURIComponent(next.uid)}`, search: carrySearch(url) });
  const group = groupOfKind(r.kind);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <header className="shrink-0 border-b border-line px-4 pt-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <KindBadge kind={r.kind} />
          <h2 className="display min-w-0 text-xl break-all text-ink">{r.name}</h2>
          <StatusPill status={r.status} reason={r.reason} />
          <span className="text-sm text-ink-3">
            {namespaceLabel(r.namespace)}
            {r.deleted ? ", 삭제됨" : ""}
          </span>
          {group ? (
            <Link to={{ pathname: `/resources/${group.key}`, search: carrySearch(url, { kinds: [r.kind], uid: r.uid }) }} className="ml-auto text-sm font-bold text-accent hover:underline">
              목록에서 보기
            </Link>
          ) : null}
        </div>
        <nav aria-label="보기" className="mt-1 -mb-px flex gap-1">
          {(["describe", "logs"] as const).filter((v) => v === "describe" || hasLogs).map((v) => {
            const on = (v === "logs") === logs;
            return (
              <button key={v} type="button" aria-current={on ? "page" : undefined} onClick={() => show(v)} className={`${TAB} ${on ? "border-accent text-ink" : "border-transparent text-ink-3 hover:text-ink"}`}>
                {v === "describe" ? "정보 (describe)" : "로그"}
              </button>
            );
          })}
        </nav>
      </header>
      {logs ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3 sm:px-6">
          {url.at ? <p className="mb-2 text-sm text-ink-2">과거 시점을 보는 중이지만, 로그는 지금 남아 있는 것을 읽습니다.</p> : null}
          <PodLogsView key={r.uid} pod={r} containers={containers} wide />
        </div>
      ) : r.detail === null || r.detail === undefined ? (
        <EmptyState title="수집한 정보가 없습니다" hint="다음에 바뀔 때 수집됩니다." />
      ) : (
        <DescribeView data={data} onSelect={onSelect} />
      )}
    </div>
  );
}
