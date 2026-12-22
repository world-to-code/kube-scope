// 배포 기록: 결과를 정하고, 바뀐 것과 경과를 말로 옮긴다.
import type { Incident, Rollout, RolloutChange, RolloutSync, Status, StoryDeploy, StoryResponse } from "../api/types";
import type { Moment } from "./incidentDetail";
import { SPEC_LABEL, headline } from "./incidents";
import { actorLabel, changedKeysText, formatElapsed, shortRevision } from "./replay";
import { parseTime } from "./time";

const MIN = 60_000;
const HOUR = 60 * MIN;
/** 끝난 기록이 없어도 이만큼은 진행 중으로 본다 */
const RUNNING_MS = 15 * MIN;

export const SPANS = [
  { key: "1h", ms: HOUR, label: "1시간" },
  { key: "6h", ms: 6 * HOUR, label: "6시간" },
  { key: "24h", ms: 24 * HOUR, label: "24시간" },
] as const;
export const DEFAULT_SPAN = "6h";

/** 새 ReplicaSet 배포와 Argo CD 동기화를 한 모양으로 */
export type Entry = { id: string; at: string } & ({ rollout: Rollout; sync: null } | { rollout: null; sync: RolloutSync });

export const rolloutId = (r: Rollout) => `${r.replicaSet.uid}@${r.startedAt}`;

/** 최신 먼저 */
export function entriesOf(items: readonly Rollout[], syncs: readonly RolloutSync[]): Entry[] {
  return [
    ...items.map((r): Entry => ({ id: rolloutId(r), at: r.startedAt, rollout: r, sync: null })),
    ...syncs.map((s): Entry => ({ id: `${s.application.uid}@${s.deployedAt}`, at: s.deployedAt, rollout: null, sync: s })),
  ].sort((a, b) => (parseTime(b.at) ?? 0) - (parseTime(a.at) ?? 0));
}

/** 번호에 적힌 시각. 모르는 모양이면 null */
export function timeOfId(id: string): number | null {
  const cut = id.lastIndexOf("@");
  return cut < 0 ? null : parseTime(id.slice(cut + 1));
}

export type Outcome = "trouble" | "done" | "replaced" | "running" | "unknown";

export interface Result {
  outcome: Outcome;
  /** 짧은 말: "1분 3초", "진행 중" */
  text: string;
  status: Status;
  /** 배포 뒤 한 시간 안, 다음 배포 전에 시작된 장애 (시작 순) */
  incidents: Incident[];
}

export function resultOf(r: Rollout, all: readonly Rollout[], incidents: readonly Incident[], now: number): Result {
  const start = parseTime(r.startedAt) ?? now;
  const end = parseTime(r.finishedAt);
  const next = Math.min(Infinity, ...all.filter((x) => x.workload.uid === r.workload.uid).map((x) => parseTime(x.startedAt) ?? 0).filter((t) => t > start));
  // 관측 시각이 조금 앞설 수 있어 1초는 봐준다
  const after = incidents
    .filter((i) => {
      const t = parseTime(i.start) ?? 0;
      return i.root.uid === r.workload.uid && t >= start - 1000 && t <= start + HOUR && t < next;
    })
    .sort((a, b) => (parseTime(a.start) ?? 0) - (parseTime(b.start) ?? 0));
  const finished = end !== null && end <= next;
  if (after.length > 0) return { outcome: "trouble", text: finished ? formatElapsed(Math.max(0, end - start)) : "끝나지 않음", status: after.some((i) => i.end === null) ? "error" : "degraded", incidents: after };
  if (finished) return { outcome: "done", text: formatElapsed(Math.max(0, end - start)), status: "healthy", incidents: after };
  if (next !== Infinity) return { outcome: "replaced", text: "다음 배포로 바뀜", status: "unknown", incidents: after };
  if (now - start < RUNNING_MS) return { outcome: "running", text: "진행 중", status: "pending", incidents: after };
  return { outcome: "unknown", text: "완료 기록 없음", status: "unknown", incidents: after };
}

// ---- 바뀐 것 ----

function splitImage(image: string): { repo: string; tag: string; digest: string } {
  const [path = image, digest = ""] = image.split("@");
  const slash = path.lastIndexOf("/");
  const colon = path.indexOf(":", slash + 1);
  return colon < 0 ? { repo: path, tag: "", digest } : { repo: path.slice(0, colon), tag: path.slice(colon + 1), digest };
}

const shortTag = (t: string) => (/^[0-9a-f]{40}$/.test(t) ? t.slice(0, 7) : t);
const shortDigest = (d: string) => (d.split(":").pop() ?? d).slice(0, 7);

/** 바뀐 것 하나를 이름과 앞뒤 값으로. 이미지는 저장소가 같으면 달라진 쪽(태그, 태그가 같으면 다이제스트)만 견준다. */
export function changeParts(c: RolloutChange): { label: string; name: string; from: string; to: string } {
  const label = SPEC_LABEL[c.what] ?? c.what;
  if (c.what !== "image") return { label, name: c.container ?? "", from: c.from || "없음", to: c.to || "없음" };
  const [a, b] = [splitImage(c.from), splitImage(c.to)];
  const last = (repo: string) => repo.split("/").pop() ?? repo;
  if (a.repo !== b.repo) return { label, name: "", from: `${last(a.repo)}:${shortTag(a.tag) || shortDigest(a.digest)}`, to: `${last(b.repo)}:${shortTag(b.tag) || shortDigest(b.digest)}` };
  const tags = a.tag !== b.tag;
  return { label, name: last(b.repo), from: (tags ? shortTag(a.tag) : shortDigest(a.digest)) || "없음", to: (tags ? shortTag(b.tag) : shortDigest(b.digest)) || "없음" };
}

/** 목록의 한 줄: "이미지 catalog 1.4.2 → 1.4.3 외 1개". 바뀐 것을 모르거나 없으면 "" */
export function changesText(changes: readonly RolloutChange[] | null | undefined): string {
  const first = changes?.[0];
  if (!first) return "";
  const p = changeParts(first);
  return `${p.label}${p.name ? ` ${p.name}` : ""} ${p.from} → ${p.to}${(changes?.length ?? 0) > 1 ? ` 외 ${(changes?.length ?? 0) - 1}개` : ""}`;
}

/** 사람이 읽을 커밋: 앱 저장소의 원본 커밋을 앞세운다. */
export function commitOf(d: StoryDeploy | undefined): { sha: string; title: string; pull: number | null } | null {
  if (!d) return null;
  const c = d.commit?.source ?? d.commit;
  return { sha: shortRevision(c?.sha ?? d.revision), title: c?.title ?? "", pull: c?.pulls[0]?.number ?? null };
}

export function entryMatches(e: Entry, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  const names = e.rollout ? [e.rollout.workload, e.rollout.replicaSet] : [e.sync.application, ...e.sync.changed];
  return names.some((n) => `${n.namespace}/${n.name}`.toLowerCase().includes(q));
}

// ---- 경과 ----

/** 배포는 몇 초 사이의 일이라 초까지 적는다: "20초 전", "1분 3초 뒤" */
export function sinceStart(at: string, start: string): string {
  const d = (parseTime(at) ?? 0) - (parseTime(start) ?? 0);
  return Math.abs(d) < 1000 ? "" : `${formatElapsed(Math.abs(d))} ${d < 0 ? "전" : "뒤"}`;
}

const CONTROLLERS = /controller|kubelet|scheduler|^argocd|^kube-/;

/** 배포 하나의 경과: 앞의 설정 변경, 시작, 새 Pod 준비, 예전 Pod 종료, 완료, 장애. */
export function rolloutMoments(r: Rollout, res: Result, story: StoryResponse | undefined): Moment[] {
  const out: Moment[] = [];
  const add = (m: Omit<Moment, "when">) => out.push({ ...m, when: m.kind === "deploy" ? "" : sinceStart(m.at, r.startedAt) });
  const start = parseTime(r.startedAt) ?? 0;
  const end = parseTime(r.finishedAt);

  const seen = new Set<string>();
  for (const s of story?.steps ?? []) {
    const key = `${s.type}-${s.object.uid}-${s.source}`;
    if (seen.has(key)) continue;
    if (s.type === "config") add({ key, at: s.at, kind: "change", title: `ConfigMap ${s.object.name} 의 값 바뀜`, detail: `바뀐 키: ${changedKeysText(s)}` });
    else if (s.type === "edit" && !CONTROLLERS.test(s.source)) add({ key, at: s.at, kind: "change", title: `${actorLabel(s.source)} 로 직접 수정`, detail: "Git(Argo CD)을 거치지 않은 변경입니다." });
    else continue;
    seen.add(key);
  }
  add({ key: "start", at: r.startedAt, kind: "deploy", title: "배포 시작", detail: `새 ReplicaSet ${r.replicaSet.name}` });

  const pods = (story?.members ?? []).filter((m) => m.kind === "Pod");
  const fresh = pods.filter((p) => p.owner === r.replicaSet.uid);
  const ready = fresh.flatMap((p) => p.phases.filter((x) => x.name === "ready").map((x) => x.at)).sort((a, b) => (parseTime(a) ?? 0) - (parseTime(b) ?? 0));
  const [first, last] = [ready[0], ready.at(-1)];
  if (first && last) {
    const all = ready.length >= fresh.length;
    if (first !== last) add({ key: "ready1", at: first, kind: "step", title: "첫 새 Pod 준비됨" });
    add({ key: "ready", at: last, kind: "step", title: all ? `새 Pod ${ready.length}개 모두 준비됨` : `새 Pod ${fresh.length}개 중 ${ready.length}개 준비됨` });
  }
  const gone = pods.filter((p) => p.owner !== r.replicaSet.uid && (parseTime(p.deletedAt) ?? 0) > start);
  const lastGone = gone.map((p) => p.deletedAt ?? "").sort((a, b) => (parseTime(a) ?? 0) - (parseTime(b) ?? 0)).at(-1);
  if (lastGone) add({ key: "gone", at: lastGone, kind: "step", title: `예전 Pod ${gone.length}개 종료됨` });

  res.incidents.forEach((i) => add({ key: `i${i.id}`, at: i.start, kind: "start", title: "장애 시작", detail: headline(i), href: `/incidents/${encodeURIComponent(i.id)}` }));
  if (end !== null && res.outcome !== "replaced") add({ key: "end", at: r.finishedAt ?? "", kind: "end", title: "배포 완료" });

  const t = (m: Moment) => parseTime(m.at) ?? 0;
  return out.map((m, i) => ({ m, i })).sort((a, b) => t(a.m) - t(b.m) || a.i - b.i).map((x) => x.m);
}

/** 배포를 적용한 도구: Argo CD 앱이나 Flux 의 Kustomization·HelmRelease. */
export function deployer(app: { kind: string }): { label: string; sync: string } {
  if (app.kind === "Kustomization") return { label: "Flux Kustomization", sync: "Flux 적용" };
  if (app.kind === "HelmRelease") return { label: "Flux HelmRelease", sync: "Flux 적용" };
  return { label: "Argo CD 앱", sync: "Argo CD 동기화" };
}
