import type { CostPrice, CostReport } from "../../api/types";

const HOURS = 730;
const GIB = 1024 ** 3;

/** 쿠버네티스 수량으로: 0.8 → "800m", 2 → "2" */
export function coresQuantity(cores: number): string {
  const m = Math.round(cores * 1000);
  return m % 1000 === 0 ? String(m / 1000) : `${m}m`;
}

/** 쿠버네티스 수량으로: 4.5Gi, 512Mi (Mi 아래는 올림) */
export function memoryQuantity(bytes: number): string {
  const gi = bytes / GIB;
  if (gi >= 1) return `${Math.round(gi * 10) / 10}Gi`;
  return `${Math.max(1, Math.ceil(bytes / 1024 ** 2))}Mi`;
}

/** 추천 값으로 바꿀 때 달라지는 한 달 비용 (Pod 수만큼). 늘어나면 +, 줄면 − */
export function workloadDelta(w: CostReport["workloads"][number], rates: CostReport["rates"]): number {
  const perPod = (w.cpuWant - w.cpu) * rates.cpuHour + ((w.memoryWant - w.memory) / GIB) * rates.memoryGbHour;
  return perPod * HOURS * w.pods;
}

/**
 * 단가를 바꾸면 계산·저장소 비용이 어떻게 되는지. 네임스페이스별 CPU·메모리·저장소 금액을 지금 단가로 나눠
 * 쓰는 양을 되돌리고 새 단가를 곱한다. 노드 방식은 노드 한 대 월 비용의 비율만큼 CPU·메모리가 바뀐다고 본다.
 */
export function priceDelta(r: CostReport, next: Pick<CostPrice, "mode" | "cpuHour" | "memoryGbHour" | "storageGbMonth" | "nodeMonth">): number {
  const sum = (k: "cpu" | "memory" | "storage") => r.namespaces.reduce((a, n) => a + n[k], 0);
  const ratio = (a: number, b: number) => (b > 0 ? a / b : 1);
  const p = r.price;
  const cpu = next.mode === "node" ? ratio(next.nodeMonth, p.mode === "node" ? p.nodeMonth : 0) : ratio(next.cpuHour, r.rates.cpuHour);
  const memory = next.mode === "node" ? cpu : ratio(next.memoryGbHour, r.rates.memoryGbHour);
  const storage = ratio(next.storageGbMonth, r.rates.storageGbMonth);
  return sum("cpu") * (cpu - 1) + sum("memory") * (memory - 1) + sum("storage") * (storage - 1);
}

type Container = { name?: unknown; resources?: { requests?: Record<string, unknown>; limits?: unknown } };

/**
 * 읽은 워크로드에 추천 요청을 넣은 사본. 컨테이너가 하나일 때만 (추천은 Pod 하나 기준이라 여럿이면 나눌 수 없다).
 * 나눌 수 없거나 모양이 다르면 이유 글.
 */
export function withRequests(object: Record<string, unknown>, cpu: string, memory: string): object | string {
  const copy = structuredClone(object) as { spec?: { template?: { spec?: { containers?: Container[] } } } };
  const containers = copy.spec?.template?.spec?.containers;
  if (!Array.isArray(containers)) return "컨테이너를 찾지 못했습니다.";
  if (containers.length > 1) return `컨테이너가 ${containers.length}개라 나눌 수 없습니다. YAML 편집에서 컨테이너마다 고치세요.`;
  const [c] = containers;
  if (!c) return "컨테이너를 찾지 못했습니다.";
  c.resources = { ...(c.resources ?? {}), requests: { ...(c.resources?.requests ?? {}), cpu, memory } };
  return copy;
}

/** 추천이 기댄 사용량. days 는 며칠 최대인지 (24시간 p95 면 null) */
export interface Basis {
  days: number | null;
  /** 문장에 넣는 말: "최근 7일 최대 사용", "24시간 사용 p95" */
  used: string;
  /** 표 머리: "7일 최대 사용", "24시간 사용 (p95)" */
  head: string;
}

export function basisOf(r: { basis?: { kind: "peak" | "p95"; since?: string } | undefined }, now = Date.now()): Basis {
  const since = r.basis?.kind === "peak" && r.basis.since ? Date.parse(r.basis.since) : NaN;
  if (Number.isNaN(since)) return { days: null, used: "24시간 사용 p95", head: "24시간 사용 (p95)" };
  const days = Math.min(14, Math.max(1, Math.round((now - since) / 86_400_000)));
  return { days, used: `최근 ${days}일 최대 사용`, head: `${days}일 최대 사용` };
}
