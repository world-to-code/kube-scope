import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { accessDirectoryQuery, rbacQuery, rbacUsageQuery } from "../../api/queries";
import type { RbacSubject, RbacUsage } from "../../api/types";
import { useNow } from "../../lib/clock";
import { formatRelative, parseTime } from "../../lib/time";
import { WarnIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonRows, Toggle } from "../../components/States";
import { namespaceLabel } from "../../lib/kinds";
import { useUrlState } from "../../lib/params";
import { matches, rbacRows, RISK_TEXT, ruleText, sortRows, SUBJECT_TEXT, subjectText, type RbacRow } from "../../lib/rbac";

const MAX = 300;
const GRID = "grid grid-cols-[minmax(220px,1.4fr)_minmax(160px,1fr)_minmax(120px,0.6fr)_minmax(200px,1.2fr)] items-start gap-x-4 px-5";

/** 감사 기록의 열쇠. ServiceAccount 는 네임스페이스가 비면 바인딩의 네임스페이스 */
function usageKey(s: RbacSubject, bindingNs: string): string | null {
  if (s.kind === "User") return `User:${s.name}`;
  if (s.kind === "ServiceAccount") return `ServiceAccount:${s.namespace || bindingNs}/${s.name}`;
  return null;
}

/** 강한 권한을 받은 대상이 마지막으로 바꾼 때. 그 기간에 없으면 "N일 동안 기록 없음" */
function LastUse({ usage, k }: { usage: RbacUsage; k: string }) {
  const now = useNow();
  const at = usage.last[k];
  if (at) {
    const t = parseTime(at);
    return <span className="ml-2 whitespace-nowrap text-xs text-ink-3">{`마지막 변경 ${t === null ? at : formatRelative(t, now)}`}</span>;
  }
  return (
    <span title="이 기간에 바꾸거나 Secret 을 읽은 기록이 없습니다. 거둘 수 있는지 살펴보세요." className="ml-2 inline-flex h-5 items-center whitespace-nowrap rounded-full border border-line-strong px-1.5 text-xs font-semibold text-ink-2">
      {`${usage.days}일 동안 기록 없음`}
    </span>
  );
}

function Row({ row, dir, usage }: { row: RbacRow; dir: Parameters<typeof subjectText>[1]; usage?: RbacUsage }) {
  const [open, setOpen] = useState(false);
  const { binding: b, role } = row;
  return (
    <li className="border-b border-line">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${GRID} w-full py-2.5 text-left hover:bg-raised`}>
        <span className="flex min-w-0 flex-col gap-0.5">
          {b.subjects.length === 0 ? <span className="text-sm text-ink-3">받는 대상 없음</span> : null}
          {b.subjects.map((s, i) => (
            <span key={i} className="min-w-0 text-sm break-all text-ink">
              <span className="mr-1.5 text-xs text-ink-3">{SUBJECT_TEXT[s.kind] ?? s.kind}</span>
              {subjectText(s, dir)}
              {usage?.collected && row.risks.length > 0 && usageKey(s, b.namespace) ? <LastUse usage={usage} k={usageKey(s, b.namespace) ?? ""} /> : null}
            </span>
          ))}
        </span>
        <span className="min-w-0 text-sm break-all text-ink">
          <span className="mr-1.5 text-xs text-ink-3">{b.roleKind}</span>
          {b.roleName}
          <span className="block text-xs text-ink-3">{`${b.kind === "ClusterRoleBinding" ? "CRB" : "RB"} ${b.name}`}</span>
          {role ? null : <span className="block text-xs text-ink-3">역할이 없어 아무 권한도 주지 않습니다</span>}
        </span>
        <span className="text-sm text-ink-2">{b.kind === "ClusterRoleBinding" ? "클러스터 전체" : namespaceLabel(b.namespace)}</span>
        <span className="flex flex-wrap gap-1">
          {row.risks.map((r) => (
            <span key={r.code} title={RISK_TEXT[r.code][1]} className={`inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-semibold ${r.named ? "border border-line-strong text-ink-2" : "bg-st-degraded-soft text-st-degraded"}`}>
              {r.named ? null : <WarnIcon width={12} height={12} />}
              {RISK_TEXT[r.code][0]}
              {r.named ? " (이름 한정)" : ""}
            </span>
          ))}
        </span>
      </button>
      {open ? (
        <div className="unfold flex flex-col gap-1 bg-raised px-5 py-3 text-sm text-ink-2">
          <p>
            바인딩 <span className="font-semibold text-ink">{b.kind} {b.namespace ? `${b.namespace}/` : ""}{b.name}</span>
            {role?.aggregated ? " · 다른 역할을 모아 만든 역할입니다" : ""}
          </p>
          {role && role.rules.length === 0 ? <p>규칙이 없습니다.</p> : null}
          <ul className="flex flex-col gap-0.5 font-mono text-xs break-all">
            {role?.rules.map((r, i) => (
              <li key={i}>{ruleText(r)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

/** 누가 어떤 역할을 받았나. 최고 관리자만 본다 (서버가 다시 확인한다). */
export function RbacView() {
  const [url] = useUrlState();
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const query = useQuery(rbacQuery(url.namespace, url.at));
  const dir = useQuery({ ...accessDirectoryQuery(), throwOnError: false }).data;
  const usage = useQuery({ ...rbacUsageQuery(), enabled: !url.at, throwOnError: false }).data;
  const data = query.data;
  const rows = useMemo(() => (data ? sortRows(rbacRows(data)) : []), [data]);
  if (query.isPending) return <SkeletonRows rows={8} height={48} />;
  if (!data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!data.collected) return <EmptyState title="RBAC이 아직 수집되지 않았습니다" hint="에이전트가 역할과 바인딩을 읽을 수 있어야 합니다." />;
  const risky = rows.filter((r) => r.risks.length > 0);
  const shown = (all ? rows : risky).filter((r) => matches(r, q, dir));
  return (
    <div className="min-w-[860px]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3">
        <input
          type="search"
          aria-label="RBAC 찾기"
          placeholder="받는 대상, 역할, 바인딩 이름으로 찾기"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="h-9 w-80 rounded-md border border-line-strong bg-surface px-3 text-sm text-ink placeholder:text-ink-3"
        />
        <Toggle checked={all} onChange={setAll} title="끄면 강한 권한을 주는 바인딩만 봅니다">
          전체 보기
        </Toggle>
        <span className="tnum text-sm text-ink-2">{`바인딩 ${rows.length}개 가운데 강한 권한 ${risky.length}개`}</span>
      </div>
      <details className="border-b border-line px-5 py-2.5 text-xs text-ink-3">
        <summary className="cursor-pointer font-semibold text-ink-2">다루지 않는 것</summary>
        <ul className="mt-1.5 flex list-disc flex-col gap-0.5 pl-4">
          <li>정해 둔 강한 권한만 찾고, 어드미션 정책이 막는 것은 반영하지 않습니다.</li>
          <li>Secret처럼 민감한 리소스는 이름을 수집하지 않아 개수만 나옵니다.</li>
          <li>사용자와 그룹은 쿠버네티스에 목록이 없어 이름만 보입니다.</li>
          <li>마지막 변경은 API 서버 감사 기록으로 셉니다. 바꾸는 요청과 Secret 읽기만 남아 다른 읽기는 세지 않고, 그룹은 따지지 않습니다.</li>
          <li>에이전트가 수집하지 않는 네임스페이스(kube-public, kube-node-lease 등)의 바인딩은 나오지 않습니다.</li>
        </ul>
      </details>
      <div className={`${GRID} sticky top-0 z-10 h-10 !items-center border-b border-line-strong bg-raised text-xs font-semibold text-ink-2`}>
        <span>받는 대상</span>
        <span>역할</span>
        <span>범위</span>
        <span>강한 권한</span>
      </div>
      {shown.length === 0 ? <EmptyState title="맞는 바인딩이 없습니다" hint={all ? "찾는 말을 바꿔 보세요." : "전체 보기를 켜면 나머지도 봅니다."} /> : null}
      <ul aria-label="RBAC 바인딩">
        {shown.slice(0, MAX).map((r) => (
          <Row key={r.binding.uid} row={r} dir={dir} usage={usage} />
        ))}
      </ul>
      {shown.length > MAX ? <p className="px-5 py-3 text-sm text-ink-3">{`${shown.length - MAX}개가 더 있습니다. 찾는 말로 좁혀 보세요.`}</p> : null}
    </div>
  );
}
