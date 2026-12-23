/** HPA 의 수집한 설정·상태로 워크로드 상세에 붙일 한 줄을 만든다. 지금 측정값은 자주 바뀌어 수집하지 않으므로 조건으로 상태를 말한다. */
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");

const METRIC: Record<string, string> = { cpu: "CPU", memory: "메모리" };

export interface HpaSummary {
  range: string;
  replicas: string;
  goals: string;
  /** 사람이 볼 상태. 없으면 정상 */
  state: { text: string; warn: boolean } | null;
}

function goalOf(m: Obj): string {
  const t = obj(m.target);
  const name = METRIC[str(m.name)] ?? (str(m.name) || str(m.type));
  if (str(t.averageUtilization)) return `${name} 평균 ${str(t.averageUtilization)}%`;
  if (str(t.averageValue)) return `${name} Pod 평균 ${str(t.averageValue)}`;
  if (str(t.value)) return `${name} ${str(t.value)}`;
  return name;
}

function stateOf(conds: Obj[]): HpaSummary["state"] {
  const c = (type: string) => conds.find((x) => str(x.type) === type);
  const active = c("ScalingActive");
  if (active && str(active.status) === "False") {
    return str(active.reason) === "ScalingDisabled"
      ? { text: "대상이 0개라 쉬는 중", warn: false }
      : { text: `측정값을 못 읽어 크기를 바꾸지 못함 (${str(active.reason) || "이유 없음"})`, warn: true };
  }
  const able = c("AbleToScale");
  if (able && str(able.status) === "False") return { text: `크기를 바꿀 수 없음 (${str(able.reason) || "이유 없음"})`, warn: true };
  const limited = c("ScalingLimited");
  if (limited && str(limited.status) === "True") {
    if (str(limited.reason) === "TooManyReplicas") return { text: "최대 개수에 닿아 더 늘리지 못함", warn: true };
    if (str(limited.reason) === "TooFewReplicas") return { text: "최소 개수에 머묾", warn: false };
    return { text: `개수가 제한됨 (${str(limited.reason) || "이유 없음"})`, warn: false };
  }
  return null;
}

export function hpaSummary(detail: unknown): HpaSummary {
  const d = obj(detail);
  const spec = obj(d.spec);
  const status = obj(d.status);
  const cur = str(status.currentReplicas);
  const want = str(status.desiredReplicas);
  return {
    range: `${str(spec.minReplicas) || "1"}~${str(spec.maxReplicas) || "?"}개`,
    replicas: cur === "" ? "지금 개수 모름" : want !== "" && want !== cur ? `지금 ${cur}개 → ${want}개로 바꾸는 중` : `지금 ${cur}개`,
    goals: list(spec.metrics).map(goalOf).join(", ") || "목표 없음",
    state: stateOf(list(status.conditions)),
  };
}
