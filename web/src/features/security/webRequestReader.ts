import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { resourceDetailQuery } from "../../api/queries";
import type { ResourceRef } from "../../api/types";
import { webRequests, type WebRequest } from "../../lib/accessLog";
import { containerNames } from "../../lib/containers";
import { useLiveValues } from "../../lib/useLiveValues";

/** 파드 로그에서 찾은 웹 요청: 어느 컨테이너의 접근 로그에서, 최근 줄만 읽었는지. */
export interface WebFound {
  items: WebRequest[];
  container: string;
  truncated: boolean;
}

const SIDECARS: ReadonlySet<string> = new Set(["istio-proxy", "linkerd-proxy"]);

/**
 * 웹 요청 읽기 (격리 경과·재연 보안 장면이 함께 쓴다): 파드 로그(쿠버네티스 API, 내 권한)에서 웹 서버 접근 로그 줄을 찾는다.
 * 네트워크 플러그인 없이 된다. 로그 읽기는 감사 기록에 남으므로 사람이 누를 때만 읽는다 (read).
 * istio-proxy 는 Istio 연동을 켰을 때만, linkerd-proxy 는 있으면 먼저 읽는다: 앱이 접근 로그를 안 남겨도 프록시에는 있다.
 * 지금 있는 파드만 읽을 수 있다 (alive).
 */
export function useWebRequestReader(pod: ResourceRef, alive: boolean, istio: boolean) {
  const live = useLiveValues();
  const detail = useQuery({ ...resourceDetailQuery(pod.uid, null), enabled: live && alive });
  const all = detail.data ? containerNames(detail.data.resource.kind, detail.data.resource.detail) : [];
  const proxies = all.filter((c) => c === "linkerd-proxy" || (istio && c === "istio-proxy"));
  const containers = [...proxies, ...all.filter((c) => !SIDECARS.has(c))];
  const read = async (from: number, to: number): Promise<WebFound> => {
    let best: WebFound = { items: [], container: "", truncated: false };
    for (const container of containers) {
      const logs = await api.podLogs({ namespace: pod.namespace, name: pod.name, uid: pod.uid, container, previous: false, lines: 2000 }, new AbortController().signal);
      const items = webRequests(logs.text, from, to);
      if (items.length > best.items.length) best = { items, container, truncated: logs.truncated };
    }
    return best;
  };
  return { usable: live && alive, containers, read };
}
