import type { WorkloadChange } from "../api/types";

/** 작업마다 쓸 수 있는 종류. 서버의 권한 목록(access.Catalog)과 같고, 다르면 서버가 거부한다. */
export const CHANGE_KINDS: Record<WorkloadChange["action"], ReadonlySet<string>> = {
  restart: new Set(["Deployment", "StatefulSet", "DaemonSet"]),
  scale: new Set(["Deployment", "StatefulSet"]),
};

export const canChange = (kind: string) => CHANGE_KINDS.restart.has(kind);
