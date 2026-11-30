import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { securityQuery } from "../../api/queries";
import type { ResourceRef } from "../../api/types";
import { namespaceParam } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { FindingList, CoverageTag } from "./parts";

/** 리소스 상세의 보안 묶음 (Pod). */
export function PodSecuritySection({ pod }: { pod: ResourceRef }) {
  const [url] = useUrlState();
  const query = useQuery(securityQuery(namespaceParam(pod.namespace), url.at));
  if (query.isPending) return <p className="text-sm text-ink-3">불러오는 중입니다.</p>;
  if (!query.data) return <p className="text-sm text-ink-3">보안 정보를 불러오지 못했습니다.</p>;
  const found = query.data.pods.find((p) => p.pod.uid === pod.uid);
  if (!found) return <p className="text-sm text-ink-3">실행 중인 Pod 만 보여 줍니다.</p>;
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1 text-sm">
        <dt className="text-ink-3">들어오는 통신</dt>
        <dd>
          <CoverageTag value={found.ingress} />
        </dd>
        <dt className="text-ink-3">나가는 통신</dt>
        <dd>
          <CoverageTag value={found.egress} />
        </dd>
        {found.policies.length > 0 ? (
          <>
            <dt className="self-start text-ink-3">적용되는 정책</dt>
            <dd className="min-w-0 break-words text-ink">{found.policies.map((p) => p.name).join(", ")}</dd>
          </>
        ) : null}
      </dl>
      {!found.settings ? (
        <p className="text-sm text-ink-3">이 시점에는 권한 설정이 수집되지 않았습니다.</p>
      ) : found.findings.length === 0 ? (
        <p className="text-sm text-ink-2">확인한 권한 설정 항목에서는 눈에 띄는 점이 없습니다.</p>
      ) : (
        <FindingList findings={found.findings} />
      )}
      {found.partial ? <p className="text-xs text-ink-3">컨테이너가 많아 일부만 확인했습니다.</p> : null}
      <Link to={{ pathname: "/security", search: carrySearch(url, { namespace: namespaceParam(pod.namespace) }) }} className="text-sm font-bold text-accent hover:underline">
        이 네임스페이스의 보안 보기
      </Link>
    </div>
  );
}
