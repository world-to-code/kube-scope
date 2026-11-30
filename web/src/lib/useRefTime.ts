import { useNow } from "./clock";
import { useUrlState } from "./params";

/** 상대 시간("3분 전")의 기준. 과거 시점을 보는 중이면 그 시점, 아니면 지금. */
export function useRefTime(): number {
  const [url] = useUrlState();
  const now = useNow();
  return url.atMs ?? now;
}
