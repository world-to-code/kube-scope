import { useQuery } from "@tanstack/react-query";
import { ApiError, api } from "../../api/client";
import { usageStat, type UsageStat } from "../../lib/manifestAdvice";

const WEEK = 7 * 24 * 60;
const TWO_DAYS = 48 * 60;

/** 고치는 워크로드 Pod 들의 사용량 요약. Prometheus 가 없으면 7일을 받지 않으므로 이틀로 다시 묻는다. */
export function useAdviceUsage(uid: string | undefined): UsageStat | null | undefined {
  const q = useQuery({
    queryKey: ["advice-usage", uid],
    enabled: !!uid,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const id = uid ?? "";
      try {
        return await api.resourceUsage(id, WEEK, undefined, signal);
      } catch (e) {
        if (e instanceof ApiError && e.status === 400) return api.resourceUsage(id, TWO_DAYS, undefined, signal);
        throw e;
      }
    },
  });
  // 받는 중이거나 못 읽으면 undefined (안내를 띄우지 않는다), 받았는데 하루가 안 되면 null
  return q.data === undefined ? undefined : usageStat(q.data);
}

