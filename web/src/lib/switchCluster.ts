import { setCluster } from "./cluster";

/**
 * 보는 클러스터를 바꾸고 개요에서 다시 시작한다. 화면마다 앞의 값을 잠깐 보여 주므로(keepPreviousData)
 * 캐시만 비우면 앞 클러스터의 내용이 섞여 보일 수 있다. 다시 읽어 깨끗하게 시작한다.
 */
export function switchCluster(id: string, search = ""): void {
  setCluster(id);
  window.location.assign(import.meta.env.BASE_URL + search);
}
