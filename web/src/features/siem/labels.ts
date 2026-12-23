import type { SIEMAlert, SIEMSeverity } from "../../api/types";

export const SEVERITY_TEXT: Record<SIEMSeverity, string> = {
  info: "정보",
  low: "낮음",
  medium: "보통",
  high: "높음",
  critical: "심각",
};
export const SEVERITY_TONE: Record<SIEMSeverity, string> = {
  info: "bg-st-unknown-soft text-ink-2",
  low: "bg-st-unknown-soft text-ink",
  medium: "bg-st-degraded-soft text-st-degraded",
  high: "bg-st-error-soft text-st-error",
  critical: "bg-st-error text-surface",
};
export const STATUS_TEXT: Record<SIEMAlert["status"], string> = {
  open: "열림",
  ack: "확인함",
  closed: "닫음",
};
export const SOURCE_TEXT: Record<string, string> = {
  kubescope: "KubeScope",
  "k8s-audit": "API 서버 감사",
  "k8s-event": "쿠버네티스 이벤트",
};
export const CATEGORY_TEXT: Record<string, string> = {
  auth: "로그인",
  access: "권한",
  read: "민감한 읽기",
  change: "바꿈",
  exec: "터미널·셸",
  runtime: "런타임",
};
export const OUTCOME_TEXT: Record<string, string> = {
  allowed: "허용",
  denied: "거부",
  failed: "실패",
};
export const ACTOR_KIND_TEXT: Record<string, string> = {
  user: "사람",
  serviceaccount: "서비스 계정",
  system: "시스템",
  chatbot: "챗봇",
};
