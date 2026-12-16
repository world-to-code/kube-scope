import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { targetFixesQuery } from "../../api/queries";
import { ChevronRightIcon } from "../../components/icons";
import { StateBadge } from "./FixesPage";

/** 리소스 상세 머리의 한 줄: 이 리소스를 대상으로 한 챗봇 수정안. 없거나 볼 수 없으면 아무것도 그리지 않는다. */
export function TargetFixes({ kind, namespace, name }: { kind: string; namespace: string; name: string }) {
  const query = useQuery(targetFixesQuery(kind, namespace, name));
  const items = query.data?.items ?? [];
  if (items.length === 0) return null;
  const [first, ...rest] = items;
  if (!first) return null;
  return (
    <div aria-label="이 리소스의 수정안" className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-line bg-raised px-3 py-1.5 text-sm">
      <span className="font-bold text-ink">수정안</span>
      <StateBadge fix={first} />
      <Link to={`/fixes/${encodeURIComponent(first.id)}`} className="inline-flex min-w-0 items-center gap-1 font-semibold text-accent hover:underline">
        <span className="truncate">{first.title || `수정안 ${first.id.slice(0, 8)}`}</span>
        <ChevronRightIcon width={13} height={13} />
      </Link>
      {rest.length > 0 ? (
        <Link to={{ pathname: "/fixes", search: `?all=1&namespace=${encodeURIComponent(namespace)}` }} className="ml-auto text-xs font-bold text-ink-2 hover:text-ink">
          외 {rest.length}개
        </Link>
      ) : null}
    </div>
  );
}
