import { useQuery } from "@tanstack/react-query";
import { meQuery } from "../api/queries";
import { useCluster } from "./cluster";

/** 챗봇 수정안을 물어도 되는가: 로그인했고(데모는 늘) 이 KubeScope 의 클러스터를 볼 때. 다른 클러스터의 수정안은 없다. */
export function useFixesVisible(): boolean {
  const signedIn = Boolean(useQuery(meQuery()).data?.user) || import.meta.env.MODE === "demo";
  const cluster = useCluster();
  return signedIn && cluster === "";
}
