import type { Status } from "../api/types";

// Tailwind 가 클래스를 찾을 수 있게 전부 풀어 쓴다.
export const STATUS_TEXT: Record<Status, string> = {
  error: "text-st-error",
  degraded: "text-st-degraded",
  pending: "text-st-pending",
  terminating: "text-st-terminating",
  healthy: "text-st-healthy",
  unknown: "text-st-unknown",
};
export const STATUS_SOFT_BG: Record<Status, string> = {
  error: "bg-st-error-soft",
  degraded: "bg-st-degraded-soft",
  pending: "bg-st-pending-soft",
  terminating: "bg-st-terminating-soft",
  healthy: "bg-st-healthy-soft",
  unknown: "bg-st-unknown-soft",
};
export const STATUS_BG: Record<Status, string> = {
  error: "bg-st-error",
  degraded: "bg-st-degraded",
  pending: "bg-st-pending",
  terminating: "bg-st-terminating",
  healthy: "bg-st-healthy",
  unknown: "bg-st-unknown",
};
export const STATUS_BORDER: Record<Status, string> = {
  error: "border-st-error",
  degraded: "border-st-degraded",
  pending: "border-st-pending",
  terminating: "border-st-terminating",
  healthy: "border-st-healthy",
  unknown: "border-st-unknown",
};
