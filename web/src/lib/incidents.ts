// 장애 화면의 계산: 한 줄 결론, 걸린 시간, 재연 주소. 화면과 떼어 두어 따로 시험한다.
import type { Fix, GitCommit, Incident, IncidentFinding, IncidentWarning, KubeEvent } from "../api/types";
import { aroundWindow, formatElapsed, replaySearch, canReplay } from "./replay";
import { formatUsage } from "./usage";
import { parseTime } from "./time";

const MIN = 60_000;

const HOUR = 60 * MIN;
export const SPANS = [
  { key: "6h", ms: 6 * HOUR, label: "6시간" },
  { key: "24h", ms: 24 * HOUR, label: "24시간" },
  { key: "3d", ms: 72 * HOUR, label: "3일" },
  { key: "7d", ms: 168 * HOUR, label: "7일" },
] as const;
export const DEFAULT_SPAN = "24h";
/** 주소의 span 이 가리키는 구간 */
export const spanOf = (sp: URLSearchParams) => SPANS.find((s) => s.key === sp.get("span")) ?? SPANS[1];

// 상태 이유 → 무슨 일이었나
const REASON_TITLE: Record<string, string> = {
  Error: "오류로 종료 (Error)",
  Unschedulable: "배치할 노드가 없음 (Unschedulable)",
  Quarantined: "보안 탐지로 격리됨",
  OOMKilled: "메모리 한도를 넘어 강제 종료됨 (OOMKilled)",
  CrashLoopBackOff: "시작 직후 종료 반복 (CrashLoopBackOff)",
  CreateContainerConfigError: "컨테이너 설정 오류 (없는 ConfigMap·Secret 등)",
  InvalidImageName: "이미지 이름이 잘못됨",
  ImagePullBackOff: "이미지를 받지 못함 (ImagePullBackOff)",
  ErrImagePull: "이미지를 받지 못함 (ErrImagePull)",
  FailedScheduling: "배치할 노드가 없음 (FailedScheduling)",
  NodeNotReady: "노드가 준비되지 않음",
  NodeStatusUnknown: "노드가 응답하지 않음",
  PodFailed: "Pod 가 실패로 끝남",
  ProgressDeadlineExceeded: "배포가 제한 시간 안에 끝나지 않음",
  Restarted: "컨테이너가 예기치 않게 재시작됨",
  NoAvailableReplicas: "쓸 수 있는 Pod 이 하나도 없음",
  InsufficientReplicas: "준비된 Pod 수가 모자람",
  ContainersNotReady: "컨테이너가 오래 준비되지 않음 (readiness 실패)",
  Pending: "Pod 가 오래 시작되지 못함",
  Progressing: "배포가 오래 끝나지 않음",
  OutOfSync: "Git 과 다른 상태가 오래 이어짐",
  Degraded: "앱 상태가 나쁨",
};

// 경고 이벤트 → 무슨 일이었나. 상태 이유가 증상일 뿐일 때(오래 준비 안 됨 등) 원인을 더 잘 말한다.
const WARNING_TITLE: Record<string, string> = {
  FailedAttachVolume: "볼륨을 노드에 붙이지 못함 (FailedAttachVolume)",
  FailedMount: "볼륨을 마운트하지 못함 (FailedMount)",
  FailedScheduling: "배치할 노드가 없음 (FailedScheduling)",
  FailedCreatePodSandBox: "Pod 네트워크·샌드박스를 만들지 못함",
  Evicted: "노드 자원이 모자라 쫓겨남 (Evicted)",
  OOMKilling: "노드 메모리가 모자라 프로세스가 종료됨",
  FailedCreate: "Pod 를 만들지 못함 (쿼터·권한·정책 등)",
  Unhealthy: "상태 검사(probe)에 실패함",
  BackOff: "컨테이너가 다시 시작하기를 기다리는 중 (BackOff)",
  ProvisioningFailed: "볼륨을 만들지 못함 (ProvisioningFailed)",
};

// 이 이유들은 원인이 아니라 증상이다. 경고에 원인이 있으면 그것을 앞세운다.
const SYMPTOM = new Set(["ContainersNotReady", "Pending", "NoAvailableReplicas", "InsufficientReplicas", "Progressing", "OutOfSync", "Degraded", "PodFailed", "ProgressDeadlineExceeded"]);
// 경고 가운데 원인으로 앞세울 만한 것, 앞선 것이 먼저
const CAUSE_WARNINGS = ["FailedAttachVolume", "FailedMount", "FailedScheduling", "ProvisioningFailed", "Evicted", "OOMKilling", "FailedCreatePodSandBox", "FailedCreate", "Unhealthy"];

export function reasonTitle(reason: string): string {
  return REASON_TITLE[reason] ?? reason;
}

const PROBE_TITLE: Record<string, string> = {
  liveness: "liveness 검사에 실패해 kubelet 이 컨테이너를 다시 시작함",
  readiness: "readiness 검사에 실패해 서비스 트래픽에서 빠짐 (재시작은 안 함)",
  startup: "startup 검사에 실패함 (계속 실패하면 다시 시작)",
};

export function warningTitle(reason: string, probe?: string): string {
  if (reason === "Unhealthy" && probe && PROBE_TITLE[probe]) return PROBE_TITLE[probe];
  return WARNING_TITLE[reason] ?? reason;
}

/** 원인으로 앞세울 경고. 없으면 null. */
export function causeWarning(it: Pick<Incident, "reasons" | "warnings">): IncidentWarning | null {
  const lead = it.reasons[0]?.reason ?? "";
  if (lead && !SYMPTOM.has(lead)) return null;
  for (const r of CAUSE_WARNINGS) {
    const w = (it.warnings ?? []).find((x) => x.reason === r);
    if (w) return w;
  }
  return null;
}

/** 한 줄 결론: 무엇이 일어났나. */
export function headline(it: Pick<Incident, "reasons" | "warnings" | "oomKills" | "restarts">): string {
  const cause = causeWarning(it);
  if (cause) return warningTitle(cause.reason, cause.probe);
  const lead = it.reasons[0]?.reason;
  if (!lead) return "상태가 나빴음";
  if (lead === "OOMKilled" && it.oomKills > 0) return `메모리 한도를 넘어 강제 종료됨 (OOMKilled ${it.oomKills}회)`;
  return reasonTitle(lead);
}

/** "12:05 ~ 12:31 · 26분" 이 아니라 걸린 시간만: 끝났으면 "26분 동안", 진행 중이면 "47분째". */
export function durationText(it: Pick<Incident, "start" | "end">, now: number): string {
  const start = parseTime(it.start) ?? now;
  // 10분이 넘으면 초는 읽는 데 방해만 된다
  const span = (ms: number) => formatElapsed(ms >= 10 * MIN ? Math.floor(ms / MIN) * MIN : ms);
  if (it.end === null) return `${span(Math.max(0, now - start))}째`;
  const end = parseTime(it.end) ?? start;
  if (end - start < 1000) return "순간";
  return `${span(end - start)} 동안`;
}

/** 장애를 재연할 구간: 시작 10분 전부터 끝 5분 뒤까지 (진행 중이면 지금까지). 재연은 24시간까지라 길면 끝쪽만. */
export function incidentReplay(it: Pick<Incident, "root" | "start" | "end">, now: number, namespace: string | null): { pathname: string; search: string } | null {
  if (!canReplay(it.root.kind) || !it.root.uid) return null;
  const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
  const start = parseTime(it.start) ?? now;
  const endMs = it.end === null ? null : (parseTime(it.end) ?? start) + 5 * MIN;
  const to = endMs === null || endMs >= now ? null : endMs;
  const from = Math.max(start - 10 * MIN, (to ?? now) - 24 * 60 * MIN + MIN);
  return { pathname: `/replay/${encodeURIComponent(it.root.uid)}`, search: replaySearch({ namespace, from: iso(from), to: to === null ? null : iso(to), t: it.start, via: "incidents" }) };
}

// ---- 근거 문장 ----

const EXIT_CODE: Record<string, string> = {
  "0": "정상 종료(liveness 실패로 kubelet 이 멈춰도 0)",
  "1": "앱 오류",
  "2": "잘못된 사용(설정·인자)",
  "126": "실행 권한 없음",
  "127": "실행 파일 없음",
  "137": "강제 종료(SIGKILL: liveness 실패나 메모리)",
  "139": "메모리 접근 오류(SIGSEGV)",
  "143": "종료 신호(SIGTERM)",
};

export const SPEC_LABEL: Record<string, string> = {
  image: "이미지",
  container: "컨테이너 추가",
  replicas: "복제본 수",
  "limits.memory": "메모리 한도",
  "limits.cpu": "CPU 한도",
  "requests.memory": "메모리 요청",
  "requests.cpu": "CPU 요청",
};

export const LEVEL_LABEL: Record<IncidentFinding["level"], string> = { cause: "기록으로 확인", likely: "가능성 높음", context: "참고" };

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" ? v : 0);
const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

const bytes = (v: number) => formatUsage(v, "memory");
const cores = (micro: number) => formatUsage(micro / 1e6, "cpu");

/** 장애 시작과 견준 때: "12분 전", "시작할 때", "시작 3분 뒤". */
export function relativeToStart(at: string | undefined, start: string): string {
  const a = parseTime(at ?? null);
  const s = parseTime(start);
  if (a === null || s === null) return "";
  const d = Math.round((s - a) / MIN);
  if (d === 0) return "시작할 때";
  return d > 0 ? `시작 ${formatElapsed(d * MIN)} 전` : `시작 ${formatElapsed(-d * MIN)} 뒤`;
}

/** managedFields 의 manager 를 사람이 친 명령 이름으로. */
export function commandOf(manager: string): string {
  const m: Record<string, string> = {
    "kubectl-patch": "kubectl patch",
    "kubectl-edit": "kubectl edit",
    "kubectl-set": "kubectl set",
    "kubectl-rollout": "kubectl rollout",
    "kubectl-scale": "kubectl scale",
    "kubectl-client-side-apply": "kubectl apply",
    "kubectl-create": "kubectl create",
    "kubectl-label": "kubectl label",
    "kubectl-annotate": "kubectl annotate",
    kubectl: "kubectl apply --server-side",
  };
  return m[manager] ?? manager;
}

const ACTION_LABEL: Record<string, string> = {
  "resource.patch": "YAML 수정",
  "resource.delete": "삭제",
  "workload.restart": "재시작",
  "node.cordon": "노드 배치 멈춤",
  "node.uncordon": "노드 다시 배치",
  "node.drain": "노드 비우기",
  "pod.evict": "노드 비우기로 옮김",
  "workload.scale": "복제본 수 조정",
  "configmap.value.edit": "ConfigMap 값 수정",
};

/** 쿠버네티스 사용자와, system: 이 아닌 그룹. 다른 사람으로 가장했으면 그것도. */
export function k8sUserText(d: Record<string, unknown>): string {
  const groups = list(d.groups).filter((g) => !g.startsWith("system:"));
  const imp = str(d.impersonated);
  return `${str(d.user)}${groups.length ? ` (그룹 ${groups.join(", ")})` : ""}${imp ? ` → ${imp} 로 가장` : ""}`;
}

function actorText(d: Record<string, unknown>): string {
  const name = str(d.actor);
  const login = str(d.login);
  return login && login !== name ? `${name}(${login})` : name || login || "누군가";
}

/** 배포 근거의 커밋. 앱 경로를 바꾼 커밋이 배포 커밋과 다르면 그것이 이 앱을 바꾼 커밋이다. */
export function commitOf(f: IncidentFinding): GitCommit | null {
  const c = (f.data.change ?? f.data.commit) as GitCommit | undefined;
  return c && typeof c === "object" && typeof c.sha === "string" ? c : null;
}

const CHANGE_CODES = new Set(["deploy", "kubescope", "k8saudit", "manual", "spec", "rollout", "configmap"]);
const OWNED = new Set(["deploy", "kubescope", "k8saudit", "manual"]);

/**
 * 원인이 된 변경: 장애 앞 30분 안(likely)의 변경 중 시작에 가장 가까운 것.
 * 그 2분 안에 누가 했는지 아는 근거(배포 커밋, KubeScope, 직접 수정)가 있으면 그것을 고른다.
 */
export function causeChange(findings: readonly IncidentFinding[]): IncidentFinding | null {
  const near = findings.filter((f) => CHANGE_CODES.has(f.code) && f.level !== "context" && parseTime(f.at ?? null) !== null);
  if (near.length === 0) return null;
  const at = (f: IncidentFinding) => parseTime(f.at ?? null) ?? 0;
  const latest = near.reduce((a, b) => (at(b) > at(a) ? b : a));
  if (OWNED.has(latest.code)) return latest;
  const owned = near.filter((f) => OWNED.has(f.code) && Math.abs(at(f) - at(latest)) <= 2 * MIN);
  return owned.length > 0 ? owned.reduce((a, b) => (Math.abs(at(b) - at(latest)) < Math.abs(at(a) - at(latest)) ? b : a)) : latest;
}

/** 근거 하나를 문장으로: 제목과 덧붙임. */
export function findingText(f: IncidentFinding, start: string): { title: string; detail: string } {
  const d = f.data;
  const who = f.resource ? `${f.resource.name}${f.container ? ` / ${f.container}` : ""}` : "";
  const when = relativeToStart(f.at, start);
  const tools = list(d.tools);
  const by = tools.length > 0 ? ` (${tools.join(", ")})` : "";
  switch (f.code) {
    case "oom": {
      const limit = str(d.limit);
      const peak = num(d.peakBytes);
      const lim = num(d.limitBytes);
      if (!limit) return { title: `${who}: 메모리 부족으로 강제 종료 ${num(d.count)}회 (OOMKilled)`, detail: "컨테이너에 메모리 한도가 없습니다. 노드 메모리가 모자라 커널이 종료했을 수 있습니다." };
      return {
        title: `${who}: 메모리 한도 ${limit} 를 다 써서 강제 종료 ${num(d.count)}회 (OOMKilled)`,
        detail: peak > 0 && lim > 0 ? `종료 직전 측정된 최대 사용량 ${bytes(peak)} (한도의 ${Math.round((peak / lim) * 100)}%). 30초 간격 측정이라 실제 최고치는 더 높을 수 있습니다.` : "종료 직전 사용량 측정값이 없습니다.",
      };
    }
    case "crash": {
      const codes = Object.entries((d.exitCodes as Record<string, number>) ?? {});
      const text = codes.map(([c, n]) => `${c}${EXIT_CODE[c] ? ` ${EXIT_CODE[c]}` : ""} ${n}회`).join(", ");
      return { title: `${who}: 비정상 종료 뒤 재시작 ${num(d.count)}회`, detail: `종료 코드: ${text || "모름"}. 원인은 그때의 컨테이너 로그(이전 로그)에서 확인합니다.` };
    }
    case "exit": {
      const code = String(num(d.exitCode));
      return { title: `${who}: 종료 코드 ${code}${EXIT_CODE[code] ? ` (${EXIT_CODE[code]})` : ""}로 끝남, 다시 시작하지 않음`, detail: `${str(d.reason) ? `${str(d.reason)}. ` : ""}Job·Workflow 처럼 다시 시작하지 않는 Pod 입니다. 원인은 그 컨테이너의 로그에서 확인합니다.` };
    }
    case "capacity":
      return { title: `노드 자원이 모자라 Pod 를 배치하지 못함 (${list(d.resources).join(", ")})`, detail: str(d.message) };
    case "scheduling":
      return { title: "배치할 수 있는 노드가 없음 (FailedScheduling)", detail: str(d.message) };
    case "quota": {
      const parts = [["요청", d.requested], ["이미 씀", d.used], ["한도", d.limited]].filter(([, v]) => str(v)).map(([k, v]) => `${String(k)} ${str(v)}`);
      return { title: `${who}: 할당량 ${str(d.quota)} 을 넘어 Pod 를 만들지 못함${num(d.count) > 1 ? ` (×${num(d.count)})` : ""}`, detail: parts.length ? `${parts.join(", ")}.` : str(d.message) };
    }
    case "limitrange":
      return { title: `${who}: LimitRange 의 최소·최대에 걸려 Pod 를 만들지 못함${num(d.count) > 1 ? ` (×${num(d.count)})` : ""}`, detail: str(d.message) };
    case "volume":
    case "image":
    case "config":
    case "evicted": {
      const title = f.code === "volume" ? warningTitle(str(d.reason)) : f.code === "image" ? "이미지를 받지 못함" : f.code === "config" ? "컨테이너 설정 오류 (없는 ConfigMap·Secret 등)" : "노드 자원이 모자라 쫓겨남 (Evicted)";
      return { title: `${who}: ${title}`, detail: `${str(d.message)}${num(d.count) > 1 ? ` (×${num(d.count)})` : ""}` };
    }
    case "liveness":
      return { title: `${who}: liveness 검사 실패 ${num(d.count)}회 → kubelet 이 컨테이너를 다시 시작함`, detail: str(d.message) };
    case "throttle":
      return { title: `${who}: CPU 한도에 막힘 (주기의 최대 ${Math.round(num(d.ratio) * 100)}%가 스로틀링)`, detail: "장애 30분 전부터 시작 10분 뒤까지 Prometheus 로 잰 값입니다. 응답이 느려지거나 상태 검사가 시간 초과로 실패할 수 있습니다." };
    case "readiness":
      return { title: `${who}: readiness 검사 실패 ${num(d.count)}회 → 서비스 트래픽에서 빠짐 (재시작은 안 함)`, detail: str(d.message) };
    case "startup":
      return { title: `${who}: startup 검사 실패 ${num(d.count)}회 → 시작을 마치지 못함 (계속 실패하면 다시 시작)`, detail: str(d.message) };
    case "security":
      return { title: `${who}: 보안 탐지로 격리됨`, detail: str(d.message) };
    case "node":
      return { title: `노드 ${f.resource?.name ?? ""} 이 같은 때 문제 (${list(d.reasons).join(", ")})`, detail: `${when}부터` };
    case "cpu": {
      const peak = num(d.peakMicro);
      const lim = num(d.limitMicro);
      return { title: `${who}: CPU 를 한도 ${cores(lim)} 의 ${Math.round((peak / Math.max(1, lim)) * 100)}% 까지 씀`, detail: "한도에 닿으면 CPU 스로틀링으로 느려지고, 상태 검사가 늦어 실패할 수 있습니다. 장애 시작 전 30분 기준." };
    }
    case "spec": {
      const what = SPEC_LABEL[str(d.what)] ?? str(d.what);
      const manual = tools.some((t) => t.startsWith("kubectl"));
      return {
        title: `${when}: ${who ? `${f.resource?.name} ` : ""}${what}${f.container ? ` (${f.container})` : ""} ${str(d.from) || "없음"} → ${str(d.to) || "없음"}${by}`,
        detail: manual ? "kubectl 로 직접 바꿨습니다. Git(Argo CD)을 거치지 않은 변경입니다." : "",
      };
    }
    case "manual":
      return { title: `${when}: ${commandOf(str(d.manager))} 로 직접 수정`, detail: "Git(Argo CD)을 거치지 않은 변경입니다. 누가 했는지는 API 서버 감사 로그에서 확인합니다." };
    case "k8saudit": {
      const changes = list(d.changes);
      return {
        title: `${when}: ${k8sUserText(d)} 이 ${str(d.command)} 로 ${str(d.resource)}/${str(d.name)} 변경`,
        detail: `${changes.length ? `바꾼 칸: ${changes.join(", ")}. ` : ""}${str(d.sourceIP) ? `접속 주소 ${str(d.sourceIP)}. ` : ""}API 서버 감사 로그의 기록입니다.`,
      };
    }
    case "kubescope": {
      const key = str(d.key);
      return { title: `${when}: ${actorText(d)} 이 KubeScope 에서 ${ACTION_LABEL[str(d.action)] ?? str(d.action)}${key ? ` (${key})` : ""}`, detail: str(d.target) };
    }
    case "rollout":
      return { title: `${when}: 새 ReplicaSet ${f.resource?.name ?? ""} 로 배포 시작${by}`, detail: "" };
    case "deploy": {
      const user = str(d.username);
      const c = commitOf(f);
      const head = c ? `커밋 ${c.sha.slice(0, 7)} "${c.title}" (${c.author})` : `커밋 ${str(d.revision).slice(0, 7)}`;
      return { title: `${when}: Argo CD 가 ${head} 배포${user ? ` · ${user} 가 수동 동기화` : ""}`, detail: f.resource ? `앱 ${f.resource.name}` : "" };
    }
    case "configmap": {
      const keys = list(d.keys);
      return { title: `${when}: ConfigMap ${f.resource?.name ?? ""} 의 값 바뀜${keys.length ? ` (${keys.join(", ")}${d.more ? " 등" : ""})` : ""}`, detail: d.hidden ? "볼 권한이 없는 키는 뺐습니다." : "" };
    }
  }
  return { title: `${who} ${f.code}`, detail: "" };
}

/**
 * 이 장애와 이어지는 챗봇 수정안. 수정안의 사건 번호는 챗봇의 것이라 KubeScope 장애와 바로 잇지 못해 대상과 시간으로 잇는다:
 * 대상 하나가 장애의 리소스(뿌리나 구성원)와 같은 네임스페이스·이름이고, 장애 시작 10분 전부터 끝난 뒤 하루 안에 만든 것.
 */
export function incidentFixes(it: Pick<Incident, "root" | "members" | "start" | "end">, fixes: readonly Fix[], now: number): Fix[] {
  const from = (parseTime(it.start) ?? now) - 10 * MIN;
  const to = (it.end ? (parseTime(it.end) ?? now) : now) + 24 * 60 * MIN;
  const keys = new Set([it.root, ...it.members.map((m) => m.resource)].map((r) => `${r.namespace}/${r.name}`));
  return fixes.filter((f) => {
    const at = parseTime(f.createdAt) ?? 0;
    return at >= from && at <= to && f.targets.some((t) => keys.has(`${t.namespace}/${t.name}`));
  });
}

// ---- 목록 머리의 숫자 ----

const refKey = (it: Pick<Incident, "root">) => `${it.root.kind}/${it.root.namespace}/${it.root.name}`;

/** 같은 워크로드에 앞선 장애가 24시간 안에 있었으면 "다시 난 것". 앞선 장애가 끝난 때(진행 중이면 시작)부터 센다. */
export function repeatedIds(items: readonly Pick<Incident, "id" | "root" | "start" | "end">[]): Set<string> {
  const byRef = new Map<string, { id: string; start: number; end: number }[]>();
  for (const it of items) {
    const start = parseTime(it.start);
    if (start === null) continue;
    const end = it.end === null ? start : (parseTime(it.end) ?? start);
    const list = byRef.get(refKey(it)) ?? [];
    list.push({ id: it.id, start, end });
    byRef.set(refKey(it), list);
  }
  const out = new Set<string>();
  for (const list of byRef.values()) {
    list.sort((a, b) => a.start - b.start);
    list.forEach((cur, i) => {
      if (list.slice(0, i).some((p) => cur.start - p.end <= 24 * HOUR)) out.add(cur.id);
    });
  }
  return out;
}

/** 끝난 장애의 평균 지속. 끝난 것이 없으면 null */
export function averageDuration(items: readonly Pick<Incident, "start" | "end">[]): number | null {
  const spans = items.flatMap((it) => {
    if (it.end === null) return [];
    const s = parseTime(it.start);
    const e = parseTime(it.end);
    return s === null || e === null ? [] : [Math.max(0, e - s)];
  });
  return spans.length === 0 ? null : spans.reduce((a, b) => a + b, 0) / spans.length;
}

/** 평균 지속을 "18분" 처럼. 10분이 넘으면 분 단위로 */
export function averageText(ms: number | null): string {
  if (ms === null) return "—";
  return formatElapsed(ms >= 10 * MIN ? Math.round(ms / MIN) * MIN : Math.round(ms / 1000) * 1000);
}

export const INCIDENT_STATES = [
  { key: "all", label: "전체" },
  { key: "open", label: "진행 중" },
  { key: "ended", label: "끝남" },
] as const;
export type IncidentStateKey = (typeof INCIDENT_STATES)[number]["key"];
export const incidentStateOf = (sp: URLSearchParams): IncidentStateKey => (sp.get("state") === "open" ? "open" : sp.get("state") === "ended" ? "ended" : "all");

/** 노드 경고 이벤트를 장애 경고 줄 모양으로: 노드·이유마다 하나, 횟수는 더하고 마지막 시각과 내용은 가장 늦은 것. */
export function nodeWarningRows(events: readonly KubeEvent[]): IncidentWarning[] {
  const by = new Map<string, IncidentWarning>();
  for (const e of events) {
    const key = `${e.object.uid}\u0000${e.reason}`;
    const w = by.get(key);
    const n = Math.max(1, e.count);
    if (!w) {
      by.set(key, { resource: e.object, reason: e.reason, message: e.message, count: n, last: e.ts });
      continue;
    }
    w.count += n;
    if ((parseTime(e.ts) ?? 0) > (parseTime(w.last) ?? 0)) {
      w.last = e.ts;
      w.message = e.message;
    }
  }
  return [...by.values()].sort((a, b) => b.count - a.count);
}

/** 경고 한 줄의 앞뒤를 재연하는 주소: 장애 워크로드를 그 시각 앞뒤 5분으로. 재연할 수 없는 종류면 null. */
export function warningReplay(root: Incident["root"], at: number, now: number, namespace: string | null): { pathname: string; search: string } | null {
  if (!canReplay(root.kind) || !root.uid) return null;
  const win = aroundWindow(at, now, 5 * 60_000);
  return { pathname: `/replay/${encodeURIComponent(root.uid)}`, search: replaySearch({ namespace, from: win.from, to: win.to, t: new Date(Math.floor(at / 1000) * 1000).toISOString().replace(".000Z", "Z"), via: "incidents" }) };
}
