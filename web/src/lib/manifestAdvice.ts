import { isMap, isScalar, isSeq, parseDocument, type Document, type Node, type YAMLMap } from "yaml";
import type { UsageResponse } from "../api/types";
import type { NameSource } from "./manifestComplete";
import { parseQuantity } from "./resourceTable";

/**
 * 리소스 YAML 의 값 추천. 키를 채우는 추천(manifestComplete)과 밑줄(manifestLint)을 넘어, 지금 값이 어떤지 알려 준다.
 * 추천은 글을 바꾸지 않는다. 사람이 고르면 fix 로 그 자리에 넣는다.
 */
export interface Advice {
  /** 같은 추천을 알아보는 열쇠 (컨테이너 + 종류) */
  id: string;
  group: "usage" | "probe" | "security" | "image" | "reference";
  /** 어느 컨테이너의 일인지 (없으면 Pod 전체) */
  container?: string;
  title: string;
  detail: string;
  /** 그 줄로 갈 자리 */
  at: number;
  fix?: { label: string; apply: (text: string) => string };
}

/** 워크로드 Pod 들의 사용량 요약: 점(구간 최댓값)들의 p95 */
export interface UsageStat {
  cpuMilli: number;
  memoryBytes: number;
  /** 점이 걸친 시간 */
  hours: number;
  pods: number;
}

export interface AdviceHints {
  /** 이름을 찾을 네임스페이스. 없으면 글의 metadata.namespace */
  namespace?: string;
  /** 그 이름이 있나. 모르면(그 종류를 볼 수 없는 등) null */
  exists?: (namespace: string, resource: NameSource, name: string) => Promise<boolean | null>;
  usage?: UsageStat | null;
}

/** 사용량 응답을 요약한다. 하루가 안 되면 null (요청량을 정하기에 짧다) */
export function usageStat(res: UsageResponse | null | undefined): UsageStat | null {
  if (!res) return null;
  const pts = res.items.flatMap((p) => p.points);
  if (pts.length < 10) return null;
  const times = pts.map((p) => p[0]);
  const hours = (Math.max(...times) - Math.min(...times)) / 3600;
  if (hours < 24) return null;
  const p95 = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] ?? 0;
  };
  return {
    cpuMilli: p95(pts.map((p) => p[1] / 1000)),
    memoryBytes: p95(pts.map((p) => p[2])),
    hours,
    pods: res.items.filter((p) => p.points.length > 0).length,
  };
}

const POD_SPEC: Record<string, readonly string[]> = {
  Pod: ["spec"],
  Deployment: ["spec", "template", "spec"],
  StatefulSet: ["spec", "template", "spec"],
  DaemonSet: ["spec", "template", "spec"],
  ReplicaSet: ["spec", "template", "spec"],
  Job: ["spec", "template", "spec"],
  CronJob: ["spec", "jobTemplate", "spec", "template", "spec"],
};
/** 끝나는 일이라 준비 확인(readinessProbe)을 권하지 않는 종류 */
const RUN_TO_END: ReadonlySet<string> = new Set(["Job", "CronJob"]);

const MI = 1024 * 1024;
const str = (n: unknown): string | undefined => (isScalar(n) && n.value != null ? String(n.value) : undefined);
const startOf = (n: unknown, fallback: number): number => ((n as Node | null)?.range?.[0] ?? fallback);

/** 한 군데를 고친 글. 다른 곳의 모양(주석, 따옴표)은 yaml 패키지가 지킨다 */
function setting(path: readonly (string | number)[], value: unknown): (text: string) => string {
  return (text) => {
    const doc = parseDocument(text);
    // `resources:` 처럼 비어 있는 자리는 객체로 바꿔야 그 아래에 넣을 수 있다
    for (let i = 1; i < path.length; i++) {
      const n = doc.getIn(path.slice(0, i), true);
      if (isScalar(n) && n.value == null) doc.setIn(path.slice(0, i), doc.createNode({}));
    }
    doc.setIn(path, doc.createNode(value));
    return doc.toString();
  };
}
const cpuText = (milli: number) => (milli >= 1000 && milli % 1000 === 0 ? String(milli / 1000) : `${milli}m`);
const memText = (bytes: number) => (bytes >= 1024 * MI && bytes % (1024 * MI) === 0 ? `${bytes / (1024 * MI)}Gi` : `${Math.round(bytes / MI)}Mi`);
/** 권하는 요청량: p95 에 20% 여유, CPU 는 10m, 메모리는 16Mi 단위로 올림 */
const wantCpu = (p95: number) => Math.max(10, Math.ceil((p95 * 1.2) / 10) * 10);
const wantMem = (p95: number) => Math.max(16 * MI, Math.ceil((p95 * 1.2) / (16 * MI)) * 16 * MI);

export async function adviseManifest(text: string, hints: AdviceHints = {}): Promise<Advice[]> {
  const doc = parseDocument(text);
  if (doc.errors.length || !isMap(doc.contents)) return [];
  const kind = str(doc.contents.get("kind", true)) ?? "";
  const spec = POD_SPEC[kind];
  if (!spec) return [];
  const pod = doc.getIn(spec, true);
  if (!isMap(pod)) return [];
  const containers = pod.get("containers", true);
  if (!isSeq(containers)) return [];
  const out: Advice[] = [];
  const podSec = pod.get("securityContext", true);
  containers.items.forEach((c, i) => {
    if (!isMap(c)) return;
    const name = str(c.get("name", true)) ?? `#${i + 1}`;
    const base = [...spec, "containers", i];
    const at = startOf(c, 0);
    image(c, name, at, out);
    probe(c, name, base, at, kind, out);
    security(c, isMap(podSec) ? podSec : null, name, base, at, out);
    if (containers.items.length === 1 && hints.usage) usage(c, name, base, at, hints.usage, out);
  });
  out.push(...(await references(doc, pod, hints)));
  return out;
}

function image(c: YAMLMap, name: string, at: number, out: Advice[]) {
  const node = c.get("image", true);
  const img = str(node);
  if (!img || img.includes("@sha256:")) return;
  const last = img.split("/").pop() ?? img;
  const tag = last.includes(":") ? last.split(":").pop() : "";
  if (tag && tag !== "latest") return;
  out.push({
    id: `${name}/image`,
    group: "image",
    container: name,
    title: tag ? "이미지가 latest 태그" : "이미지에 태그가 없음",
    detail: "다시 뜰 때마다 다른 이미지가 받아질 수 있습니다. 버전 태그나 digest(@sha256:…)로 고정하세요.",
    at: startOf(node, at),
  });
}

function probe(c: YAMLMap, name: string, base: readonly (string | number)[], at: number, kind: string, out: Advice[]) {
  if (RUN_TO_END.has(kind) || c.has("readinessProbe")) return;
  const ports = c.get("ports", true);
  if (!isSeq(ports) || !isMap(ports.items[0])) return;
  const first = ports.items[0];
  const port = first.get("containerPort");
  if (typeof port !== "number") return;
  out.push({
    id: `${name}/probe`,
    group: "probe",
    container: name,
    title: "준비 확인(readinessProbe)이 없음",
    detail: `포트 ${port} 를 여는데 준비됐는지 보는 검사가 없어, 뜨는 중에도 트래픽을 받습니다. 넣으면 그 포트에 TCP 로 붙을 수 있을 때부터 받습니다. HTTP 상태 주소가 있으면 httpGet 으로 바꾸세요.`,
    at: startOf(ports, at),
    fix: { label: "TCP 준비 확인 넣기", apply: setting([...base, "readinessProbe"], { tcpSocket: { port }, periodSeconds: 10 }) },
  });
}

function security(c: YAMLMap, podSec: YAMLMap | null, name: string, base: readonly (string | number)[], at: number, out: Advice[]) {
  const sec = c.get("securityContext", true);
  const own = isMap(sec) ? sec : null;
  const where = startOf(sec, at);
  const path = [...base, "securityContext"];
  if (own?.get("privileged") === true) return; // 특권 컨테이너는 일부러 넓힌 것이라 줄이기를 권하지 않는다 (보안 화면이 따로 알린다)
  if (own?.get("allowPrivilegeEscalation") !== false) {
    out.push({
      id: `${name}/escalation`,
      group: "security",
      container: name,
      title: "권한 상승을 막지 않음",
      detail: "allowPrivilegeEscalation: false 가 없어 setuid 프로그램 등으로 권한을 올릴 수 있습니다. sudo 처럼 권한을 올려야 하는 프로그램을 쓰지 않으면 막아 두세요.",
      at: where,
      fix: { label: "막기", apply: setting([...path, "allowPrivilegeEscalation"], false) },
    });
  }
  const drop = own?.getIn(["capabilities", "drop"]);
  const dropped = isSeq(drop) && drop.items.some((d) => str(d) === "ALL");
  if (!dropped) {
    out.push({
      id: `${name}/capabilities`,
      group: "security",
      container: name,
      title: "기본 커널 권한을 그대로 둠",
      detail: "capabilities.drop 에 ALL 이 없습니다. 모두 빼면 대부분의 앱은 그대로 돕니다. root 로 1024 아래 포트를 여는 이미지(nginx 기본 등)는 add: [NET_BIND_SERVICE] 가 함께 필요합니다.",
      at: where,
      fix: { label: "모두 빼기", apply: setting([...path, "capabilities", "drop"], ["ALL"]) },
    });
  }
  const nonRoot = own?.get("runAsNonRoot") ?? podSec?.get("runAsNonRoot");
  const user = own?.get("runAsUser") ?? podSec?.get("runAsUser");
  if (nonRoot !== true && !(typeof user === "number" && user > 0)) {
    out.push({
      id: `${name}/root`,
      group: "security",
      container: name,
      title: "root 실행을 막지 않음",
      detail: "runAsNonRoot: true 가 없습니다. 넣으면 이미지가 root 로 돌 때 Pod 가 뜨지 않으므로, 이미지의 사용자를 확인한 뒤 넣고 수정 뒤 롤아웃을 지켜보세요.",
      at: where,
      fix: { label: "root 막기", apply: setting([...path, "runAsNonRoot"], true) },
    });
  }
}

function usage(c: YAMLMap, name: string, base: readonly (string | number)[], at: number, u: UsageStat, out: Advice[]) {
  const res = c.get("resources", true);
  const where = startOf(res, at);
  const read = (k: "requests" | "limits", r: "cpu" | "memory") => {
    const v = isMap(res) ? res.getIn([k, r]) : undefined;
    return v == null ? null : parseQuantity(String(v));
  };
  const span = `지난 ${u.hours >= 48 ? `${Math.round(u.hours / 24)}일` : `${Math.round(u.hours)}시간`} Pod ${u.pods}개`;
  const one = (r: "cpu" | "memory") => {
    const cur = read("requests", r);
    const limit = read("limits", r);
    const p95 = r === "cpu" ? u.cpuMilli : u.memoryBytes;
    const want0 = r === "cpu" ? wantCpu(p95) : wantMem(p95);
    // 제한보다 크게 요청할 수 없다
    const limitIn = limit == null ? null : r === "cpu" ? limit * 1000 : limit;
    const want = limitIn != null ? Math.min(want0, limitIn) : want0;
    const curIn = cur == null ? null : r === "cpu" ? cur * 1000 : cur;
    const show = (n: number) => (r === "cpu" ? cpuText(n) : memText(n));
    const used = r === "cpu" ? `${Math.round(p95)}m` : memText(Math.ceil(p95 / MI) * MI);
    const word = r === "cpu" ? "CPU" : "메모리";
    const minGap = r === "cpu" ? 50 : 64 * MI;
    // 제한이 사용량에 못 미쳐 더 올릴 수 없으면 요청으로는 권할 것이 없다 (넣어도 그대로라 추천이 남는다)
    if (want < want0 && curIn != null && curIn >= want) return;
    let title = "";
    if (curIn == null) title = `${word} 요청이 없음`;
    else if (curIn < p95) title = `${word} 요청이 실제 사용보다 작음`;
    else if (curIn > want0 * 2 && curIn - want0 >= minGap) title = `${word} 요청이 실제 사용보다 많이 큼`;
    if (!title) return;
    out.push({
      id: `${name}/${r}`,
      group: "usage",
      container: name,
      title,
      detail: `${span}의 사용량 p95 는 ${used} 입니다${curIn != null ? ` (지금 요청 ${show(curIn)})` : ""}. 20% 여유를 두면 ${show(want)} 입니다${want < want0 ? " (제한에 맞춤)" : ""}. 요청은 스케줄러가 노드 자리를 잡는 기준입니다.`,
      at: where,
      fix: { label: `${show(want)} 로`, apply: setting([...base, "resources", "requests", r], show(want)) },
    });
  };
  one("cpu");
  one("memory");
}

type Ref = { resource: NameSource; name: string; at: number; what: string };

async function references(doc: Document, pod: YAMLMap, hints: AdviceHints): Promise<Advice[]> {
  if (!hints.exists) return [];
  const ns = hints.namespace || str(doc.getIn(["metadata", "namespace"], true)) || "";
  if (!ns) return [];
  const refs: Ref[] = [];
  const add = (resource: NameSource, node: unknown, what: string, optional?: unknown) => {
    const name = str(node);
    if (name && optional !== true) refs.push({ resource, name, at: startOf(node, 0), what });
  };
  const each = (n: unknown, fn: (m: YAMLMap) => void) => {
    if (isSeq(n)) for (const it of n.items) if (isMap(it)) fn(it);
  };
  add("serviceaccounts", pod.get("serviceAccountName", true), "ServiceAccount");
  each(pod.get("imagePullSecrets", true), (m) => add("secrets", m.get("name", true), "이미지 받기 Secret"));
  each(pod.get("volumes", true), (v) => {
    const cm = v.get("configMap", true);
    if (isMap(cm)) add("configmaps", cm.get("name", true), "ConfigMap 볼륨", cm.get("optional"));
    const sec = v.get("secret", true);
    if (isMap(sec)) add("secrets", sec.get("secretName", true), "Secret 볼륨", sec.get("optional"));
    const pvc = v.get("persistentVolumeClaim", true);
    if (isMap(pvc)) add("persistentvolumeclaims", pvc.get("claimName", true), "PVC");
  });
  for (const list of ["initContainers", "containers"]) {
    each(pod.get(list, true), (c) => {
      each(c.get("envFrom", true), (e) => {
        const cm = e.get("configMapRef", true);
        if (isMap(cm)) add("configmaps", cm.get("name", true), "envFrom ConfigMap", cm.get("optional"));
        const sec = e.get("secretRef", true);
        if (isMap(sec)) add("secrets", sec.get("name", true), "envFrom Secret", sec.get("optional"));
      });
      each(c.get("env", true), (e) => {
        const from = e.get("valueFrom", true);
        if (!isMap(from)) return;
        const cm = from.get("configMapKeyRef", true);
        if (isMap(cm)) add("configmaps", cm.get("name", true), "env ConfigMap", cm.get("optional"));
        const sec = from.get("secretKeyRef", true);
        if (isMap(sec)) add("secrets", sec.get("name", true), "env Secret", sec.get("optional"));
      });
    });
  }
  const seen = new Map<string, Promise<boolean | null>>();
  const exists = (r: Ref) => {
    const k = `${r.resource}/${r.name}`;
    let p = seen.get(k);
    if (!p) {
      // 모르는 것(권한, 조회 실패)은 "없음" 이라고 하지 않는다
      p = (hints.exists?.(ns, r.resource, r.name) ?? Promise.resolve(null)).catch(() => null);
      seen.set(k, p);
    }
    return p;
  };
  const found = await Promise.all(refs.map(exists));
  return refs
    .filter((_, i) => found[i] === false)
    .map((r) => ({
      id: `ref/${r.resource}/${r.name}`,
      group: "reference" as const,
      title: `${r.what} \`${r.name}\` 를 찾지 못함`,
      detail: `${ns} 네임스페이스에서 이 이름을 찾지 못했습니다. 이름이 틀렸거나 아직 만들지 않았으면 Pod 가 뜨지 못합니다. 볼 권한이 없는 것일 수도 있습니다.`,
      at: r.at,
    }));
}
