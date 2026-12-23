import type { ReactNode } from "react";
import type { AuditEntry } from "../../api/types";
import { actorLabel, changeText, reasonText } from "../../lib/audit";
import { formatFull, parseTime } from "../../lib/time";

export function When({ at }: { at: string }) {
  const t = parseTime(at);
  return (
    <span className="tnum whitespace-nowrap text-ink-2">
      {t === null ? at : formatFull(t)}
    </span>
  );
}

export function Badge({
  bad,
  plain = false,
  children,
}: {
  bad: boolean;
  plain?: boolean;
  children: ReactNode;
}) {
  const tone = plain
    ? "bg-st-unknown-soft text-ink-2"
    : bad
      ? "bg-st-error-soft text-st-error"
      : "bg-st-healthy-soft text-st-healthy";
  return (
    <span
      className={`inline-block rounded-full px-2 py-px text-xs font-bold whitespace-nowrap ${tone}`}
    >
      {children}
    </span>
  );
}

export function Outcome({ e }: { e: AuditEntry }) {
  const phase = changeText(e) === null ? "" : String(e.detail.phase);
  const text =
    { started: "시작함", done: "마침", failed: "실패", unknown: "결과 모름" }[
      phase
    ] ?? (e.outcome === "denied" ? `거부됨 · ${reasonText(e.reason)}` : "성공");
  return (
    <Badge
      bad={e.outcome === "denied" || phase === "failed" || phase === "unknown"}
    >
      {text}
    </Badge>
  );
}

/** 질문 토큰으로 부른 도구면 그 질문 번호. */
function questionOf(login: string | undefined): number | null {
  const m = /^chatbot:question\/(\d+)$/.exec(login ?? "");
  return m ? Number(m[1]) : null;
}

export function Who({
  e,
}: {
  e: Pick<AuditEntry, "actor" | "actorId" | "actorLogin" | "actorNow">;
}) {
  const q = questionOf(e.actorLogin);
  if (q !== null) {
    return (
      <span>
        <span className="block font-semibold text-ink">{`챗봇 · 질문 #${q}`}</span>
        <span className="block text-xs text-ink-3">{`${e.actorNow || e.actor} 의 권한으로`}</span>
      </span>
    );
  }
  return <span className="font-semibold text-ink">{actorLabel(e)}</span>;
}

