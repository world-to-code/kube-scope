import { useQuery } from "@tanstack/react-query";
import { channelsQuery } from "../../api/queries";
import type { BotState } from "../../api/types";

/** 챗봇 연결 상태. 모르면(옛 backend, 읽기 실패) null: 안내를 띄우지 않는다. */
export function useBot(): BotState | null {
  const list = useQuery(channelsQuery());
  return list.data?.bot ?? null;
}
