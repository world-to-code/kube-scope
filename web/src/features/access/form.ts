/** 권한 창들이 같이 쓰는 고르기 모양과 만료 값. */
import { MAX_CHANGE_MS } from "../../lib/policy";

const PILL =
  "inline-flex h-8 items-center rounded-full border px-3 text-xs font-bold";
export const pill = (on: boolean) =>
  `${PILL} ${on ? "border-ink bg-ink text-surface" : "border-line-strong bg-surface text-ink-2 hover:text-ink disabled:opacity-50"}`;

export const EXPIRY = [
  ["1시간", 3600_000],
  ["하루", 86_400_000],
  ["7일", 7 * 86_400_000],
  ["30일", MAX_CHANGE_MS],
] as const;

/** 내 시간대의 datetime-local 값. */
export function localTime(iso: string): string {
  if (!iso) return "";
  const at = new Date(iso);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}
