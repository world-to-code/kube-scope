import type { Kind } from "../api/types";
import { isKind } from "./kinds";
import { groupOfKind } from "./resourceTable";

/**
 * kubectl 문법의 한 줄을 KubeScope 화면으로 바꾼다. kubectl 을 실행하지 않는다.
 * 바꾸는 명령은 그 화면의 미리 보기(dry-run)까지만 열고, 실행은 사람이 누른다.
 * 그래서 권한, 미리 보기, 감사 기록이 화면과 같다.
 */
export type KubectlAction = "restart" | "scale" | "delete" | "cordon" | "uncordon" | "drain";
export type KubectlResult = { ok: true; to: { pathname: string; search: string } } | { ok: false; error: string };

const ALIAS: Record<string, Kind> = {};
const add = (kind: Kind, ...names: string[]) => {
  for (const n of [kind.toLowerCase(), `${kind.toLowerCase()}s`, ...names]) ALIAS[n] = kind;
};
add("Pod", "po");
add("Deployment", "deploy");
add("StatefulSet", "sts");
add("DaemonSet", "ds");
add("ReplicaSet", "rs");
add("Job");
add("CronJob", "cj");
add("Service", "svc");
add("Ingress", "ing", "ingresses");
add("ConfigMap", "cm");
add("PersistentVolumeClaim", "pvc");
add("PersistentVolume", "pv");
add("Node", "no");
add("Namespace", "ns");
add("ServiceAccount", "sa");
add("HorizontalPodAutoscaler", "hpa");
add("PodDisruptionBudget", "pdb");
add("Endpoints", "ep");
add("EndpointSlice");
add("StorageClass", "sc", "storageclasses");
add("ResourceQuota", "quota");
add("LimitRange", "limits");
add("PriorityClass", "pc", "priorityclasses");

// 받지 않는 명령과 까닭. 화면에 그대로 보인다.
const REFUSED: Record<string, string> = {
  exec: "명령 실행은 Pod 의 터미널 탭을 쓰세요.",
  attach: "명령 실행은 Pod 의 터미널 탭을 쓰세요.",
  debug: "명령 실행은 Pod 의 터미널 탭을 쓰세요.",
  edit: "수정은 자세히 보기의 YAML 탭에서 합니다.",
  apply: "새로 만들기나 YAML 탭에서 합니다.",
  create: "새로 만들기 화면에서 합니다.",
  patch: "YAML 탭에서 합니다.",
  "port-forward": "KubeScope 를 거치지 않는 길이라 받지 않습니다.",
  proxy: "KubeScope 를 거치지 않는 길이라 받지 않습니다.",
  cp: "KubeScope 를 거치지 않는 길이라 받지 않습니다.",
  config: "자격 증명은 다루지 않습니다.",
  auth: "권한은 권한 화면에서 봅니다.",
};
const RESTART: ReadonlySet<Kind> = new Set(["Deployment", "StatefulSet", "DaemonSet"]);
const SCALE: ReadonlySet<Kind> = new Set(["Deployment", "StatefulSet", "ReplicaSet"]);

class Refuse extends Error {}

/** 한 줄을 화면 주소로 바꾼다. 모르는 인자는 무시하지 않고 거절한다: 무시하면 생각한 것과 다른 일을 한다. */
export function parseKubectl(line: string, current = ""): KubectlResult {
  try {
    return { ok: true, to: route(line, current) };
  } catch (e) {
    if (e instanceof Refuse) return { ok: false, error: e.message };
    throw e;
  }
}

/** current 는 화면에서 고른 네임스페이스다. -n 이 없으면 kubectl 의 기본 네임스페이스처럼 쓴다. */
function route(line: string, current: string) {
  if (/[|;&<>`$\\'"(){}]/.test(line)) throw new Refuse("셸이 아니라서 파이프, 리다이렉트, 따옴표, 변수를 받지 않습니다.");
  const words = line.trim().split(/\s+/).filter(Boolean);
  if (words[0] === "kubectl" || words[0] === "k") words.shift();
  const verb = words.shift();
  if (!verb) throw new Refuse("명령을 적으세요. 예: get pods -n shop");
  if (REFUSED[verb]) throw new Refuse(`${verb}: ${REFUSED[verb]}`);

  // 인자 읽기
  let namespace = current;
  let all = false;
  let output = "";
  let replicas: string | null = null;
  const args: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i] ?? "";
    const [flag, inline] = w.startsWith("--") && w.includes("=") ? [w.slice(0, w.indexOf("=")), w.slice(w.indexOf("=") + 1)] : [w, undefined];
    const value = () => {
      const v = inline ?? words[++i];
      if (v === undefined || v === "") throw new Refuse(`${flag} 뒤에 값을 적으세요.`);
      return v;
    };
    if (flag === "-n" || flag === "--namespace") namespace = value();
    else if (flag === "-A" || flag === "--all-namespaces") all = true;
    else if (flag === "-o" || flag === "--output") output = value();
    else if (flag === "--replicas") replicas = value();
    else if (flag.startsWith("-")) throw new Refuse(`${flag} 는 받지 않는 인자입니다.`);
    else args.push(w);
  }
  if (namespace && !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(namespace)) throw new Refuse(`네임스페이스 이름이 올바르지 않습니다: ${namespace}`);
  if (output && output !== "yaml" && output !== "wide") throw new Refuse("-o 는 yaml 이나 wide 만 받습니다.");
  if (replicas !== null && verb !== "scale") throw new Refuse("--replicas 는 scale 에만 씁니다.");

  // "deploy/web" 과 "deploy web" 을 같이 받는다
  const target = (from: string[], wantName: boolean): { kind: Kind; name: string } => {
    const [first, second, ...rest] = from;
    if (!first) throw new Refuse("종류를 적으세요. 예: pods, deploy/web");
    const slash = first.indexOf("/");
    const kind = kindOf(slash < 0 ? first : first.slice(0, slash));
    const slashName = slash < 0 ? undefined : first.slice(slash + 1);
    const name = slashName ?? second ?? "";
    if (rest.length > 0 || (slashName !== undefined && second !== undefined)) throw new Refuse("대상은 하나만 적으세요.");
    if (wantName && !name) throw new Refuse(`${kind} 이름을 적으세요.`);
    if (name && !/^[a-z0-9]([-.a-z0-9]*[a-z0-9])?$/.test(name)) throw new Refuse(`이름이 올바르지 않습니다: ${name}`);
    return { kind, name };
  };
  const cluster = (kind: Kind) => kind === "Node" || kind === "PersistentVolume" || kind === "Namespace" || kind === "StorageClass" || kind === "PriorityClass";
  const find = (kind: Kind, name: string, extra: Record<string, string> = {}) => {
    if (all) throw new Refuse("하나를 고를 때는 -A 대신 -n 을 적으세요.");
    if (!cluster(kind) && !namespace) throw new Refuse(`${kind} 는 네임스페이스에 있습니다. -n 을 적으세요.`);
    const sp = new URLSearchParams({ kind, ...(cluster(kind) ? {} : { namespace }), name, ...extra });
    return { pathname: "/find", search: `?${sp}` };
  };
  const only = (n: number) => {
    if (args.length > n) throw new Refuse(`필요 없는 인자가 있습니다: ${args.slice(n).join(" ")}`);
  };
  const act = (kind: Kind, name: string, action: KubectlAction, extra: Record<string, string> = {}) => find(kind, name, { do: action, ...extra });

  switch (verb) {
    case "get":
    case "describe": {
      const { kind, name } = target(args, verb === "describe");
      if (output === "yaml" && !name) throw new Refuse("-o yaml 은 하나를 고를 때만 받습니다.");
      if (name) return find(kind, name, output === "yaml" ? { view: "yaml" } : {});
      const group = groupOfKind(kind);
      if (!group) throw new Refuse(`${kind} 목록은 아직 화면에 없습니다.`);
      const sp = new URLSearchParams({ kind, ...(namespace && !all ? { namespace } : {}) });
      return { pathname: `/resources/${group.key}`, search: `?${sp}` };
    }
    case "logs": {
      only(1);
      const [first] = args;
      if (!first) throw new Refuse("Pod 이름을 적으세요. 예: logs web-1 -n shop");
      const slash = first.indexOf("/");
      const n = slash < 0 ? first : first.slice(slash + 1);
      if (slash >= 0 && kindOf(first.slice(0, slash)) !== "Pod") throw new Refuse("logs 는 Pod 이름만 받습니다. 워크로드의 로그는 그 Pod 를 열어 보세요.");
      return find("Pod", target([`pod/${n}`], true).name, { view: "logs" });
    }
    case "rollout": {
      const sub = args.shift();
      if (sub !== "restart") throw new Refuse("rollout 은 restart 만 받습니다. 배포 기록은 배포 화면에서 봅니다.");
      const { kind, name } = target(args, true);
      if (!RESTART.has(kind)) throw new Refuse("재시작은 Deployment, StatefulSet, DaemonSet 만 됩니다.");
      return act(kind, name, "restart");
    }
    case "scale": {
      const { kind, name } = target(args, true);
      if (!SCALE.has(kind)) throw new Refuse("크기 조정은 Deployment, StatefulSet, ReplicaSet 만 됩니다.");
      if (replicas === null || !/^\d{1,3}$/.test(replicas)) throw new Refuse("--replicas=N 을 적으세요.");
      return act(kind, name, "scale", { replicas });
    }
    case "delete": {
      const { kind, name } = target(args, true);
      return act(kind, name, "delete");
    }
    case "cordon":
    case "uncordon":
    case "drain": {
      only(1);
      const arg = args[0] ?? "";
      const { kind, name } = target([arg.includes("/") ? arg : `node/${arg}`], true);
      if (kind !== "Node") throw new Refuse(`${verb} 는 노드만 받습니다.`);
      return act("Node", name, verb);
    }
    default:
      throw new Refuse(`${verb} 는 받지 않습니다. 받는 명령: get, describe, logs, rollout restart, scale, delete, cordon, uncordon, drain`);
  }
}

function kindOf(word: string): Kind {
  const lower = word.toLowerCase();
  if (lower === "secret" || lower === "secrets") throw new Refuse("Secret 값은 받은 키만 설정 화면에서 봅니다.");
  const kind = ALIAS[lower] ?? (isKind(word) ? word : undefined);
  if (!kind) throw new Refuse(`모르는 종류입니다: ${word}`);
  return kind;
}
