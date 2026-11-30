import { ApiError } from "../api/client";

/** 화면에 보여 줄 오류 문장. API 가 준 메시지를 그대로 쓴다. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "알 수 없는 오류가 발생했습니다.";
}
