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

const names = (v: unknown): string => (Array.isArray(v) ? v.map(str).join(", ") : "");
const where = (r: Obj): string => [str(r.namespace), str(r.name)].filter(Boolean).join("/") + (r.sectionName ? ` (${str(r.sectionName)})` : "");

/** 오퍼레이터가 관리하는 종류. 상태만 수집한다. */
const OPERATOR_KINDS: ReadonlySet<string> = new Set(["Cluster", "InferenceService", "Certificate", "Workflow"]);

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
    return [block("quota", "할당량 (사용 / 한도)", [{ rows: pairs(status.hard).map((r) => ({ key: r.key, value: `${str(used[r.key]) || "0"} / ${r.value}` })) }, { title: "적용 범위", rows: rowsOf(["scopes", names(spec.scopes)]) }], true)];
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
    out.push(b && { ...b, note: hidden ? "볼 권한이 없는 키는 빠져 있습니다." : "값은 비밀이 섞일 수 있어 저장하지 않습니다. 로그인 기능이 생기면 권한이 있는 사람만 눌러서 볼 수 있게 할 예정입니다." });
  }

  out.push(...platformBlocks(kind, spec, status));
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
