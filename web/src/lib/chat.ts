import type { ChannelMessage, Quarantine } from "../api/types";
import { repeatOf } from "./slackText";
import { parseTime } from "./time";

/** 채널 글을 화면에 놓는 규칙: 시각, 상태, 기다림, 그리고 한 사건으로 묶기. */

/** 챗봇이 가져가지 않은 질문을 "받지 못함" 으로 보는 시간. 서버(askPickup)와 같다. */
export const PICKUP_MS = 10 * 60_000;
/** 가져간 뒤 답이 이보다 늦으면 "늦어짐" 으로 본다 (조사는 몇 분 걸린다). */
export const ANSWER_MS = 15 * 60_000;
export const hhmm = (t: number) =>
  new Date(t).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

export function dayLabel(t: number, now: number): string {
  const d = new Date(t);
  const key = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  if (key(d) === key(new Date(now))) return "오늘";
  if (key(d) === key(new Date(now - 86_400_000))) return "어제";
  return d.toLocaleDateString("ko-KR", {
    year:
      d.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

/** 타임라인에서 글의 시각. 알림은 시작 시각, 나머지는 받은 때. */
export const when = (m: ChannelMessage) =>
  parseTime(m.kind === "alert" ? (m.startsAt ?? m.createdAt) : m.createdAt) ??
  0;

const SEVERITY_TEXT: Record<string, string> = {
  info: "정보",
  none: "정보",
  low: "낮음",
  error: "오류",
  page: "긴급",
};

const ENDED_BY: Record<string, string> = {
  target_gone: "알림의 대상이 지워져 끝냈습니다.",
  silent: "알림이 오래 다시 오지 않아 끝냈습니다.",
};

/** 해소를 받지 못해 서버가 끝낸 알림이면 그 까닭 */
export const endedBy = (m: ChannelMessage): string | undefined => ENDED_BY[m.labels?.ended_by ?? ""];

/**
 * 알림의 상태 표시: 글자, 배지 색, 왼쪽 띠 색.
 * Alertmanager 의 resolved 는 알림 조건이 멈췄다는 뜻(예: 5분 안 반복 시도가 그침)이지 사건이 끝났다는 뜻이 아니다.
 * 그 알림으로 격리된 파드가 아직 격리 중이면 조사가 남은 것이라 '해소됨'(초록) 대신 '알림 멈춤'으로 보인다.
 */
export function tone(
  m: ChannelMessage,
  open = false,
): { text: string; badge: string; hint?: string } {
  if (m.status === "resolved" && open)
    return {
      text: "알림 멈춤",
      badge: "bg-st-degraded-soft text-st-degraded",
      hint: "알림 조건은 멈췄지만 파드가 아직 격리 중입니다. 조사를 마치고 격리 파드를 지우면 끝납니다.",
    };
  if (m.status === "resolved")
    return {
      text: "해소됨",
      badge: "bg-st-healthy-soft text-st-healthy",
      hint: endedBy(m) ?? "알림 조건이 더는 맞지 않습니다.",
    };
  if (m.severity === "critical")
    return {
      text: "심각",
      badge: "bg-st-error-soft text-st-error",
    };
  if (m.severity === "warning")
    return {
      text: "경고",
      badge: "bg-st-degraded-soft text-st-degraded",
    };
  return {
    text: SEVERITY_TEXT[m.severity ?? ""] ?? (m.severity || "발생 중"),
    badge: "bg-st-unknown-soft text-st-unknown",
  };
}

// 챗봇(n8n)은 답 전에 "확인하고 있습니다." 같은 자리표시 글을 먼저 올리고, 답이 나오면 같은 글을 고친다.
// 아직 고쳐지지 않은 자리표시는 글로 보이지 않고, 질문 아래의 기다림 표시로 대신한다.
const PLACEHOLDER = /^(확인|조사)하고 있습니다/;
export const isPlaceholder = (m: ChannelMessage) =>
  m.kind === "answer" &&
  m.createdAt === m.updatedAt &&
  PLACEHOLDER.test(m.body || m.title);

/** 스레드의 마지막 질문이 답을 기다리는 중이면 그 질문 ID 와 안내 글. */
export function waitingFor(items: ChannelMessage[], now: number): Map<number, string> {
  const last = new Map<string, ChannelMessage>();
  const answered = new Map<string, number>();
  for (const m of items) {
    const t = m.thread || String(m.id);
    if (m.kind === "question" && (last.get(t)?.id ?? 0) < m.id) last.set(t, m);
    if (m.kind === "answer")
      answered.set(t, Math.max(answered.get(t) ?? 0, m.id));
  }
  const out = new Map<number, string>();
  for (const [t, q] of last) {
    if ((answered.get(t) ?? 0) > q.id) continue;
    const age = now - (parseTime(q.createdAt) ?? now);
    if (q.status === "asked" && age > PICKUP_MS)
      out.set(
        q.id,
        "챗봇이 이 질문을 받지 못했습니다. 챗봇 연결을 관리자에게 확인해 주세요.",
      );
    else if (age > ANSWER_MS)
      out.set(
        q.id,
        "답이 늦어지고 있습니다. 챗봇 쪽에서 실패했을 수 있습니다.",
      );
    else
      out.set(
        q.id,
        q.status === "taken"
          ? "답을 준비하고 있습니다"
          : "챗봇에게 보내는 중입니다",
      );
  }
  return out;
}

export type Jailed = ReadonlyMap<string, Quarantine>;

/** 알림이 가리키는 파드의 격리. */
export function jailOf(m: ChannelMessage, jailed: Jailed): Quarantine | undefined {
  const ns = m.labels?.namespace;
  const pod = m.labels?.pod;
  return ns && pod ? jailed.get(`${ns}/${pod}`) : undefined;
}

/** 챗봇의 수정안 진행 글이면 그 수정안 id. 버튼 값(act_fix_*)이나 꼬리의 "수정안 `id`" 에서 찾는다 (버튼은 끝나면 빠진다). */
export function fixIdOf(m: ChannelMessage): string | null {
  const a = m.actions?.find(
    (x) => x.id.startsWith("act_fix_") && /^[0-9a-f]{12}$/.test(x.value),
  );
  if (a) return a.value;
  const hit = /수정안 `?([0-9a-f]{12})`?/.exec(m.body ?? "");
  return hit?.[1] ?? null;
}


// ── 한 사건으로 묶기 ──

/** 챗봇의 알림 카드 하나와 그 사건에 딸린 글. */
export interface Incident {
  card: ChannelMessage;
  /** 스레드 답글: 조사 결과, 세부, 수정안 진행 */
  replies: ChannelMessage[];
  /** 이 카드를 부른 Alertmanager 알림 */
  alerts: ChannelMessage[];
  /** "같은 상황이 이어지고 있어 …" 글 */
  repeats: ChannelMessage[];
}

const ALERT_BEFORE = 5 * 60_000;
const ALERT_AFTER = 60 * 60_000;

/** 같은 알림이 같은 대상을 가리키나. 대상이 한쪽에만 적혀 있으면 네임스페이스까지만 본다. */
function sameAlert(a: ChannelMessage, b: ChannelMessage): boolean {
  const x = a.labels ?? {};
  const y = b.labels ?? {};
  if (!x.alertname || x.alertname !== y.alertname || x.namespace !== y.namespace) return false;
  return (["pod", "deployment", "service"] as const).every((k) => !x[k] || !y[k] || x[k] === y[k]);
}

/**
 * 흩어진 글을 사건마다 모은다. 채널에는 rest(사건 카드와 그 밖의 글)만 시간순으로 남는다.
 * 묶을 카드가 아직 불러온 범위에 없으면 그 글은 따로 보인다.
 */
export function groupIncidents(timeline: readonly ChannelMessage[]): { rest: ChannelMessage[]; incidents: Map<number, Incident> } {
  const cards = timeline.filter((m) => m.kind === "bot" && !m.parent && m.fingerprint && !repeatOf(m.body ?? ""));
  const all = new Map(cards.map((card) => [card.fingerprint ?? "", { card, replies: [], alerts: [], repeats: [] } as Incident]));
  const home = (m: ChannelMessage): ChannelMessage[] | null => {
    if (m.parent) return all.get(m.parent)?.replies ?? null;
    if (m.kind === "alert") {
      const start = when(m);
      const end = parseTime(m.createdAt) ?? start;
      const card = cards.find((c) => sameAlert(c, m) && when(c) >= start - ALERT_BEFORE && when(c) <= end + ALERT_AFTER);
      return all.get(card?.fingerprint ?? "")?.alerts ?? null;
    }
    if (m.kind === "bot" && repeatOf(m.body ?? "") && !m.actions?.length) {
      const card = cards.filter((c) => c.id < m.id && sameAlert(c, m)).pop();
      return all.get(card?.fingerprint ?? "")?.repeats ?? null;
    }
    return null;
  };
  const rest = timeline.filter((m) => {
    const list = home(m);
    list?.push(m);
    return list === null;
  });
  const incidents = new Map<number, Incident>();
  for (const i of all.values()) if (i.replies.length + i.alerts.length + i.repeats.length > 0) incidents.set(i.card.id, i);
  return { rest, incidents };
}

const TARGET_KEYS = ["deployment", "statefulset", "daemonset", "pod", "service", "job", "workload"];

/** 글의 라벨에서 조치가 닿는 곳: "shop/web". 모르면 빈 글 */
export function actionTarget(labels: Record<string, string> | null): string {
  if (!labels) return "";
  const name = TARGET_KEYS.map((k) => labels[k]).find(Boolean) ?? "";
  const ns = labels.namespace ?? "";
  return ns && name ? `${ns}/${name}` : name || ns;
}
