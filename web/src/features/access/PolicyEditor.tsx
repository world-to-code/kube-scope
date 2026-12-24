import { useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { catalogKindsQuery, metaQuery } from "../../api/queries";
import type { AccessGrant, AccessMe, AccessPermission, AccessPreview, AccessScope, AccessStatement, AccessUnit } from "../../api/types";
import { Combobox } from "../../components/Combobox";
import { YamlEditor } from "../../components/YamlEditor";
import { Toggle } from "../../components/States";
import { ANY, fitsResource, givable, grantScopeText, heldAt, unitRows, without } from "../../lib/access";
import { errorMessage } from "../../lib/errors";
import { suggestPolicy, type PolicyHints } from "../../lib/policyComplete";
import { ASSIGN_NS, clusterScope, emptyCluster, formatPolicy, inUnit, target, isCluster, missing, parsePolicy, PROTECTED, policyExamples, toDocument, UNSET, type PolicyFormat } from "../../lib/policy";
import { QUICK_MAX } from "../../lib/quickGrant";
import { useChange } from "../../lib/useChange";
import { emptyQuick, useQuickGrant, type QuickState } from "../../lib/useQuickGrant";
import { BUTTON, Failure, FIELD, PRIMARY } from "./parts";
import { QuickGrant } from "./QuickGrant";
import { TargetFields } from "./TargetFields";

type Mode = "quick" | "form" | PolicyFormat;
const MODES: ReadonlyArray<{ mode: Mode; label: string; hint: string }> = [
  { mode: "quick", label: "한 번에 고르기", hint: "네임스페이스, 종류, 동작을 여러 개 골라 한꺼번에 줍니다" },
  { mode: "form", label: "하나씩 고르기", hint: "대상마다 이름, 워크로드, 키까지 자세히 정합니다. 쿠버네티스·관리 권한도 여기서 줍니다" },
  { mode: "yaml", label: "YAML", hint: "글로 쓰거나 붙여 넣습니다. 쓰는 자리에 맞는 값을 추천합니다" },
  { mode: "json", label: "JSON", hint: "글로 쓰거나 붙여 넣습니다. 쓰는 자리에 맞는 값을 추천합니다" },
];
const RESULT: Record<AccessPreview["result"], string> = {
  ok: "줄 수 있음",
  forbidden: "줄 권한이 없음",
  invalid: "올바르지 않음",
};

const isManagement = (s: AccessStatement) => s.resources[0]?.unit !== undefined;

function headline(give: number, take: number): string {
  if (take === 0) return `이 권한 ${give}개를 줍니다`;
  if (give === 0) return `이 권한 ${take}개를 거둡니다`;
  return `${give}개를 주고 ${take}개를 거둡니다`;
}

function summary(give: number, take: number): string {
  if (take === 0) return `권한 ${give}개 주기`;
  if (give === 0) return `권한 ${take}개 거두기`;
  return `${give}개 주고 ${take}개 거두기`;
}

const SAMPLE = `statements:
  - actions:          # 허용할 동작 (아래 표)
      - resource.view
      - pod.logs
    resources:        # 대상. 동작마다 맞는 종류에만 씁니다
      - namespace: demo
        resource: pods
        owner: apps/deployments/web   # web 이 만든 Pod
      - namespace: demo
        group: apps
        resource: deployments
        name: web
    expires: 2026-12-31T09:00:00Z     # 바꾸는 동작은 꼭`;

const FIELDS: ReadonlyArray<readonly [string, string, string]> = [
  ["namespace", "네임스페이스. * 가 들어가면 패턴이고 나중에 생기는 것도 들어갑니다. 네임스페이스가 없는 종류는 빈 값", 'demo, team-*, "*"'],
  ["group", "API 그룹. 기본 그룹(Pod, Service 등)이면 뺍니다", "apps, batch"],
  ["resource", "종류의 복수형 이름", 'pods, deployments, "*"'],
  ["name", "이름. owner 와 함께 쓸 수 없습니다", 'web, web-*, "*"'],
  ["owner", "이 워크로드가 만든 것 (다시 만들어져도 이어짐). 워크로드 자신은 들어가지 않습니다", "apps/deployments/web"],
  ["key", "ConfigMap·Secret 키. 키를 나누는 동작에만 씁니다", 'app.yaml, "*"'],
  ["expires", "만료 시각 (UTC). 바꾸는 동작은 꼭 적고 30일까지", "2026-12-31T09:00:00Z"],
  ["delegable", "받은 사람이 다시 나눠 줄 수 있게", "true"],
  ["unit", "관리 영역 ID. 관리 권한에만 쓰고 다른 항목과 함께 쓸 수 없습니다", "(추천 목록에서 고르기)"],
];

/** 서버의 시각을 datetime-local 의 값(내 시간대)으로. */
function localTime(iso: string | undefined): string {
  if (!iso) return "";
  const at = new Date(iso);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** 쿠버네티스 권한의 대상. 네임스페이스 전체이고 더 좁힐 수 없다. */
function NamespaceField({ scope, label, assign, onChange }: { scope: AccessScope; label: string; assign: boolean; onChange: (next: AccessScope) => void }) {
  const meta = useQuery(metaQuery(null));
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm font-semibold text-ink-2">
      네임스페이스
      <Combobox
        label={`${label} 네임스페이스`}
        placeholder="고르거나 입력 (team-* 가능)"
        free
        value={scope.namespace === UNSET ? "" : scope.namespace}
        options={[
          ...(assign ? [{ value: ASSIGN_NS, label: "할당할 때 정함", note: "역할을 줄 때 고른 네임스페이스" }] : []),
          { value: ANY, label: "모든 네임스페이스" },
          ...(meta.data?.namespaces ?? []).filter((ns) => ns && !PROTECTED.includes(ns)).map((ns) => ({ value: ns, label: ns })),
        ]}
        onChange={(v) => onChange(clusterScope(v || UNSET))}
      />
    </div>
  );
}

export function StatementFields({ value, index, offered, units, held, dropped, canRevoke, forRole = false, onHeld, onChange, onRemove }: {
  value: AccessStatement;
  index: number;
  offered: readonly AccessPermission[];
  units: readonly AccessUnit[];
  /** 이 대상에 이미 있는 권한 (동작 → 권한) */
  held: ReadonlyMap<string, AccessGrant>;
  /** 거두기로 표시한 권한의 ID */
  dropped: ReadonlySet<string>;
  canRevoke: boolean;
  /** 역할의 항목: 만료는 할당이 정하고, 네임스페이스를 할당할 때 정할 수 있다 */
  forRole?: boolean;
  onHeld: (grant: AccessGrant, keep: boolean) => void;
  onChange: (next: AccessStatement) => void;
  onRemove: (() => void) | null;
}) {
  const actionsId = useId();
  const management = isManagement(value);
  const cluster = isCluster(value, offered);
  const shown = offered.filter(
    (p) => p.management === management && (p.cluster ?? false) === cluster && (management || cluster || value.actions.includes(p.id) || value.resources.every((r) => !r.resource || fitsResource(p, `${r.group}/${r.resource}`))),
  );
  const keyed = value.actions.some((a) => offered.find((p) => p.id === a)?.keyed);
  const setResources = (resources: AccessScope[]) => onChange({ ...value, resources });
  // 키까지 나누는 동작과 아닌 동작은 대상의 모양이 달라 한 묶음에 넣을 수 없다.
  const toggle = (p: AccessPermission, on: boolean) => {
    const keep = value.actions.filter((a) => a !== p.id && (!on || (offered.find((v) => v.id === a)?.keyed ?? false) === p.keyed));
    const actions = on ? [...keep, p.id] : keep;
    const needsKey = actions.some((a) => offered.find((v) => v.id === a)?.keyed);
    onChange({
      ...value,
      actions,
      resources: needsKey
        ? value.resources.map((r) => without(r, "owner"))
        : value.resources.map((r) => without(r, "key")),
    });
  };
  return (
    <section aria-label={`권한 묶음 ${index + 1}`} className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-bold text-ink">{management ? "사용자와 그룹 관리" : cluster ? "쿠버네티스 권한 (RBAC)" : "리소스"}</h4>
        {onRemove ? (
          <button type="button" aria-label={`권한 묶음 ${index + 1} 빼기`} onClick={onRemove} className={BUTTON}>
            빼기
          </button>
        ) : null}
      </div>
      {cluster ? (
        <p className="text-sm text-ink-2">
          값, 로그, YAML 을 읽거나 워크로드를 바꾸려면 KubeScope 권한과 이 권한이 모두 있어야 합니다. 이 권한만으로는 KubeScope 에 아무것도 보이지 않습니다. 받은 사람의 신원에 고른 동작의 권한이 네임스페이스 전체에 생기고, 이름이나 키로 좁히는 일은 KubeScope 권한이 합니다.
        </p>
      ) : null}
      <div className="grid gap-x-6 gap-y-2 border-t border-line pt-4 md:grid-cols-[148px_minmax(0,1fr)]">
        <h5 className="text-sm font-bold text-ink">{management ? "관리 영역" : cluster ? "네임스페이스" : "대상"}</h5>
        <div className="flex min-w-0 flex-col gap-2">
      {value.resources.map((r, i) => (
        <div key={i} className={value.resources.length > 1 ? "flex flex-col gap-2 rounded-md border border-line p-3" : "flex flex-col gap-2"}>
          {value.resources.length > 1 ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-ink-3">{`대상 ${i + 1}`}</span>
              <button type="button" aria-label={`대상 ${i + 1} 빼기`} onClick={() => setResources(value.resources.filter((_, j) => j !== i))} className="h-7 rounded px-2 text-xs font-semibold text-ink-2 hover:bg-raised hover:text-ink">
                빼기
              </button>
            </div>
          ) : null}
          {management ? (
            <label className="flex flex-col gap-1 text-sm font-semibold text-ink-2">
              관리 영역
              <select value={r.unit} onChange={(e) => setResources(value.resources.map((v, j) => (j === i ? { ...v, unit: e.target.value } : v)))} className={`${FIELD} font-normal`}>
                <option value="">선택하세요</option>
                {unitRows(units).map(({ unit, depth }) => (
                  <option key={unit.id} value={unit.id}>
                    {"　".repeat(depth) + unit.name}
                  </option>
                ))}
              </select>
            </label>
          ) : cluster ? (
            <NamespaceField scope={r} label={`대상 ${i + 1}`} assign={forRole} onChange={(next) => setResources(value.resources.map((v, j) => (j === i ? next : v)))} />
          ) : (
            <TargetFields scope={r} keyed={keyed} label={`대상 ${i + 1}`} assign={forRole} onChange={(next) => setResources(value.resources.map((v, j) => (j === i ? next : v)))} />
          )}
        </div>
      ))}
      <button type="button" onClick={() => setResources([...value.resources, management ? inUnit() : cluster ? clusterScope(UNSET) : target()])} className={`${BUTTON} self-start`}>
        대상 추가
      </button>
        </div>
      </div>

      <div role="group" aria-labelledby={actionsId} className="grid gap-x-6 gap-y-2 border-t border-line pt-4 md:grid-cols-[148px_minmax(0,1fr)]">
        <h5 id={actionsId} className="text-sm font-bold text-ink">허용할 동작</h5>
        <div className="min-w-0">
        {held.size > 0 ? (
          <p className="mb-2 text-xs text-ink-3">
            {canRevoke ? "이 대상에 이미 받은 권한은 체크된 채로 나옵니다. 체크를 풀면 저장할 때 거둡니다." : "이 대상에 이미 받은 권한은 체크된 채로 나옵니다. 거둘 권한은 없습니다."}
          </p>
        ) : null}
        <div className="grid gap-x-4 sm:grid-cols-2">
          {shown.map((p) => {
            const g = held.get(p.id);
            if (g) {
              const keep = !dropped.has(g.id ?? "");
              return (
                <label key={p.id} className="flex min-h-8 items-center gap-2 text-sm text-ink">
                  <input type="checkbox" checked={keep} disabled={!canRevoke} onChange={(e) => onHeld(g, e.target.checked)} />
                  <span className={keep ? "" : "text-ink-3 line-through"}>{p.label}</span>
                  <span className={`rounded-full px-1.5 py-px text-2xs font-bold ${keep ? "bg-raised text-ink-2" : "bg-st-error-soft text-st-error"}`}>{keep ? "받은 권한" : "거둘 예정"}</span>
                </label>
              );
            }
            return (
              <label key={p.id} className="flex min-h-8 items-center gap-2 text-sm text-ink">
                <input type="checkbox" checked={value.actions.includes(p.id)} onChange={(e) => toggle(p, e.target.checked)} />
                {p.label}
                {value.actions.includes(p.id) && !forRole ? <span className="rounded-full bg-accent-soft px-1.5 py-px text-2xs font-bold text-accent">새로 줌</span> : null}
                {forRole && p.change ? <span className="rounded-full bg-st-degraded-soft px-1.5 py-px text-2xs font-bold text-st-degraded">바꿈 · 할당할 때 만료 필수</span> : null}
              </label>
            );
          })}
        </div>
        </div>
      </div>

      <div className="grid gap-x-6 gap-y-2 border-t border-line pt-4 md:grid-cols-[148px_minmax(0,1fr)]">
        <h5 className="text-sm font-bold text-ink">{forRole ? "나눠 주기" : "언제까지"}</h5>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        {forRole ? null : (
        <label className="flex flex-col gap-1 text-sm font-semibold text-ink-2">
          {value.actions.some((a) => offered.find((p) => p.id === a)?.change) ? "만료 (꼭 정하세요, 최대 30일)" : "만료 (비우면 계속)"}
          <input
            type="datetime-local"
            value={localTime(value.expires)}
            onChange={(e) => {
              const rest = without(value, "expires");
              onChange(e.target.value ? { ...rest, expires: new Date(e.target.value).toISOString() } : rest);
            }}
            className={`${FIELD} font-normal`}
          />
        </label>
        )}
        <Toggle checked={value.delegable} onChange={(delegable) => onChange({ ...value, delegable })} title="받은 사람이 이 범위 안에서 다른 사람에게 다시 줄 수 있습니다">
          다른 사람에게 나눠 줄 수 있게
        </Toggle>
      </div>
      </div>
    </section>
  );
}

/**
 * 권한을 화면이나 글(YAML, JSON)로 정하고, 서버에서 확인한 뒤 한 번에 준다.
 * 화면과 글은 같은 정책(statements)을 보여 준다. 확인한 뒤 고치면 다시 확인해야 줄 수 있다.
 */
export function PolicyEditor({ me, units, target: to, who, existing = [], canRevoke = false, onDone }: {
  me: AccessMe;
  /** 받는 사람이나 그룹의 보이는 이름. 요약 문장에 쓴다. */
  who?: string;
  units: readonly AccessUnit[];
  target: { user: string } | { group: string };
  /** 받는 사람이 이미 가진 권한. 같은 대상을 고르면 체크된 채로 나오고, 풀면 거둔다. */
  existing?: readonly AccessGrant[];
  canRevoke?: boolean;
  onDone: () => void;
}) {
  const offered = useMemo(() => givable(me), [me]);
  const ids = useMemo(() => new Set(offered.map((p) => p.id)), [offered]);
  const canResource = offered.some((p) => !p.management && !p.cluster);
  const canCluster = offered.some((p) => p.cluster);
  const canManage = offered.some((p) => p.management);
  const [statements, setStatements] = useState<AccessStatement[]>(() => [canResource || canManage ? { actions: [], resources: [canResource ? target() : inUnit()], delegable: false } : emptyCluster()]);
  const [mode, setMode] = useState<Mode>(canResource ? "quick" : "form");
  const [quick, setQuick] = useState<QuickState>(emptyQuick);
  const derived = useQuickGrant(quick, me.catalog, existing);
  const meta = useQuery(metaQuery(null));
  const kinds = useQuery(catalogKindsQuery());
  // 글로 쓸 때 추천할 값. 이름은 쓸 때 찾는다.
  const hints: PolicyHints = {
    namespaces: (meta.data?.namespaces ?? []).filter((ns) => ns && !PROTECTED.includes(ns)),
    kinds: (kinds.data?.items ?? []).filter((k) => k.access !== "excluded"),
    actions: offered.map((p) => ({ id: p.id, label: p.label, ...(p.change ? { change: true } : {}) })),
    units: units.map((u) => ({ id: u.id, name: u.name })),
    names: async (namespace, group, resource, prefix) =>
      (await api.catalogObjects({ namespace, group, resource, limit: 30, ...(prefix ? { q: prefix } : {}) })).items.map((o) => o.name),
  };
  const [text, setText] = useState("");
  // 화면의 내용으로 만든 글. 고치지 않았으면 다시 읽지 않는다: 덜 채운 양식은 글로 읽을 수 없다.
  const [generated, setGenerated] = useState("");
  const [problem, setProblem] = useState("");
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{ document: string; items: AccessPreview[]; drops: AccessGrant[] } | null>(null);
  const [drop, setDrop] = useState<ReadonlySet<string>>(new Set());
  const change = useChange();

  if (offered.length === 0) return <p className="px-5 py-4 text-sm text-ink-2">나눠 줄 수 있는 권한이 없습니다.</p>;

  const edit = (next: AccessStatement[]) => {
    setStatements(next);
    setChecked(null);
    setProblem("");
  };
  const markHeld = (g: AccessGrant, keep: boolean) => {
    const next = new Set(drop);
    if (keep) next.delete(g.id ?? "");
    else next.add(g.id ?? "");
    setDrop(next);
    setChecked(null);
    setProblem("");
  };
  /** 지금 보이는 것을 정책으로. 글을 읽을 수 없으면 이유를 보여 주고 null. */
  const current = async (): Promise<AccessStatement[] | null> => {
    if (mode === "quick") return derived.result.statements;
    if (mode === "form" || text === generated) return statements;
    const parsed = await parsePolicy(text, mode);
    if ("error" in parsed) {
      setProblem(parsed.error);
      return null;
    }
    setStatements(parsed.statements);
    setGenerated(text);
    return parsed.statements;
  };
  const write = async (next: AccessStatement[], format: PolicyFormat) => {
    const made = await formatPolicy(next, format);
    setText(made);
    setGenerated(made);
  };
  const switchTo = async (next: Mode) => {
    if (next === mode) return;
    const now = await current();
    if (!now) return; // 읽을 수 없는 글을 버리지 않는다
    setProblem("");
    setChecked(null);
    // 한 번에 고른 것을 다른 방법으로 옮겨서 자세히 고칠 수 있다. 다른 방법에서 한 번에 고르기로는 옮기지 않는다 (고른 것은 그대로 남는다).
    if (mode === "quick" && now.length > 0) setStatements(now);
    const base = mode === "quick" && now.length === 0 ? statements : now;
    if (next === "yaml" || next === "json") await write(base, next);
    setMode(next);
  };
  const load = async (next: AccessStatement[]) => {
    edit(next);
    if (mode === "yaml" || mode === "json") await write(next, mode);
  };
  const check = async () => {
    setChecked(null);
    setProblem("");
    const now = await current();
    if (!now) return;
    if (mode === "quick") {
      const r = derived.result;
      if (r.count > QUICK_MAX) return setProblem(`한 번에 ${QUICK_MAX}개까지 줄 수 있습니다. 지금 ${r.count}개입니다.`);
      if (r.count === 0 && drop.size === 0) {
        return setProblem(
          quick.how === "kinds" && quick.namespaces.length === 0
            ? "1번에서 네임스페이스를 고르세요."
            : derived.targets.length === 0
              ? "2번에서 대상을 고르세요."
              : quick.actions.length === 0
                ? "3번에서 할 수 있게 할 동작을 고르세요."
                : r.held > 0
                  ? "고른 것은 모두 이미 받은 권한입니다."
                  : "고른 동작을 고른 대상에 쓸 수 없습니다.",
        );
      }
    }
    // 이미 받은 동작을 다시 고른 것은 빼고, 동작이 없는 묶음도 뺀다 (받은 권한을 거두기만 할 수 있다).
    const gives = now
      .map((st) => {
        const held = heldAt(existing, st.resources);
        return { ...st, actions: st.actions.filter((a) => !held.has(a)) };
      })
      .filter((st) => st.actions.length > 0);
    const drops = existing.filter((g) => g.id && drop.has(g.id));
    if (gives.length === 0 && drops.length === 0) {
      setProblem(now.some((st) => st.actions.length > 0) ? "고른 동작은 모두 이미 받은 권한입니다." : "줄 동작을 고르거나, 거둘 권한의 체크를 푸세요.");
      return;
    }
    const lacking = gives.map((st) => missing(st, me.catalog)).find((m) => m !== null);
    if (lacking) {
      setProblem(lacking);
      return;
    }
    const document = toDocument(gives);
    setChecking(true);
    try {
      setChecked({ document: JSON.stringify(document), items: gives.length > 0 ? await api.accessPreview(to, document) : [], drops });
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };
  const give = () => {
    if (!checked) return;
    // 확인한 바로 그 정책을 보내고, 거두기로 한 것을 거둔다. 주기가 실패하면 거두지 않는다.
    const statements = JSON.parse(checked.document) as unknown[];
    const drops = checked.drops;
    change.mutate(
      async () => {
        if (statements.length > 0) await api.accessChange("POST", "/policies", { ...to, statements });
        for (const g of drops) await api.accessChange("DELETE", `/grants/${encodeURIComponent(g.id ?? "")}`);
      },
      { onSuccess: onDone },
    );
  };

  const examples = policyExamples(units[0]?.id ?? "").filter((e) => e.statements.every((s) => s.actions.every((a) => ids.has(a))));
  const allowed = checked !== null && checked.items.every((i) => i.result === "ok");
  const busy = checking || change.isPending;

  return (
    <form
      aria-label="권한 주기"
      className="flex flex-col gap-4 px-4 pt-4 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        void check();
      }}
    >
      {/* 확인하거나 저장하는 동안 고치면 확인한 것과 보이는 것이 달라진다. */}
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="입력 방법" className="inline-flex flex-wrap rounded-md border border-line-strong p-0.5">
            {MODES.map((m) => (
              <button
                key={m.mode}
                type="button"
                aria-pressed={mode === m.mode}
                title={m.hint}
                onClick={() => void switchTo(m.mode)}
                className={`h-8 rounded px-3 text-sm font-semibold ${mode === m.mode ? "bg-raised text-ink ring-1 ring-line-strong" : "text-ink-2 hover:bg-raised"}`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {examples.length > 0 && mode !== "quick" ? (
          <details className="rounded-lg border border-line bg-surface">
            <summary className="cursor-pointer px-4 py-2.5 text-sm font-bold text-ink">예시로 시작하기</summary>
            <p className="px-4 text-xs text-ink-3">지금 입력한 내용을 바꿉니다. my-namespace 와 my-app 같은 이름은 실제 이름으로 고치세요.</p>
            <ul className="grid gap-2 p-3 sm:grid-cols-2">
              {examples.map((e) => (
                <li key={e.title}>
                  <button type="button" onClick={() => void load(e.statements)} className="h-full w-full rounded-md border border-line px-3 py-2 text-left hover:bg-raised">
                    <span className="block text-sm font-bold text-ink">{e.title}</span>
                    <span className="block text-xs text-ink-2">{e.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {mode === "quick" ? (
          <QuickGrant
            who={who ?? ("user" in to ? to.user : to.group)}
            state={quick}
            derived={derived}
            offered={offered}
            onChange={(next) => {
              setQuick(next);
              setChecked(null);
              setProblem("");
            }}
          />
        ) : mode === "form" ? (
          <>
            {statements.map((s, i) => (
              <StatementFields
                key={i}
                value={s}
                index={i}
                offered={offered}
                units={units}
                held={heldAt(existing, s.resources)}
                dropped={drop}
                canRevoke={canRevoke}
                onHeld={markHeld}
                onChange={(next) => edit(statements.map((v, j) => (j === i ? next : v)))}
                onRemove={statements.length > 1 ? () => edit(statements.filter((_, j) => j !== i)) : null}
              />
            ))}
            <div className="flex flex-wrap gap-2">
              {canResource ? (
                <button type="button" onClick={() => edit([...statements, { actions: [], resources: [target()], delegable: false }])} className={BUTTON}>
                  리소스 권한 더하기
                </button>
              ) : null}
              {canCluster ? (
                <button type="button" onClick={() => edit([...statements, emptyCluster()])} className={BUTTON}>
                  쿠버네티스 권한 더하기
                </button>
              ) : null}
              {canManage ? (
                <button type="button" onClick={() => edit([...statements, { actions: [], resources: [inUnit()], delegable: false }])} className={BUTTON}>
                  사용자·그룹 관리 권한 더하기
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <YamlEditor
              className="h-[440px]"
              label={`정책 ${mode.toUpperCase()}`}
              value={text}
              format={mode === "json" ? "json" : "yaml"}
              complete={(doc, pos) => suggestPolicy(doc, pos, mode === "json" ? "json" : "yaml", hints)}
              onChange={(v) => {
                setText(v);
                setChecked(null);
                setProblem("");
              }}
            />
            <p className="text-xs text-ink-3">
              쓰는 자리에 맞는 값을 추천합니다. namespace: 옆에서 de 까지 치면 demo 가 흐리게 보이고 Tab 으로 넣습니다. 이름(name)은 같은 대상에 적은 네임스페이스와 종류로 실제 이름을 찾습니다. 아무것도 치지 않았을 때는 Ctrl+Space 로 목록을 엽니다.
            </p>
            <details className="rounded-lg border border-line bg-surface text-sm text-ink-2">
              <summary className="cursor-pointer px-4 py-2.5 font-bold text-ink">쓸 수 있는 항목과 동작 보기</summary>
              <div className="flex flex-col gap-4 border-t border-line p-4">
                <pre className="overflow-x-auto rounded-md bg-sunken p-3 font-mono text-xs text-ink">{SAMPLE}</pre>
                <table aria-label="쓸 수 있는 항목" className="w-full text-left">
                  <thead className="text-xs text-ink-3">
                    <tr>
                      <th className="py-1 pr-3 font-semibold">항목</th>
                      <th className="py-1 pr-3 font-semibold">뜻</th>
                      <th className="py-1 font-semibold">예</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {FIELDS.map(([key, meaning, example]) => (
                      <tr key={key} className="align-top">
                        <td className="py-1.5 pr-3">
                          <code className="font-mono text-xs font-bold text-ink">{key}</code>
                        </td>
                        <td className="py-1.5 pr-3">{meaning}</td>
                        <td className="py-1.5">
                          <code className="font-mono text-xs break-all">{example}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <table aria-label="쓸 수 있는 동작" className="w-full text-left">
                  <thead className="text-xs text-ink-3">
                    <tr>
                      <th className="py-1 pr-3 font-semibold">actions 에 쓰는 값</th>
                      <th className="py-1 pr-3 font-semibold">뜻</th>
                      <th className="py-1 font-semibold">쓸 수 있는 종류</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {offered.map((p) => (
                      <tr key={p.id} className="align-top">
                        <td className="py-1.5 pr-3">
                          <code className="font-mono text-xs text-ink">{p.id}</code>
                        </td>
                        <td className="py-1.5 pr-3">
                          {p.label}
                          {p.change ? <span className="ml-1.5 rounded-full bg-st-degraded-soft px-1.5 py-px text-2xs font-bold text-st-degraded">바꿈 · 만료 필수</span> : null}
                        </td>
                        <td className="py-1.5 text-xs">{p.management ? "관리 영역(unit)" : p.cluster ? "네임스페이스 전체" : p.resources.length ? p.resources.map((r) => r.replace(/^\//, "")).join(", ") : "모든 종류"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="text-xs">쿠버네티스 권한(RBAC)은 적지 않습니다. 관리기가 동작과 종류에 맞는 역할을 네임스페이스마다 연결하고, 거두거나 만료되면 함께 거둡니다. 시스템 네임스페이스에는 연결하지 않습니다.</p>
              </div>
            </details>
          </>
        )}
      </fieldset>

      {checked ? (
        <section aria-label="확인한 내용" className="rounded-lg border border-line bg-surface">
          <h4 className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">
            {!allowed ? "줄 수 없는 권한이 있어 아무것도 바꾸지 않습니다" : headline(checked.items.length, checked.drops.length)}
          </h4>
          <ul className="divide-y divide-line">
            {checked.items.map((item, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-semibold text-ink">{me.catalog.find((p) => p.id === item.permission)?.label ?? item.permission}</p>
                  <p className="break-all text-ink-2">{grantScopeText(item.permission, item.scope, me.catalog, units)}</p>
                </div>
                <span className={`text-xs font-bold ${item.result === "ok" ? "text-st-healthy" : "text-st-error"}`}>{RESULT[item.result]}</span>
              </li>
            ))}
          </ul>
          {checked.drops.length > 0 ? (
            <ul aria-label="거둘 권한" className="divide-y divide-line border-t border-line">
              {checked.drops.map((g) => (
                <li key={g.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-ink line-through">{me.catalog.find((p) => p.id === g.permission)?.label ?? g.permission}</p>
                    <p className="break-all text-ink-2">{grantScopeText(g.permission, g.scope, me.catalog, units)}</p>
                  </div>
                  <span className="text-xs font-bold text-st-error">거둠 · 여기서 나눠 준 권한도 함께</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {problem ? (
        <p role="alert" className="text-sm font-semibold break-words text-st-error">
          {problem}
        </p>
      ) : null}
      <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center gap-2 border-t border-line bg-surface px-4 py-3 sm:-mx-6 sm:px-6">
        {allowed ? (
          <button type="button" disabled={busy} onClick={give} className={PRIMARY}>
            {summary(checked.items.length, checked.drops.length)}
          </button>
        ) : (
          <button type="submit" disabled={busy} className={PRIMARY}>
            {checking ? "확인하는 중" : "확인하기"}
          </button>
        )}
        <button type="button" onClick={onDone} className={BUTTON}>
          닫기
        </button>
        <Failure error={change.error} />
      </div>
    </form>
  );
}
