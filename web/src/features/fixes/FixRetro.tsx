import { Link } from "react-router";
import type { Fix } from "../../api/types";
import { InlineText } from "../../components/InlineText";
import { sourceLabel } from "./fixFlow";

/** 반영했는데 나아지지 않은 수정안의 원인 분석: 갈래, 설명, 지표 전후, 근거, 권하는 길과 다음 안. */
export function FixRetroBox({ fix }: { fix: Fix }) {
  const r = fix.retro;
  if (!r) return null;
  const open = fix.state === "not_improved";
  return (
    <section
      aria-label="원인 분석"
      className="flex flex-col gap-2.5 rounded-lg border border-st-degraded bg-surface px-4 py-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-bold text-ink">나아지지 않은 원인</h3>
        <span className="rounded-full border border-line px-2 py-0.5 text-xs font-semibold text-ink-2">
          {r.causeLabel || r.cause}
        </span>
      </div>
      <p className="text-sm text-ink"><InlineText text={r.summary} />
      </p>
      {r.before || r.after ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
          <dt className="text-ink-3">수정 전</dt>
          <dd className="tnum text-ink-2">{r.before || "—"}</dd>
          <dt className="text-ink-3">반영 뒤</dt>
          <dd className="tnum text-ink-2">{r.after || "—"}</dd>
        </dl>
      ) : null}
      {r.evidence.length ? (
        <ul className="flex flex-col gap-1 text-xs text-ink-2">
          {r.evidence.map((e, i) => (
            <li key={i}>
              <span className="font-semibold text-ink-3">{sourceLabel(e.source)}</span>{" "}
              <InlineText text={e.summary} />
            </li>
          ))}
        </ul>
      ) : null}
      {r.recommendLabel ? (
        <p className="text-sm text-ink">
          권하는 길: <b>{r.recommendLabel}</b>
          {r.nextHypothesis ? (
            <span className="text-ink-2"> · 다음 안: <InlineText text={r.nextHypothesis} /></span>
          ) : null}
        </p>
      ) : null}
      {open ? (
        <p className="text-xs text-ink-3">
          {r.canRework
            ? `[다시 고치기] 는 이 분석으로 새 수정안을 만들고 PR 을 올리기 전에 다시 묻습니다 (남은 횟수 ${r.reworkLeft}). [되돌리기] 는 반영한 변경을 되돌리는 PR 을 올립니다.`
            : "다시 고칠 안이 없거나 횟수를 다 썼습니다. 되돌릴지 정하고, 더 고치려면 사람이 조사해 주세요."}
        </p>
      ) : null}
    </section>
  );
}

/** 다시 고치기로 이어진 앞뒤 수정안 링크. 없으면 그리지 않는다. */
export function FixChain({ fix }: { fix: Fix }) {
  const prev = fix.previous ?? [];
  if (!prev.length && !fix.next) return null;
  const link = (id: string, text: string) => (
    <Link
      key={id}
      to={`/fixes/${encodeURIComponent(id)}`}
      className="font-mono text-xs font-bold text-accent hover:underline"
    >
      {text}
    </Link>
  );
  return (
    <ol
      aria-label="이어진 시도"
      className="flex flex-col gap-1 text-sm text-ink-2"
    >
      {prev.map((id, i) => (
        <li key={id}>
          {i + 1}번째 시도 · {link(id, id.slice(0, 8))}
        </li>
      ))}
      <li className="font-semibold text-ink">
        {prev.length + 1}번째 시도 · 이 수정안
      </li>
      {fix.next ? (
        <li>다시 고친 수정안 · {link(fix.next, fix.next.slice(0, 8))}</li>
      ) : null}
    </ol>
  );
}
