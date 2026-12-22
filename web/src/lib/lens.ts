import type { Kind, LensKind } from "../api/types";
import raw from "./lenses.json" with { type: "json" };

/**
 * 렌즈: 생태계 프로젝트(Istio, Linkerd, Flux, KEDA 등)의 리소스를 표 한 줄로 더한다.
 * 같은 표(internal/lens/lenses.json 의 사본)를 에이전트, 백엔드, 웹이 읽는다. 프로젝트마다 화면 코드를 쓰지 않는다.
 */
export type LensRole = "route" | "mesh" | "deploy" | "source" | "scale" | "cert" | "secret" | "observe" | "backup" | "data" | "serverless" | "node";

export interface LensDef {
  group: string;
  versions: string[];
  resource: string;
  kind: string;
  as?: string;
  cluster?: boolean;
  project: string;
  role: LensRole;
  /** 관계 그래프에서 빌릴 윤곽: 기본 종류 이름, 또는 split(갈라지는 판), exit(바깥으로 나가는 판) */
  shape: string;
  /** 관계 그래프 배지의 약칭 (모든 종류에서 서로 다르다) */
  short: string;
  label: string;
  keep: string[];
  columns?: { key: string; label: string }[];
}

export const LENSES = raw as LensDef[];

export const lensKind = (l: LensDef) => (l.as ?? l.kind) as LensKind;

const BY_KIND = new Map<string, LensDef>(LENSES.map((l) => [lensKind(l), l]));

/** 렌즈 종류면 그 렌즈 */
export const lensOf = (kind: string): LensDef | undefined => BY_KIND.get(kind);

/** 역할의 이름과 놓는 자리 (왼쪽 메뉴 묶음, 그래프의 열) */
export const ROLE: Record<LensRole, { label: string; group: "workloads" | "network" | "config" | "storage" | "operators" | "cluster"; tier: number }> = {
  route: { label: "요청 경로", group: "network", tier: 0 },
  mesh: { label: "통신 보안", group: "network", tier: 2 },
  deploy: { label: "배포", group: "cluster", tier: 0 },
  source: { label: "소스", group: "cluster", tier: 3 },
  scale: { label: "자동 확장", group: "config", tier: 0 },
  cert: { label: "인증서", group: "config", tier: 3 },
  secret: { label: "비밀", group: "config", tier: 2 },
  observe: { label: "관측", group: "operators", tier: 2 },
  backup: { label: "백업", group: "storage", tier: 3 },
  data: { label: "데이터", group: "storage", tier: 0 },
  serverless: { label: "서버리스", group: "workloads", tier: 0 },
  node: { label: "노드", group: "cluster", tier: 3 },
};

const ROLE_ORDER = Object.keys(ROLE) as LensRole[];

/** 역할 순서로 늘어놓은 렌즈 종류 */
export const LENS_KINDS: readonly LensKind[] = [...LENSES].sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role)).map(lensKind);

/** 렌즈 종류마다 값을 만든다 (Record<Kind, …> 표에 펼쳐 넣는다). */
export function lensRecord<T>(f: (l: LensDef) => T): Record<LensKind, T> {
  return Object.fromEntries(LENSES.map((l) => [lensKind(l), f(l)])) as Record<LensKind, T>;
}

/** 그래프 배지에 쓰는 짧은 이름: 대문자 머리글 (VirtualService → VS). 대문자가 하나면 앞 네 글자. */
export function lensShort(l: LensDef): string {
  return l.short;
}

/** 화면의 종류 이름. 다른 종류와 이름이 같은 것은 프로젝트를 붙인다 (Gateway (Istio)). */
export function lensLabel(kind: string): string | undefined {
  const l = lensOf(kind);
  if (!l) return undefined;
  return l.as ? `${l.kind} (${l.project})` : l.kind;
}

export const isLensKind = (kind: Kind | string): kind is LensKind => BY_KIND.has(kind);

/** 역할이 이것들인 렌즈 종류 */
export const lensKindsOf = (roles: readonly LensRole[]): LensKind[] => LENSES.filter((l) => roles.includes(l.role)).map(lensKind);
