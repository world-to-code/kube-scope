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
}

export interface DetailGroup {
  title?: string;
  rows: DetailRow[];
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
    const bad = status === badWhen && !finished && !/^(Complete|SuccessCriteriaMet|Suspended|FailureTarget)$/.test(type);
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

function containerGroups(spec: Obj, status: Obj): DetailGroup[] {
  const byName = new Map(list(status.containerStatuses).map((s) => [str(s.name), s]));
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
    for (const n of names) rows.push({ key: `${n} 요청 / 제한`, value: `${str(requests[n]) || "없음"} / ${str(limits[n]) || "없음"}` });
    if (names.length === 0) rows.push({ key: "요청 / 제한", value: "지정하지 않음" });
    return { title: str(c.name), rows };
  });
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
    const keys = (v: unknown, value: string): DetailRow[] => (Array.isArray(v) ? v.map((k) => ({ key: str(k), value, raw: str(k) })) : []);
    const b = block("config-keys", "데이터 키", [{ rows: [...keys(d.dataKeys, "텍스트"), ...keys(d.binaryDataKeys, "바이너리")] }], true);
    out.push(b && { ...b, note: "값은 비밀이 섞일 수 있어 저장하지 않습니다. 로그인 기능이 생기면 권한이 있는 사람만 눌러서 볼 수 있게 할 예정입니다." });
  }

  out.push(block("containers", "컨테이너", containerGroups(spec, status), true));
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
      meta.annotationsDropped === true ? "내용이 너무 커서 수집하지 않았습니다." : hasMeta ? "어노테이션이 없습니다." : undefined,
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
