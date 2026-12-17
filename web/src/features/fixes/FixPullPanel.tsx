import { useQuery } from "@tanstack/react-query";
import { fixPullQuery } from "../../api/queries";
import type { PullStatus } from "../../api/types";
import { ErrorState, SkeletonRows } from "../../components/States";
import { useNow } from "../../lib/clock";
import { formatFull, formatRelative, parseTime } from "../../lib/time";

const PR_STATE: Record<PullStatus["state"], { label: string; tone: string }> = {
  open: { label: "열림", tone: "bg-st-healthy-soft text-st-healthy" },
  merged: { label: "병합됨", tone: "bg-accent-soft text-accent" },
  closed: { label: "닫힘", tone: "bg-raised text-ink-2" },
};

const REVIEW: Record<string, { label: string; tone: string }> = {
  APPROVED: { label: "승인", tone: "text-st-healthy" },
  CHANGES_REQUESTED: { label: "수정 요청", tone: "text-st-error" },
  COMMENTED: { label: "의견", tone: "text-ink-2" },
  DISMISSED: { label: "철회", tone: "text-ink-3" },
};

/** 검사 하나의 결과: 끝나지 않았으면 진행 상태, 끝났으면 결론. */
function checkLabel(c: PullStatus["checks"][number]): { label: string; tone: string } {
  if (c.status !== "completed") return { label: c.status === "queued" ? "대기" : "진행 중", tone: "text-st-degraded" };
  switch (c.conclusion) {
    case "success":
      return { label: "통과", tone: "text-st-healthy" };
    case "skipped":
    case "neutral":
      return { label: "건너뜀", tone: "text-ink-3" };
    case "cancelled":
      return { label: "취소", tone: "text-ink-3" };
    default:
      return { label: "실패", tone: "text-st-error" };
  }
}

const REASON: Record<string, string> = {
  no_pr: "아직 PR 이 없습니다. 수정안에서 [PR 올리기] 를 누르면 생깁니다.",
  not_linked: "GitHub App 을 연결하지 않아 PR 상태를 읽을 수 없습니다. 최고 관리자가 메뉴의 연결 → 저장소(GitHub) 에서 앱을 연결하면 리뷰와 검사가 보입니다.",
  unreadable: "연결한 GitHub App 이 이 저장소를 읽지 못합니다. 앱이 이 저장소에 설치돼 있는지 확인하세요.",
};

/** 수정안 PR 의 지금 상태: 열림·병합, 리뷰한 사람마다 마지막 판정, head 커밋의 검사. */
export function FixPullPanel({ id, compact = false }: { id: string; compact?: boolean }) {
  const now = useNow();
  const query = useQuery(fixPullQuery(id));
  if (query.isPending) return <SkeletonRows rows={3} />;
  if (query.isError) return <ErrorState error={query.error} compact onRetry={() => void query.refetch()} />;
  const p = query.data.pull;
  if (!p) return <p className="text-sm text-ink-3">{REASON[query.data.reason ?? "unreadable"]}</p>;
  const state = PR_STATE[p.state];
  const merged = parseTime(p.mergedAt);
  const passed = p.checks.filter((c) => checkLabel(c).label === "통과").length;
  const failed = p.checks.filter((c) => checkLabel(c).label === "실패").length;
  return (
    <div className={`flex flex-col ${compact ? "gap-3" : "gap-5"}`}>
      <section aria-label="PR 상태" className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex h-6 items-center rounded px-2 text-xs font-bold ${state.tone}`}>{p.draft && p.state === "open" ? "초안" : state.label}</span>
          <a href={p.url} target="_blank" rel="noreferrer" className="font-bold text-ink hover:underline">
            {p.repo}#{p.number} {p.title}
          </a>
        </div>
        <p className="text-sm text-ink-2">
          {p.author ? `${p.author} 님이 올림` : "올린 사람 기록 없음"}
          {merged ? ` · ${p.mergedBy ? `${p.mergedBy} 님이 ` : ""}${formatRelative(merged, now)} 병합` : ""}
          <span className="text-ink-3" title={formatFull(parseTime(p.readAt) ?? now)}>
            {" "}
            · GitHub 에서 {formatRelative(parseTime(p.readAt) ?? now, now)} 읽음
          </span>
        </p>
      </section>

      <div className={compact ? "flex flex-col gap-3" : "grid gap-4 sm:grid-cols-2"}>
      <section aria-label="리뷰" className="flex flex-col gap-2">
        <h3 className="text-sm font-bold text-ink">리뷰</h3>
        {p.reviews.length === 0 ? (
          <p className="text-sm text-ink-3">아직 리뷰가 없습니다.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {p.reviews.map((r) => {
              const v = REVIEW[r.state] ?? { label: r.state, tone: "text-ink-2" };
              return (
                <li key={r.author} className="flex items-center gap-2 text-sm">
                  <span className="font-semibold text-ink">{r.author}</span>
                  <span className={`rounded bg-raised px-1.5 py-px text-xs font-bold ${v.tone}`}>{v.label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="검사" className="flex flex-col gap-2">
        <h3 className="text-sm font-bold text-ink">
          검사
          {p.checks.length > 0 ? (
            <span className={`ml-2 rounded px-1.5 py-px text-xs font-bold ${failed > 0 ? "bg-st-error-soft text-st-error" : passed === p.checks.length ? "bg-st-healthy-soft text-st-healthy" : "bg-raised text-ink-2"}`}>
              {failed > 0 ? `${failed}개 실패` : passed === p.checks.length ? "모두 통과" : `${p.checks.length}개 중 ${passed}개 통과`}
            </span>
          ) : null}
        </h3>
        {p.noChecks ? (
          <p className="text-sm text-ink-3">GitHub App 에 검사 읽기(Checks) 권한이 없어 검사 결과를 읽지 못했습니다. 접근 관리의 GitHub 연결에서 권한을 더하세요.</p>
        ) : p.checks.length === 0 ? (
          <p className="text-sm text-ink-3">이 PR 에 돌아간 검사가 없습니다.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {p.checks.map((c, i) => {
              const v = checkLabel(c);
              return (
                <li key={`${c.name}-${i}`} className="flex gap-2 text-sm">
                  <span className={`w-14 shrink-0 font-semibold ${v.tone}`}>{v.label}</span>
                  {c.url ? (
                    <a href={c.url} target="_blank" rel="noreferrer" className="text-ink hover:underline">
                      {c.name}
                    </a>
                  ) : (
                    <span className="text-ink">{c.name}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      </div>
    </div>
  );
}
