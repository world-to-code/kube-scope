import { useQuery } from "@tanstack/react-query";
import { accessMeQuery, meQuery } from "../api/queries";
import { useCluster } from "./cluster";

/**
 * 값 보기를 쓸 수 있는 설치인지. 볼 수 있는지는 누를 때 서버가 정한다.
 * live 는 이 KubeScope 가 설치된 클러스터에만 닿으므로, 다른 클러스터를 보고 있으면 쓰지 않는다.
 */
export function useLiveValues(): boolean {
  const me = useQuery(meQuery());
  const access = useQuery({ ...accessMeQuery(), enabled: Boolean(me.data?.user) });
  const cluster = useCluster();
  return access.data?.live === true && cluster === "";
}
