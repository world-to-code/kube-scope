import { useQuery } from "@tanstack/react-query";
import { accessMeQuery, meQuery } from "../api/queries";

/** 값 보기를 쓸 수 있는 설치인지. 볼 수 있는지는 누를 때 서버가 정한다. */
export function useLiveValues(): boolean {
  const me = useQuery(meQuery());
  const access = useQuery({ ...accessMeQuery(), enabled: Boolean(me.data?.user) });
  return access.data?.live === true;
}
