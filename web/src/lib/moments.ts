import type { Change, KubeEvent, ResourceRef } from "../api/types";
import { isProblem } from "./status";
import { parseTime } from "./time";

/** 시간 막대에서 고른 구간 (epoch ms). */
export interface Clip {
  from: number;
  to: number;
}

/**
 * 구간에서 일어난 일 하나.
 * warn = 경고 이벤트, bad = 나쁜 상태로 바뀜, recovered = 나쁜 상태에서 벗어남, other = 그 밖의 생성·삭제·상태 변화
 */
export type MomentType = "warn" | "bad" | "recovered" | "other";

export interface Moment {
  key: string;
  type: MomentType;
  ts: number;
  /** 이 일이 반영된 첫 시각 (초 단위로 올림). 커서를 여기에 두면 화면에 이 일이 들어 있다. */
  step: number;
  resource: ResourceRef;
  event?: KubeEvent;
  change?: Change;
}

const ceilSecond = (ms: number) => Math.ceil(ms / 1000) * 1000;

export function changeType(c: Change): MomentType {
  const wasBad = c.prevStatus !== null && isProblem(c.prevStatus);
  // 배포 중 잠깐 생겼다 곧 회복한 전환은 나빠짐·회복으로 세지 않는다
  if (c.change === "Deleted" || c.transient) return "other";
  if (isProblem(c.status)) return c.status === c.prevStatus ? "other" : "bad";
  return wasBad ? "recovered" : "other";
}

/** 경고 이벤트와 상태 변화를 시간순(오래된 것부터)으로 섞는다. `all` 이 아니면 other 는 뺀다. */
export function buildMoments(events: readonly KubeEvent[], changes: readonly Change[], all: boolean): Moment[] {
  const out: Moment[] = [];
  for (const e of events) {
    const ts = parseTime(e.ts);
    if (ts === null || e.severity !== "WARN") continue;
    out.push({ key: `e:${e.id}`, type: "warn", ts, step: ceilSecond(ts), resource: e.object, event: e });
  }
  for (const c of changes) {
    const ts = parseTime(c.observedAt);
    if (ts === null) continue;
    const type = changeType(c);
    if (type === "other" && !all) continue;
    out.push({ key: `c:${c.id}`, type, ts, step: ceilSecond(ts), resource: c.resource, change: c });
  }
  return out.sort((a, b) => a.ts - b.ts || a.key.localeCompare(b.key));
}

/** 재생이 멈춰 설 시각들: 일이 있었던 시각을 겹치지 않게, 구간 안에서만. */
export function momentSteps(moments: readonly Moment[], clip: Clip): number[] {
  const steps = new Set<number>();
  for (const m of moments) if (m.step >= clip.from && m.step <= clip.to) steps.add(m.step);
  return [...steps].sort((a, b) => a - b);
}

/** 커서 다음에 설 시각. 더 없으면 null. */
export function nextStep(steps: readonly number[], cursor: number): number | null {
  return steps.find((s) => s > cursor) ?? null;
}

export function prevStep(steps: readonly number[], cursor: number): number | null {
  let best: number | null = null;
  for (const s of steps) if (s < cursor) best = s;
  return best;
}

/** 리소스별 경고 이벤트 건수. 상태로는 드러나지 않는 경고를 그래프에 표시하는 데 쓴다. */
export function warningsByUid(moments: readonly Moment[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of moments) if (m.type === "warn") out.set(m.resource.uid, (out.get(m.resource.uid) ?? 0) + 1);
  return out;
}

/** 시점 하나만 골랐을 때 "그 무렵" 으로 볼 구간: 앞뒤로 막대 두 칸, 적어도 1분. */
export function aroundTime(at: number, stepMs: number, now: number): Clip {
  const half = Math.max(60_000, stepMs * 2);
  return { from: at - half, to: Math.min(now, at + half) };
}

/** "<시작>~<끝>" 을 구간으로. 형식이 틀리거나 뒤집혔으면 null. */
export function parseClip(raw: string | null): Clip | null {
  if (!raw) return null;
  const parts = raw.split("~");
  if (parts.length !== 2) return null;
  const from = parseTime(parts[0]);
  const to = parseTime(parts[1]);
  return from === null || to === null || to <= from ? null : { from, to };
}
