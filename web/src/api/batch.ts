/**
 * 같은 순간에 나가는 조회를 요청 하나로 묶는다 (GET /api/v1/batch). 답은 끝난 것부터 한 줄씩 오므로
 * 느린 조회가 다른 카드를 붙잡지 않는다. 부르는 쪽은 묶였는지 모른다.
 */

/** 묶음이 받는 조회 (백엔드 api.Server.Routes 의 GET). 다른 서버가 맡는 경로와, 몇 초씩 걸리는 비용 전체 집계는 따로 보낸다. */
const BATCHED = /^\/(meta|namespaces|resources|usage|rollouts|graph|problems|events|changes|incidents|timeline|security|quarantine|network\/flows|cluster\/info|catalog|integrations)([/?]|$)|^\/cost\?(.*&)?part=requests(&|$)/;
const MAX = 32;
/** 주소가 이보다 길면 나눈다 (앞단 서버의 주소 길이 제한) */
const MAX_URL = 6000;

interface Item {
  path: string;
  signal?: AbortSignal;
  resolve: (r: Response) => void;
  reject: (e: unknown) => void;
}

let base: string | null = null;
let queue: Item[] = [];

/** 묶기를 켠다. 켜지 않으면 모두 따로 보낸다 (시험, 데모). */
export function enableBatch(apiBase: string | null): void {
  base = apiBase;
}

const aborted = () => new DOMException("취소됨", "AbortError");
const HEADERS = { Accept: "application/json" };

/** 조회 하나를 보낸다. path 는 /api/v1 아래의 경로와 질의. */
export function fetchGet(apiBase: string, path: string, signal?: AbortSignal): Promise<Response> {
  // wait= 는 오래 기다리는 조회라 묶지 않는다
  if (base === null || !BATCHED.test(path) || path.includes("wait=")) return fetch(`${apiBase}${path}`, { signal, headers: HEADERS });
  return new Promise((resolve, reject) => {
    if (queue.length === 0) setTimeout(flush, 0);
    queue.push({ path, signal, resolve, reject });
  });
}

function flush(): void {
  const items = queue;
  queue = [];
  let part: Item[] = [];
  let size = 0;
  const cut = () => {
    if (part.length > 0) void send(part);
    part = [];
    size = 0;
  };
  for (const it of items) {
    if (it.signal?.aborted) {
      it.reject(aborted());
      continue;
    }
    const n = encodeURIComponent(it.path).length + 3;
    if (part.length === MAX || size + n > MAX_URL) cut();
    part.push(it);
    size += n;
  }
  cut();
}

const alone = (it: Item) => void fetch(`${base ?? "/api/v1"}${it.path}`, { signal: it.signal, headers: HEADERS }).then(it.resolve, it.reject);

async function send(items: Item[]): Promise<void> {
  if (items.length === 1) return items.forEach(alone);
  const ctl = new AbortController();
  const left = new Map(items.entries());
  // 취소된 조회는 바로 놓아 주고, 모두 취소됐으면 묶음도 끊는다
  const drops = items.map((it, i) => {
    const drop = () => {
      if (!left.delete(i)) return;
      it.reject(aborted());
      if (left.size === 0) ctl.abort();
    };
    it.signal?.addEventListener("abort", drop, { once: true });
    return drop;
  });
  const take = (line: string) => {
    if (!line.startsWith("data: ")) return;
    const { i, status, body } = JSON.parse(line.slice(6)) as { i: number; status: number; body: unknown };
    const it = left.get(i);
    if (!it) return;
    left.delete(i);
    it.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response);
  };
  try {
    const res = await fetch(`${base ?? "/api/v1"}/batch?${new URLSearchParams(items.map((it) => ["q", it.path])).toString()}`, { signal: ctl.signal, headers: HEADERS });
    if (res.status === 404 || !res.body) {
      // 묶음을 모르는 서버 (배포 중의 옛 백엔드): 이번 것은 따로 보낸다
      const rest = [...left.values()];
      left.clear();
      rest.forEach(alone);
      return;
    }
    if (!res.ok) {
      // 로그인이나 권한이 없으면 모두 같은 답을 받는다
      const text = await res.text();
      for (const it of left.values()) it.resolve(new Response(text, { status: res.status }));
      left.clear();
      return;
    }
    const reader = res.body.getReader();
    const text = new TextDecoder();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      rest += done ? text.decode() : text.decode(value, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      lines.forEach(take);
      if (done) break;
    }
    if (left.size > 0) throw new TypeError("답이 끝까지 오지 않았다");
  } catch (e) {
    for (const it of left.values()) it.reject(e);
    left.clear();
  } finally {
    drops.forEach((drop, i) => items[i]?.signal?.removeEventListener("abort", drop));
  }
}
