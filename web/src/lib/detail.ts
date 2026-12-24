import { parseQuantity } from "./resourceTable";
import type { ResourceRef } from "../api/types";
import { isKind } from "./kinds";
import { lensOf } from "./lens";
import { actorLabel, shortRevision } from "./replay";
import { formatMemory } from "./resourceTable";
import { formatFull, parseTime } from "./time";

/** 상세 패널의 한 줄: 이름과 값. */
export interface DetailRow {
  key: string;
  value: string;
  /** 사람이 읽기 쉽게 바꾼 값이면 원래 값 (복사할 때 쓴다) */
  raw?: string;
  tone?: "warn";
  /** 누르면 이 리소스의 상세로 간다 */
  ref?: ResourceRef;
  /** 한도 가운데 쓴 몫 (0~1 넘을 수 있음). 있으면 막대로 그린다 */
  share?: number;
}

export interface DetailGroup {
  title?: string;
  rows: DetailRow[];
}

/** 엔드포인트 하나. 표의 한 줄이다. */
export interface EndpointRow {
  address: string;
  state: "ready" | "notReady" | "terminating";
  target: string;
  ref?: ResourceRef;
  node: string;
  /** 줄을 펼치면 나오는 것 */
  more: DetailRow[];
}

/** 접고 펼 수 있는 한 묶음. */
export interface DetailBlock {
  id: string;
  title: string;
  count: number;
  groups: DetailGroup[];
  /** 처음에 펼쳐 둘지 */
  open: boolean;
  /** 묶음 위에 붙이는 설명 */
  note?: string;
  /** 엔드포인트는 서로 견줄 수 있게 표로 보여 준다 */
  endpoints?: EndpointRow[];
  /** 비어 있을 때 보여 줄 문장 (없으면 묶음을 아예 숨긴다) */
  empty?: string;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");

function pairs(v: unknown): DetailRow[] {
  return Object.entries(obj(v))
    .map(([key, value]) => ({ key, value: str(value) }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** 값이 있는 것만 남긴다. */
function rowsOf(...items: ReadonlyArray<readonly [string, unknown]>): DetailRow[] {
  return items.map(([key, v]) => ({ key, value: str(v) })).filter((r) => r.value !== "");
}

function block(id: string, title: string, groups: DetailGroup[], open: boolean, empty?: string): DetailBlock | null {
  const kept = groups.filter((g) => g.rows.length > 0);
  const count = kept.reduce((n, g) => n + g.rows.length, 0);
  if (count === 0 && empty === undefined) return null;
  return { id, title, count, groups: kept, open, empty };
}

function conditionRows(conds: readonly Obj[], finished: boolean): DetailRow[] {
  return conds.map((c) => {
    const type = str(c.type);
    const status = str(c.status);
    // *Pressure·ReplicaFailure·Failed 는 True 가 나쁘고, 나머지는 False 가 나쁘다. 끝난 Pod 의 Ready=False 는 정상이다.
    const badWhen = /Pressure$|Failure$|^Failed$|Unavailable$/.test(type) ? "True" : "False";
    const reason = str(c.reason);
    const bad = status === badWhen && !finished && !/^(Complete|SuccessCriteriaMet|Suspended|FailureTarget|ScalingLimited|DisruptionAllowed|PodRunning|Stopped|Issuing)$/.test(type);
    return { key: type, value: reason ? `${status} (${reason})` : status, ...(bad ? { tone: "warn" as const } : {}) };
  });
}

/** 테인트: "키=값:효과". kubectl 의 표기와 같다. */
function taintRow(t: Obj): DetailRow {
  const value = str(t.value);
  return { key: str(t.key), value: value ? `${value} : ${str(t.effect)}` : str(t.effect), raw: `${str(t.key)}${value ? `=${value}` : ""}:${str(t.effect)}` };
}

function tolerationRow(t: Obj): DetailRow {
  const key = str(t.key) || "(모든 키)";
  const op = str(t.operator) || "Equal";
  const effect = str(t.effect) || "모든 효과";
  const secs = str(t.tolerationSeconds);
  return { key, value: `${op === "Exists" ? "있으면" : `= ${str(t.value)}`} · ${effect}${secs ? ` · ${secs}초 동안만` : ""}` };
}

function containerState(s: Obj | undefined): { text: string; warn: boolean } {
  if (!s) return { text: "", warn: false };
  const state = obj(s.state);
  const name = Object.keys(state)[0] ?? "";
  const reason = str(obj(state[name]).reason);
  const label = name === "running" ? "실행 중" : name === "waiting" ? "대기" : name === "terminated" ? "종료됨" : name;
  return { text: reason ? `${label} (${reason})` : label, warn: name === "waiting" || (name === "terminated" && reason !== "Completed") };
}

const seconds = (label: string, v: unknown) => (str(v) ? `${label} ${str(v)}초` : "");

/** 상태 검사: "HTTP /ready :http, 10초마다, 3번 실패하면 이상" */
function probeText(p: Obj): string {
  const port = str(p.port) ? `:${str(p.port)}` : "";
  const how = { httpGet: `${str(p.scheme) || "HTTP"} ${str(p.path) || "/"} ${port}`.trim(), tcpSocket: `TCP ${port}`, grpc: `gRPC ${port}`, exec: "명령 실행 (내용은 수집하지 않음)" }[str(p.type)] ?? str(p.type);
  return [how, seconds("시작 후", p.initialDelaySeconds), str(p.periodSeconds) ? `${str(p.periodSeconds)}초마다` : "", seconds("응답 제한", p.timeoutSeconds), str(p.failureThreshold) ? `실패 기준 ${str(p.failureThreshold)}번` : ""].filter(Boolean).join(", ");
}

/** 컨테이너의 포트와 상태 검사. 옛 관측에는 없다. */
function containerSetup(c: Obj): DetailRow[] {
  const probes = [["준비 검사", c.readinessProbe], ["생존 검사", c.livenessProbe], ["시작 검사", c.startupProbe]] as const;
  return [
    ...list(c.ports).map((p) => ({ key: str(p.name) ? `포트 ${str(p.name)}` : "포트", value: `${str(p.containerPort)}/${str(p.protocol) || "TCP"}${p.hostPort ? ` (노드 포트 ${str(p.hostPort)})` : ""}` })),
    ...probes.filter(([, p]) => isObj(p)).map(([key, p]) => ({ key, value: probeText(obj(p)) })),
    ...rowsOf(["이미지 받기", c.imagePullPolicy]),
  ];
}

const VOLUME_LABEL: Record<string, string> = { configMap: "ConfigMap", persistentVolumeClaim: "PVC", emptyDir: "임시 공간 (emptyDir)", hostPath: "노드의 경로 (hostPath)", ephemeral: "임시 PVC", downwardAPI: "Pod 정보 (downwardAPI)" };

function volumeRows(spec: Obj): DetailRow[] {
  const rows = list(spec.volumes).map((v) => ({
    key: VOLUME_LABEL[str(v.type)] ?? str(v.type),
    value: v.sourceHidden === true ? "없거나 볼 권한이 없음" : str(v.source) || str(v.path) || [str(v.medium), str(v.sizeLimit) && `최대 ${str(v.sizeLimit)}`].filter(Boolean).join(", ") || "설정 없음",
  }));
  if (spec.otherVolumes) rows.push({ key: "그 밖의 볼륨", value: `${str(spec.otherVolumes)}개 (Secret 이 들어갈 수 있는 종류라 이름을 수집하지 않음)` });
  return rows;
}

/** Multus 로 더 붙은 보조 네트워크: "shop/macvlan (net1, 192.168.1.5)" */
export function secondaryNetworks(spec: Obj): string {
  return list(spec.networks)
    .map((n) => {
      const more = [str(n.interface), ...(Array.isArray(n.ips) ? n.ips.map(String) : [])].filter(Boolean);
      return more.length ? `${str(n.name)} (${more.join(", ")})` : str(n.name);
    })
    .join(", ");
}

const podSetup = (spec: Obj): DetailRow[] =>
  rowsOf(
    ["재시작 정책", spec.restartPolicy],
    ["종료 대기", seconds("최대", spec.terminationGracePeriodSeconds)],
    ["DNS 정책", spec.dnsPolicy],
    ["노드 네트워크 사용", spec.hostNetwork === true ? "예" : ""],
    ["보조 네트워크", secondaryNetworks(spec)],
  );

function endpointRows(d: Obj): EndpointRow[] {
  return list(d.endpoints).map((e) => {
    const target = obj(e.target);
    const kind = str(target.kind);
    const name = str(target.name);
    const uid = str(target.uid);
    return {
      address: names(e.addresses),
      state: e.terminating === true ? "terminating" : e.ready === false ? "notReady" : "ready",
      target: e.targetHidden === true ? "없거나 볼 권한이 없음" : name ? (kind === "Pod" ? name : `${kind} ${name}`) : "",
      ...(uid && name && isKind(kind) ? { ref: { uid, kind, namespace: str(target.namespace), name } } : {}),
      node: str(e.nodeName),
      more: rowsOf(["종료 중에도 응답", e.terminating === true ? (e.serving === true ? "예" : e.serving === false ? "아니요" : "") : ""], ["호스트 이름", e.hostname], ["영역", e.zone], ["대상 UID", uid]),
    };
  });
}

const selectorRows = (v: unknown): DetailRow[] => {
  const sel = obj(v);
  return [...pairs(sel.matchLabels), ...list(sel.matchExpressions).map((x) => ({ key: str(x.key), value: `${str(x.operator)} ${names(x.values)}`.trim() }))];
};

/** 기본 종류의 설정 (옛 관측에는 없는 필드라, 있을 때만 나온다). */
function coreBlocks(kind: string, d: Obj, spec: Obj, status: Obj): Array<DetailBlock | null> {
  const port = (p: Obj) => ({ key: str(p.name) || "(이름 없음)", value: `${str(p.port)}/${str(p.protocol) || "TCP"}${str(p.appProtocol) ? ` (${str(p.appProtocol)})` : ""}` });
  const flag = (v: unknown) => (v === true ? "예" : "");
  switch (kind) {
    case "EndpointSlice":
    case "Endpoints": {
      const endpoints = endpointRows(d);
      const ports = list(d.ports).map(port);
      const p = block("endpoint-ports", "포트", [{ rows: [...ports, ...rowsOf(["주소 종류", d.addressType])] }], true);
      const note = d.endpointsOmitted ? { note: `많아서 ${str(d.endpointsOmitted)}개는 수집하지 않았습니다.` } : {};
      return [
        endpoints.length > 0 ? { id: "endpoints", title: "엔드포인트", count: endpoints.length, groups: [], endpoints, open: true, ...note } : null,
        p && { ...p, count: ports.length }, // 주소 종류는 포트가 아니다
      ];
    }
    case "Service":
      return [
        block(
          "service",
          "Service",
          [
            { rows: rowsOf(["종류", spec.type], ["클러스터 IP", names(spec.clusterIPs) || spec.clusterIP], ["외부 이름", spec.externalName], ["외부 IP", names(spec.externalIPs)], ["로드밸런서 주소", list(status.loadBalancer).map((x) => str(x.ip) || str(x.hostname)).join(", ")], ["세션 유지", spec.sessionAffinity], ["외부 트래픽 정책", spec.externalTrafficPolicy], ["내부 트래픽 정책", spec.internalTrafficPolicy], ["IP 구성", spec.ipFamilyPolicy], ["준비 안 된 Pod 에도 보냄", flag(spec.publishNotReadyAddresses)]) },
            { title: "포트", rows: list(spec.ports).map((p) => ({ ...port(p), value: `${port(p).value} → Pod ${str(p.targetPort) || str(p.port)}${p.nodePort ? `, 노드 포트 ${str(p.nodePort)}` : ""}` })) },
          ],
          true,
        ),
      ];
    case "Deployment":
    case "ReplicaSet":
    case "StatefulSet":
    case "DaemonSet": {
      const s = obj(spec.strategy);
      return [
        block(
          "workload",
          "배포 설정",
          [
            { rows: rowsOf(["리비전", status.revision], ["현재 리비전", status.currentRevision], ["바꾸는 중인 리비전", status.updateRevision === status.currentRevision ? "" : status.updateRevision], ["교체 방식", s.type], ["추가로 띄울 수 있는 수", s.maxSurge], ["빠져도 되는 수", s.maxUnavailable], ["이 번호부터 교체", s.partition], ["준비로 보기까지", seconds("", spec.minReadySeconds).trim()], ["배포 제한 시간", seconds("", spec.progressDeadlineSeconds).trim()], ["남겨 두는 이전 버전", spec.revisionHistoryLimit], ["일시 중지", flag(spec.paused)], ["Service", spec.serviceName], ["Pod 만드는 순서", spec.podManagementPolicy]) },
            { title: "관리하는 Pod 의 라벨", rows: selectorRows(spec.selector) },
            ...list(spec.volumeClaimTemplates).map((v) => ({ title: `Pod 마다 만드는 PVC ${str(v.name)}`, rows: rowsOf(["용량", v.storage], ["스토리지 클래스", v.storageClassName], ["접근 방식", names(v.accessModes)]) })),
          ],
          true,
        ),
      ];
    }
    case "Job":
      return [block("job", "실행 설정", [{ rows: rowsOf(["완료해야 하는 수", spec.completions], ["동시에 실행", spec.parallelism], ["재시도 한도", spec.backoffLimit], ["실행 제한 시간", seconds("", spec.activeDeadlineSeconds).trim()], ["끝난 뒤 지우기까지", seconds("", spec.ttlSecondsAfterFinished).trim()], ["완료 방식", spec.completionMode], ["일시 중지", flag(spec.suspend)]) }], true)];
    case "CronJob":
      return [block("cronjob", "일정", [{ rows: rowsOf(["일정", spec.schedule], ["시간대", spec.timeZone], ["겹칠 때", spec.concurrencyPolicy], ["일시 중지", flag(spec.suspend)], ["늦은 시작 허용", seconds("", spec.startingDeadlineSeconds).trim()], ["남길 성공 Job", spec.successfulJobsHistoryLimit], ["남길 실패 Job", spec.failedJobsHistoryLimit]) }], true)];
    case "PersistentVolumeClaim":
    case "PersistentVolume":
      return [block("volume", "볼륨", [{ rows: rowsOf([kind === "PersistentVolume" ? "용량" : "요청한 용량", spec.storage], ["실제 용량", status.storage], ["접근 방식", names(spec.accessModes)], ["볼륨 방식", spec.volumeMode], ["회수 정책", spec.persistentVolumeReclaimPolicy], ["드라이버", spec.driver]) }], true)];
    default:
      return [];
  }
}

/**
 * API 서버의 LimitRanger 가 채운 칸. 어노테이션 kubernetes.io/limit-ranger 의 모양:
 * "LimitRanger plugin set: cpu, memory request for container app; cpu limit for init container setup"
 * 돌려주는 것: 컨테이너 이름 → "cpu request", "memory limit" 같은 칸.
 */
export function limitRangerFilled(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const body = text.replace(/^LimitRanger plugin set:\s*/, "");
  for (const part of body.split(";")) {
    const m = /^\s*(.+?) (request|limit) for (?:init )?container (\S+)\s*$/.exec(part);
    if (!m) continue;
    const [, names = "", which = "", container = ""] = m;
    const set = out.get(container) ?? new Set<string>();
    for (const r of names.split(",")) set.add(`${r.trim()} ${which}`);
    out.set(container, set);
  }
  return out;
}

function containerGroups(spec: Obj, status: Obj): DetailGroup[] {
  const byName = new Map(list(status.containerStatuses).map((s) => [str(s.name), s]));
  const filled = limitRangerFilled(str(spec.limitRanger));
  return list(spec.containers).map((c) => {
    const s = byName.get(str(c.name));
    const res = obj(c.resources);
    const requests = obj(res.requests);
    const limits = obj(res.limits);
    const state = containerState(s);
    const restarts = typeof s?.restartCount === "number" ? s.restartCount : null;
    const rows: DetailRow[] = rowsOf(["이미지", c.image]);
    if (state.text) rows.push({ key: "상태", value: state.text, ...(state.warn ? { tone: "warn" } : {}) });
    if (restarts !== null) rows.push({ key: "재시작", value: `${restarts}회`, ...(restarts > 0 ? { tone: "warn" } : {}) });
    const names = [...new Set([...Object.keys(requests), ...Object.keys(limits)])].sort();
    const set = filled.get(str(c.name));
    for (const n of names) {
      const from = [set?.has(`${n} request`) ? "요청" : "", set?.has(`${n} limit`) ? "제한" : ""].filter(Boolean);
      const value = `${str(requests[n]) || "없음"} / ${str(limits[n]) || "없음"}`;
      rows.push({ key: `${n} 요청 / 제한`, value: from.length ? `${value} (${from.join("·")}은 LimitRange 기본값, 매니페스트에 없음)` : value });
    }
    if (names.length === 0) rows.push({ key: "요청 / 제한", value: "지정하지 않음" });
    rows.push(...containerSetup(c));
    return { title: str(c.name), rows };
  });
}

/** 컨테이너 표의 한 줄 */
export interface ContainerLine {
  name: string;
  image: string;
  init: boolean;
  /** 준비 여부. 상태를 모르면 null */
  ready: boolean | null;
  /** "실행 중", "대기 (CrashLoopBackOff)" */
  state: string;
  warn: boolean;
  /** 직전 종료: "Error · 코드 1", 메시지가 있으면 message */
  last: string;
  lastMessage: string;
  restarts: number | null;
  cpu: { request: string; limit: string };
  memory: { request: string; limit: string };
  /** LimitRange 가 채운 값: "cpu request" 같은 이름 */
  defaulted: string[];
  /** 포트, 상태 검사, 이미지 받기 */
  setup: DetailRow[];
}

/** Pod(또는 워크로드의 template)의 컨테이너를 표로 볼 수 있게 한 줄씩 */
export function containerLines(detail: unknown): ContainerLine[] {
  const d = obj(detail);
  const spec = obj(d.spec);
  const status = obj(d.status);
  const pod = isObj(spec.template) ? obj(spec.template) : spec;
  const filled = limitRangerFilled(str(pod.limitRanger));
  const byName = new Map([...list(status.containerStatuses), ...list(status.initContainerStatuses)].map((x) => [str(x.name), x]));
  const line = (c: Obj, init: boolean): ContainerLine => {
    const st = byName.get(str(c.name));
    const res = obj(c.resources);
    const requests = obj(res.requests);
    const limits = obj(res.limits);
    const state = containerState(st);
    const term = obj(obj(st?.lastState).terminated);
    const code = str(term.exitCode);
    return {
      name: str(c.name),
      image: str(c.image),
      init,
      ready: typeof st?.ready === "boolean" ? st.ready : null,
      state: state.text,
      warn: state.warn,
      last: str(term.reason) ? `${str(term.reason)}${code ? ` · 코드 ${code}` : ""}` : "",
      lastMessage: str(term.message),
      restarts: typeof st?.restartCount === "number" ? st.restartCount : null,
      cpu: { request: str(requests.cpu), limit: str(limits.cpu) },
      memory: { request: str(requests.memory), limit: str(limits.memory) },
      defaulted: [...(filled.get(str(c.name)) ?? [])],
      setup: containerSetup(c),
    };
  };
  return [...list(pod.containers).map((c) => line(c, false)), ...list(pod.initContainers).map((c) => line(c, true))];
}

function capacityRows(status: Obj): DetailRow[] {
  const cap = obj(status.capacity);
  const alloc = obj(status.allocatable);
  const fmt = (name: string, v: unknown) => (name === "memory" || name.includes("storage") || name.startsWith("hugepages") ? formatMemory(str(v)) : str(v) || "—");
  return [...new Set([...Object.keys(alloc), ...Object.keys(cap)])]
    .sort()
    .filter((n) => !(n.startsWith("hugepages") && str(cap[n]) === "0"))
    .map((n) => ({ key: n, value: `${fmt(n, alloc[n])} / ${fmt(n, cap[n])}`, raw: `${str(alloc[n])} / ${str(cap[n])}` }));
}

const names = (v: unknown): string => (Array.isArray(v) ? v.map(str).join(", ") : "");
const where = (r: Obj): string => [str(r.namespace), str(r.name)].filter(Boolean).join("/") + (r.sectionName ? ` (${str(r.sectionName)})` : "");

/** 오퍼레이터가 관리하는 종류. 상태만 수집한다. */
const OPERATOR_KINDS: ReadonlySet<string> = new Set(["Cluster", "InferenceService", "Certificate", "Workflow"]);

/** 렌즈 칸의 값: 목록은 쉼표로, map 은 키=값으로 */
function lensValue(v: unknown): string {
  if (Array.isArray(v)) return v.map(lensValue).filter(Boolean).join(", ");
  if (isObj(v))
    return Object.entries(v)
      .map(([k, x]) => `${k}=${lensValue(x)}`)
      .join(", ");
  return str(v);
}

/** 표에 이름이 없는 칸의 이름: 경로에서 spec·status 와 [] 를 뗀다 (spec.http[].route[].weight → http.route.weight) */
const lensPath = (path: string) => path.replace(/^(spec|status|metadata)\./, "").replaceAll("[]", "").replace(/\["([^"]+)"\]/g, ".$1");

/** 생태계 프로젝트 리소스: 렌즈 표의 칸. 목록에 보이는 칸을 먼저, 나머지는 경로 이름으로. */
function lensBlock(kind: string, fields: Obj): DetailBlock | null {
  const l = lensOf(kind);
  if (!l) return null;
  const named = new Map((l.columns ?? []).map((c) => [c.key, c.label]));
  // {…} 로 끝나는 칸은 항목마다 남긴 줄이라 계산에 쓰고(요청이 가는 길) 여기서는 펴서 보이지 않는다.
  const keys = [...(l.columns ?? []).map((c) => c.key), ...l.keep.filter((k) => !named.has(k) && !k.endsWith("}"))];
  const rows = keys.flatMap((k) => {
    const value = lensValue(fields[k]);
    return value ? [{ key: named.get(k) ?? lensPath(k), value }] : [];
  });
  const b = block("lens", `${l.project} · ${l.label}`, [{ rows }], true, "아직 담긴 값이 없습니다.");
  return b && { ...b, note: "비밀 값과 긴 설정은 담지 않습니다. 원문은 YAML 에서 봅니다." };
}

/** 기본 워크로드가 아닌 종류의 설정. */
function platformBlocks(kind: string, spec: Obj, status: Obj): Array<DetailBlock | null> {
  if (kind === "HorizontalPodAutoscaler") {
    const ref = obj(spec.scaleTargetRef);
    const goals = list(spec.metrics).map((m) => {
      const t = obj(m.target);
      const goal = str(t.averageUtilization) ? `평균 사용률 ${str(t.averageUtilization)}%` : str(t.averageValue) ? `Pod 평균 ${str(t.averageValue)}` : str(t.value);
      return { key: str(m.name) || str(m.type), value: goal || "—" };
    });
    return [
      block(
        "hpa",
        "자동 확장",
        [
          { rows: rowsOf(["대상", `${str(ref.kind)} ${str(ref.name)}`.trim()], ["최소 / 최대", `${str(spec.minReplicas) || "1"} / ${str(spec.maxReplicas)}`], ["지금 개수", status.currentReplicas], ["원하는 개수", status.desiredReplicas]) },
          { title: "목표", rows: goals },
        ],
        true,
      ),
    ];
  }
  if (kind === "Gateway") {
    const live = new Map(list(status.listeners).map((l) => [str(l.name), l]));
    return [
      block(
        "gateway",
        "Gateway",
        [
          { rows: [...rowsOf(["GatewayClass", spec.gatewayClassName]), ...list(status.addresses).map((a) => ({ key: "주소", value: str(a.value) }))] },
          ...list(spec.listeners).map((l) => ({
            title: `리스너 ${str(l.name)}`,
            rows: [
              ...rowsOf(
                ["받는 곳", `${str(l.protocol)} ${str(l.port)}`.trim()],
                ["호스트", l.hostname ?? "모두"],
                ["TLS", l.tlsMode],
                ["경로를 받는 네임스페이스", { All: "전체", Same: "같은 네임스페이스", Selector: "라벨로 고른 네임스페이스" }[str(l.allowedFrom)] ?? l.allowedFrom],
                ["붙은 경로", live.get(str(l.name))?.attachedRoutes],
              ),
              ...conditionRows(list(live.get(str(l.name))?.conditions), false),
            ],
          })),
        ],
        true,
      ),
    ];
  }
  if (kind === "HTTPRoute" || kind === "GRPCRoute") {
    const match = (m: Obj): string => {
      if (kind === "GRPCRoute") {
        const rpc = obj(m.method);
        const name = `${str(rpc.service) || "모든 서비스"}/${str(rpc.method) || "모든 메서드"}${rpc.type === "RegularExpression" ? " (정규식)" : ""}`;
        return names(m.headers) ? `${name}, 헤더 ${names(m.headers)}` : name;
      }
      const path = obj(m.path);
      const extra = [names(m.headers) && `헤더 ${names(m.headers)}`, names(m.queryParams) && `쿼리 ${names(m.queryParams)}`].filter(Boolean).join(", ");
      const head = `${str(m.method)} ${str(path.value) || "/"}${path.type === "Exact" ? " (정확히)" : path.type === "RegularExpression" ? " (정규식)" : ""}`.trim();
      return extra ? `${head}, ${extra}` : head;
    };
    return [
      block(
        "route",
        "경로",
        [
          { rows: rowsOf(["호스트", names(spec.hostnames) || "모두"]) },
          ...list(spec.rules).map((r, i) => ({
            title: `규칙 ${i + 1}`,
            rows: [
              ...(list(r.matches).length > 0 ? list(r.matches).map((m) => ({ key: "조건", value: match(m) })) : [{ key: "조건", value: "모든 요청" }]),
              ...rowsOf(["처리", names(r.filters)]),
              ...list(r.backendRefs).map((b) => ({ key: "보내는 곳", value: `${where(b)}${b.port ? `:${str(b.port)}` : ""}${list(r.backendRefs).length > 1 ? ` (비중 ${str(b.weight) || "1"})` : ""}` })),
            ],
          })),
          ...list(status.parents).map((p) => ({ title: `Gateway ${where(obj(p.parentRef))}`, rows: conditionRows(list(p.conditions), false) })),
        ],
        true,
      ),
    ];
  }
  if (kind === "Ingress") {
    const rules = list(spec.rules).map((r) => ({
      title: `호스트 ${str(r.host) || "모두"}`,
      rows: list(obj(r.http).paths).map((p) => {
        const svc = obj(obj(p.backend).service);
        const port = str(obj(svc.port).number) || str(obj(svc.port).name);
        return { key: str(p.path) || "/", value: `${str(svc.name) || "—"}${port ? `:${port}` : ""}` };
      }),
    }));
    return [block("ingress", "Ingress", [{ rows: rowsOf(["IngressClass", spec.ingressClassName], ["기본으로 보내는 곳", spec.defaultBackend], ["TLS 호스트", names(spec.tlsHosts)]) }, ...rules], true)];
  }
  if (kind === "PodDisruptionBudget") {
    const sel = obj(spec.selector);
    const expressions = list(sel.matchExpressions).map((x) => ({ key: str(x.key), value: `${str(x.operator)} ${names(x.values)}`.trim() }));
    const picked = [...pairs(sel.matchLabels), ...expressions];
    const b = block(
      "pdb",
      "중단 허용 범위",
      [
        { rows: rowsOf(["최소 가용", spec.minAvailable], ["최대 중단", spec.maxUnavailable], ["정상 / 필요", `${str(status.currentHealthy) || "—"} / ${str(status.desiredHealthy) || "—"}`], ["대상 Pod", status.expectedPods], ["지금 뺄 수 있는 수", status.disruptionsAllowed]) },
        { title: "보호하는 Pod 의 라벨", rows: picked.length > 0 ? picked : [{ key: "선택자", value: isObj(spec.selector) ? "네임스페이스의 모든 Pod" : "없음 (보호하는 Pod 없음)" }] },
      ],
      true,
    );
    const note = "노드 비우기처럼 미리 요청하는 중단만 막습니다. 뺄 수 있는 수가 0 이면 이 Pod 때문에 노드 비우기가 멈출 수 있습니다.";
    return [b && { ...b, note }];
  }
  if (kind === "ResourceQuota") {
    const used = obj(status.used);
    const rows = pairs(status.hard).map((r): DetailRow => {
      const u = str(used[r.key]) || "0";
      const hard = parseQuantity(r.value);
      const now = parseQuantity(u);
      const share = hard !== null && now !== null && hard > 0 ? now / hard : undefined;
      return { key: r.key, value: `${u} / ${r.value}`, ...(share !== undefined ? { share } : {}), ...(share !== undefined && share >= 0.9 ? { tone: "warn" as const } : {}) };
    });
    return [block("quota", "할당량 (사용 / 한도)", [{ rows }, { title: "적용 범위", rows: rowsOf(["scopes", names(spec.scopes)]) }], true)];
  }
  if (kind === "LimitRange") {
    const parts = [["min", "최소"], ["max", "최대"], ["defaultRequest", "기본 요청"], ["default", "기본 제한"], ["maxLimitRequestRatio", "제한/요청 최대 비율"]] as const;
    return [
      block(
        "limits",
        "리소스 기본값과 범위",
        list(spec.limits).map((l) => ({ title: str(l.type), rows: parts.flatMap(([f, label]) => pairs(l[f]).map((r) => ({ key: `${r.key} ${label}`, value: r.value }))) })),
        true,
      ),
    ];
  }
  const yes = (v: unknown) => (v === true ? "예" : v === false ? "아니요" : "");
  if (kind === "PriorityClass") return [block("class", "PriorityClass", [{ rows: rowsOf(["우선순위", spec.value], ["선점", spec.preemptionPolicy], ["기본값", yes(spec.globalDefault)]) }], true)];
  if (kind === "StorageClass") {
    const b = block(
      "class",
      "StorageClass",
      [{ rows: rowsOf(["프로비저너", spec.provisioner], ["회수 정책", spec.reclaimPolicy], ["볼륨 연결 시점", spec.volumeBindingMode], ["용량 늘리기", yes(spec.allowVolumeExpansion)], ["기본값", yes(spec.default)]) }],
      true,
    );
    return [b && { ...b, note: "parameters 에는 Secret 이름이 들어갈 수 있어 수집하지 않습니다." }];
  }
  if (kind === "VolumeAttachment") return [block("attachment", "볼륨 연결", [{ rows: rowsOf(["볼륨", spec.persistentVolumeName], ["노드", spec.nodeName], ["드라이버", spec.attacher], ["연결됨", yes(status.attached)]) }], true)];
  if (kind === "IngressClass" || kind === "GatewayClass") return [block("class", kind, [{ rows: rowsOf(["컨트롤러", spec.controller ?? spec.controllerName], ["기본값", yes(spec.default)]) }], true)];
  if (OPERATOR_KINDS.has(kind)) {
    const time = (v: unknown) => {
      const t = parseTime(str(v));
      return t === null ? "" : formatFull(t);
    };
    const b = block(
      "operator",
      "상태",
      [{ rows: rowsOf(["단계", status.phase], ["인스턴스 (준비 / 전체)", "instances" in status ? `${str(status.readyInstances) || "0"} / ${str(status.instances)}` : ""], ["주 인스턴스", status.currentPrimary], ["진행", status.progress], ["시작", time(status.startedAt)], ["끝", time(status.finishedAt)], ["만료", time(status.notAfter)], ["갱신 예정", time(status.renewalTime)]) }],
      true,
      "아직 상태가 없습니다.",
    );
    return [b && { ...b, note: "설정(spec)에는 비밀번호나 Secret 이름이 들어갈 수 있어 상태만 수집합니다." }];
  }
  if (kind === "ServiceAccount") {
    const auto = spec.automountServiceAccountToken;
    const note = "걸려 있는 권한(Role, ClusterRole)은 로그인 기능이 생긴 뒤에 보여 줄 예정입니다.";
    const b = block("sa", "ServiceAccount", [{ rows: [{ key: "토큰 자동 연결", value: auto === false ? "끔 (Pod 설정이 우선)" : auto === true ? "켬 (Pod 설정이 우선)" : "지정 안 함 (기본은 켬)" }] }], true);
    return [b && { ...b, note }];
  }
  return [];
}

/** 수집한 상세(detail)를 읽기 좋은 묶음들로 나눈다. 옛 관측처럼 없는 필드는 건너뛴다. */
export function detailBlocks(kind: string, detail: unknown): DetailBlock[] {
  const d = obj(detail);
  const spec = obj(d.spec);
  const status = obj(d.status);
  const meta = obj(d.meta);
  const hasMeta = "meta" in d;
  const out: Array<DetailBlock | null> = [];

  if (kind === "Application") {
    const op = obj(status.operation);
    const who = op.automated === true ? "자동 동기화" : str(op.username);
    out.push(
      block(
        "argocd",
        "Argo CD",
        [
          { title: "소스", rows: rowsOf(["저장소", obj(spec.source).repoURL], ["경로", obj(spec.source).path], ["차트", obj(spec.source).chart], ["따라가는 리비전", obj(spec.source).targetRevision], ["배포 대상 네임스페이스", spec.destinationNamespace]) },
          { title: "동기화", rows: rowsOf(["상태", status.sync], ["현재 커밋", shortRevision(str(status.revision) || undefined)], ["마지막 작업", op.phase], ["시작한 주체", who]) },
        ],
        true,
      ),
    );
    out.push(
      block(
        "argocd-history",
        "배포 이력",
        [
          {
            rows: list(status.history)
              .reverse()
              .map((h) => {
                const t = parseTime(str(h.deployedAt));
                return { key: t === null ? "—" : formatFull(t), value: shortRevision(str(h.revision)), raw: str(h.revision) };
              }),
          },
        ],
        true,
      ),
    );
  }

  if (kind === "ConfigMap" && ("dataKeys" in d || "binaryDataKeys" in d)) {
    const hidden = d.keysHidden === true;
    const keys = (v: unknown, value: string): DetailRow[] => (Array.isArray(v) ? v.map((k) => ({ key: str(k), value, raw: str(k) })) : []);
    const b = block("config-keys", "데이터 키", [{ rows: [...keys(d.dataKeys, "텍스트"), ...keys(d.binaryDataKeys, "바이너리")] }], true, hidden ? "볼 수 있는 키가 없습니다." : undefined);
    out.push(b && { ...b, note: hidden ? "볼 권한이 없는 키는 빠져 있습니다." : undefined });
  }

  if (kind === "ConfigMap" && Array.isArray(d.changedKeys)) {
    const rows = d.changedKeys.map((k): DetailRow => ({ key: str(k), value: "바뀌었거나 생기거나 없어짐", raw: str(k) }));
    const b = block("config-changed", "이 기록에서 바뀐 키", [{ rows }], true, "볼 수 있는 키가 없습니다.");
    out.push(b && { ...b, note: d.changedKeysMore === true ? "바뀐 키가 많아 일부만 기록했습니다." : undefined });
  }

  out.push(...platformBlocks(kind, spec, status));
  out.push(lensBlock(kind, obj(obj(d.lens).fields)));
  if (d.detailOmitted === true) out.push(block("omitted", "설정", [], true, "설정이 너무 커서 수집하지 않았습니다."));
  out.push(...coreBlocks(kind, d, spec, status));
  // 워크로드는 만들 Pod 의 모습(template)을, Pod 는 자기 것을 보여 준다.
  const pod = isObj(spec.template) ? spec.template : spec;
  out.push(block("containers", pod === spec ? "컨테이너" : "컨테이너 (만들 Pod)", containerGroups(pod, status), true));
  out.push(block("init-containers", "먼저 실행하는 컨테이너 (init)", containerGroups({ containers: pod.initContainers }, {}), false));
  out.push(block("volumes", "Pod 설정과 볼륨", [{ rows: podSetup(pod) }, { title: "볼륨", rows: volumeRows(pod) }], false));
  if (kind === "Node") {
    out.push(block("taints", "테인트", [{ rows: list(spec.taints).map(taintRow) }], true, "테인트가 없습니다."));
    out.push(block("capacity", "용량 (할당 가능 / 전체)", [{ rows: capacityRows(status) }], true));
    const info = obj(status.nodeInfo);
    out.push(
      block(
        "node",
        "노드 정보",
        [
          { rows: rowsOf(["kubelet", info.kubeletVersion], ["컨테이너 런타임", info.containerRuntimeVersion], ["OS", info.osImage], ["커널", info.kernelVersion], ["아키텍처", info.architecture]) },
          { title: "주소", rows: list(status.addresses).map((a) => ({ key: str(a.type), value: str(a.address) })) },
        ],
        true,
      ),
    );
  }
  out.push(block("selector", "선택자 (이 라벨의 Pod 로 보낸다)", [{ rows: kind === "Service" ? pairs(spec.selector) : [] }], true));
  out.push(block("labels", "라벨", [{ rows: pairs(meta.labels) }], true, hasMeta ? "라벨이 없습니다." : undefined));
  out.push(
    block(
      "annotations",
      "어노테이션",
      [{ rows: pairs(meta.annotations) }],
      false,
      meta.annotationsDropped === true ? "내용이 너무 커서 수집하지 않았습니다." : kind === "ServiceAccount" || kind === "StorageClass" || OPERATOR_KINDS.has(kind) ? "Secret 이름이나 설정의 사본이 적히기도 해서 수집하지 않습니다." : hasMeta ? "어노테이션이 없습니다." : undefined,
    ),
  );
  if (kind === "Pod") {
    const affinity = isObj(spec.affinity) ? Object.entries(spec.affinity).map(([key, v]) => ({ key, value: JSON.stringify(v, null, 2) })) : [];
    out.push(
      block(
        "scheduling",
        "스케줄링 조건",
        [
          { rows: rowsOf(["QoS 등급", status.qosClass], ["우선순위 클래스", spec.priorityClassName], ["스케줄러", spec.schedulerName], ["서비스어카운트", spec.serviceAccountName]) },
          { title: "nodeSelector", rows: pairs(spec.nodeSelector) },
          { title: "허용하는 테인트 (toleration)", rows: list(spec.tolerations).map(tolerationRow) },
          { title: "어피니티", rows: spec.affinityOmitted === true ? [{ key: "affinity", value: "내용이 너무 커서 수집하지 않았습니다" }] : affinity },
        ],
        false,
      ),
    );
  }
  out.push(block("conditions", "조건 (conditions)", [{ rows: conditionRows(list(status.conditions), status.phase === "Succeeded") }], true));
  out.push(
    block(
      "managers",
      "내용을 바꾼 도구",
      [
        {
          rows: list(d.managers).map((m) => {
            const t = parseTime(str(m.time));
            return { key: actorLabel(str(m.manager)), value: t === null ? "—" : `${formatFull(t)} (${str(m.operation)})`, raw: str(m.manager) };
          }),
        },
      ],
      false,
    ),
  );
  out.push(block("finalizers", "finalizer (지우기 전에 거치는 처리)", [{ rows: Array.isArray(meta.finalizers) ? meta.finalizers.map((f, i) => ({ key: String(i + 1), value: str(f) })) : [] }], false));
  return out.filter((b): b is DetailBlock => b !== null);
}
