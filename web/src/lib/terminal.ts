import { getCluster } from "./cluster";
/** 터미널을 열 컨테이너. */
export interface TerminalTarget {
  namespace: string;
  name: string;
  uid: string;
  container: string;
  /** kubectl 터미널의 기본 네임스페이스. */
  context?: string;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalLink {
  input: (data: Uint8Array) => void;
  resize: (size: TerminalSize) => void;
  close: () => void;
}

/** 서버가 메시지 하나로 받는 크기(64KiB)보다 작게 나눈다. */
const CHUNK = 32 * 1024;

const ENDED: Record<string, string> = {
  ended: "셸이 끝났습니다.",
  not_registered: "KubeScope 사용자로 등록되지 않은 계정입니다.",
  too_many: "터미널을 너무 많이 열었습니다. 다른 터미널을 닫고 다시 여세요.",
  bad_request: "터미널을 열 수 없는 대상이거나 화면 크기가 올바르지 않습니다.",
  forbidden: "이 Pod에 터미널로 접속할 권한이 없습니다.",
  not_found: "대상을 찾을 수 없습니다.",
  kubernetes_forbidden: "쿠버네티스 권한(RBAC)으로는 이 Pod에 접속할 수 없습니다.",
  policy_denied: "클러스터의 정책이 접속을 막았습니다.",
  access_lost: "로그인 상태나 권한이 바뀌어 터미널을 닫고 화면을 지웠습니다.",
  record_failed: "입력한 명령을 감사 기록에 남기지 못해 그 명령은 보내지 않고 터미널을 닫았습니다.",
  gone: "Pod가 없어졌거나 다시 만들어졌습니다.",
  rejected: "이 컨테이너에 접속할 수 없습니다. 실행 중인지 확인하세요.",
  no_shell: "셸을 시작하지 못했습니다. 컨테이너에 sh가 없거나 실행 중이 아닐 수 있습니다.",
  idle: "15분 동안 입력이 없어 닫았습니다.",
  timeout: "터미널은 한 번에 1시간까지입니다. 다시 여세요.",
  limit: "한 번에 받을 수 있는 출력(64MiB)을 넘어 닫았습니다.",
  shutdown: "서버가 다시 시작되어 닫혔습니다. 잠시 뒤 다시 여세요.",
  unavailable: "접속하지 못했거나 권한을 다시 확인하지 못해 닫았습니다.",
  lost: "연결이 끊겼습니다. 로그인 상태와 네트워크를 확인하고 다시 여세요.",
};

export const endText = (reason: string): string => ENDED[reason] ?? "터미널이 닫혔습니다.";

/** 권한 때문에 끝났으면 화면에 남은 것도 지운다. */
export const mustClear = (reason: string): boolean => ["access_lost", "kubernetes_forbidden", "policy_denied", "forbidden", "not_found", "not_registered"].includes(reason);

/**
 * 서버에 연결한다. 대상은 주소가 아니라 첫 메시지로 보낸다 (주소는 프록시의 기록에 남는다).
 * onEnd 는 한 번만 부르고, close 를 부른 뒤에는 아무것도 부르지 않는다.
 */
export function connectTerminal(
  target: TerminalTarget,
  size: TerminalSize,
  on: { ready: () => void; output: (data: Uint8Array) => void; end: (reason: string) => void },
): TerminalLink {
  const cluster = getCluster(); // 다른 클러스터를 고른 채면 서버가 거절한다
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/v1/live/pods/exec${cluster ? `?cluster=${encodeURIComponent(cluster)}` : ""}`);
  ws.binaryType = "arraybuffer";
  let done = false;
  let ready = false;
  let latest = size;
  const end = (reason: string) => {
    if (done) return;
    done = true;
    ws.close();
    on.end(reason);
  };
  ws.onopen = () => ws.send(JSON.stringify({ ...target, ...latest }));
  ws.onclose = () => end("lost");
  ws.onmessage = (e: MessageEvent<unknown>) => {
    if (done) return;
    if (e.data instanceof ArrayBuffer) {
      on.output(new Uint8Array(e.data));
      return;
    }
    let event: { ready?: unknown; end?: unknown };
    try {
      event = JSON.parse(String(e.data)) as typeof event;
    } catch {
      end("lost");
      return;
    }
    if (typeof event.end === "string") end(event.end);
    else if (event.ready === true) {
      ready = true;
      on.ready();
    }
  };
  return {
    input: (data) => {
      if (done || !ready) return;
      for (let i = 0; i < data.length; i += CHUNK) ws.send(data.slice(i, i + CHUNK));
    },
    resize: (next) => {
      latest = next;
      if (!done && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(next));
    },
    close: () => {
      done = true;
      ws.close();
    },
  };
}
