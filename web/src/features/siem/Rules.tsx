import { Fragment, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { siemRuleFieldsQuery, siemRulesQuery, siemSettingsQuery } from "../../api/queries";
import type {
  SIEMGroupBy,
  SIEMRule,
  SIEMRuleDef,
  SIEMRuleLimits,
  SIEMRulePreview,
  SIEMSeverity,
} from "../../api/types";
import { ErrorState, SkeletonRows } from "../../components/States";
import { formatFull, parseTime } from "../../lib/time";
import { EditorSheet } from "../access/EditorSheet";
import { BUTTON, FIELD, PRIMARY, Row, SheetFooter } from "../access/parts";
import {
  ACTOR_KIND_TEXT,
  CATEGORY_TEXT,
  OUTCOME_TEXT,
  SEVERITY_TEXT,
  SOURCE_TEXT,
} from "./labels";
import { Pill, SeverityBadge } from "./parts";

const TH = "px-3 py-2 text-left text-xs font-bold whitespace-nowrap text-ink-2";
const TD = "px-3 py-2 align-top";

const WINDOWS = [60, 300, 600, 1800, 3600, 6 * 3600, 24 * 3600];
const SEVERITIES: readonly SIEMSeverity[] = ["info", "low", "medium", "high", "critical"];
const GROUP_TEXT: Record<SIEMGroupBy, string> = {
  actor: "사람·계정별",
  source_ip: "접속 IP 별",
  namespace: "네임스페이스별",
  resource: "리소스별",
  node: "노드별",
  action: "행동별",
};

function windowText(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}시간`;
  if (seconds % 60 === 0) return `${seconds / 60}분`;
  return `${seconds}초`;
}

function limitsText(r: Pick<SIEMRule, "threshold" | "windowSeconds">): string {
  return r.threshold <= 1
    ? "한 번"
    : `${windowText(r.windowSeconds)}에 ${r.threshold}번 이상`;
}

/** 만든 규칙의 조건을 한 줄로: "행동 pod.exec* · 네임스페이스 shop · 사람 · 허용 · 사람·계정별" */
function defText(d: SIEMRuleDef): string {
  const parts: string[] = [];
  const list = (label: string, vals: string[] | undefined, text?: Record<string, string>) => {
    if (vals?.length) parts.push(`${label} ${vals.map((v) => text?.[v] ?? v).join(", ")}`);
  };
  list("원천", d.sources, SOURCE_TEXT);
  list("분류", d.categories, CATEGORY_TEXT);
  list("행동", d.actions);
  list("네임스페이스", d.namespaces);
  list("종류", d.kinds);
  list("주체", d.actorKinds, ACTOR_KIND_TEXT);
  list("계정", d.actors);
  list("결과", d.outcomes, OUTCOME_TEXT);
  if (d.minSeverity) parts.push(`${SEVERITY_TEXT[d.minSeverity]} 이상`);
  parts.push(GROUP_TEXT[d.groupBy] ?? d.groupBy);
  return parts.join(" · ");
}

function Switch({ on, label, busy, onClick }: { on: boolean; label: string; busy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={busy}
      onClick={onClick}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${on ? "bg-accent" : "bg-line-strong"}`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-surface transition-transform ${on ? "translate-x-4" : "translate-x-0.5"}`}
      />
    </button>
  );
}

const NOTIFY_LEVELS: SIEMSeverity[] = ["low", "medium", "high", "critical"];

/** 채널로 알릴 가장 낮은 심각도. 경보는 모두 남고, 이 심각도 이상만 채널 글이 된다. */
function NotifySetting({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const settings = useQuery(siemSettingsQuery());
  const save = useMutation({
    mutationFn: (v: SIEMSeverity | "") => api.setSiemSettings(v),
    onSuccess: (data) => qc.setQueryData(siemSettingsQuery().queryKey, data),
  });
  if (!settings.data) return null;
  const { notifyMin, default: def, updatedBy } = settings.data;
  const current = notifyMin || def;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 text-sm">
      <span id="siem-notify" className="font-semibold text-ink">채널 알림</span>
      <div role="radiogroup" aria-labelledby="siem-notify" className="flex flex-wrap gap-1.5">
        {NOTIFY_LEVELS.map((v) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={current === v}
            disabled={save.isPending || !canEdit}
            onClick={() => current !== v && save.mutate(v === def ? "" : v)}
            className={`h-8 rounded-full border px-3 text-sm font-semibold ${current === v ? "border-ink bg-ink text-surface" : "border-line-strong bg-surface text-ink-2 hover:text-ink"}`}
          >
            {`${SEVERITY_TEXT[v]} 이상`}
          </button>
        ))}
      </div>
      <span className="text-xs text-ink-3">
        {notifyMin
          ? `${updatedBy ?? ""} 이(가) 바꿈 · 기본은 ${SEVERITY_TEXT[def]} 이상`
          : "설치 기본값입니다"}
        {" · 낮은 경보도 이 화면에는 모두 남습니다"}
      </span>
      {save.isError ? (
        <span role="alert" className="text-xs text-st-error">
          {save.error instanceof Error ? save.error.message : "바꾸지 못했습니다"}
        </span>
      ) : null}
    </div>
  );
}

type Editing = { id: string } | { id: "new" } | null;

/** 탐지 규칙: 기본 규칙과 직접 만든 규칙. 켜고 끄기, 기준 고치기, 조건으로 새 규칙 만들기. */
export function Rules({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const rules = useQuery(siemRulesQuery());
  const [editing, setEditing] = useState<Editing>(null);
  const done = () => void qc.invalidateQueries({ queryKey: ["siem", "rules"] });
  const toggle = useMutation({
    mutationFn: (r: SIEMRule) => api.setSiemRule(r.id, !r.enabled),
    onSuccess: done,
  });
  if (rules.isPending) return <SkeletonRows />;
  if (rules.isError)
    return <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />;
  const items = rules.data.items;
  const custom = items.filter((r) => r.custom).length;
  const close = () => setEditing(null);

  return (
    <div>
      <NotifySetting canEdit={canEdit} />
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <p className="text-sm text-ink-2">
          {`기본 규칙 ${items.length - custom}개 · 직접 만든 규칙 ${custom}개`}
        </p>
        {canEdit ? (
          <button
            type="button"
            className={`${PRIMARY} ml-auto`}
            onClick={() => setEditing({ id: "new" })}
            disabled={editing?.id === "new"}
          >
            규칙 만들기
          </button>
        ) : null}
      </div>
      {editing?.id === "new" ? (
        <EditorSheet title="새 규칙 만들기" onClose={close}>
          <RuleEditor onDone={() => (done(), close())} onCancel={close} />
        </EditorSheet>
      ) : null}
      {toggle.isError ? (
        <p role="alert" className="border-b border-line px-4 py-2 text-sm text-st-error">
          {toggle.error instanceof Error ? toggle.error.message : "바꾸지 못했습니다"}
        </p>
      ) : null}
      <div className="relative overflow-x-auto">
        <table className="phone-stack w-full min-w-[860px] text-sm">
          <thead className="border-b border-line bg-raised">
            <tr>
              <th scope="col" className={TH}>규칙</th>
              <th scope="col" className={TH}>기준</th>
              <th scope="col" className={TH}>심각도</th>
              <th scope="col" className={`${TH} text-right`}>최근 7일 경보</th>
              <th scope="col" className={TH}>켜짐</th>
              <th scope="col" className={TH}>
                <span className="sr-only">고치기</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => {
              const open = editing?.id === r.id;
              const at = parseTime(r.updatedAt);
              return (
                <Fragment key={r.id}>
                  <tr className={`border-b border-line ${r.enabled ? "" : "text-ink-3"}`}>
                    <td className={`${TD} stack-main`}>
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className={`font-semibold ${r.enabled ? "text-ink" : ""}`}>{r.title}</span>
                        {r.custom ? <Pill tone="border border-line-strong text-ink-2">직접 만듦</Pill> : null}
                        {r.changed ? (
                          <Pill tone="border border-line-strong text-ink-2">기준 바꿈</Pill>
                        ) : null}
                      </span>
                      {r.description ? (
                        <span className="block text-xs text-ink-2">{r.description}</span>
                      ) : null}
                      {r.def ? (
                        <span className="mt-0.5 block font-mono text-xs break-all text-ink-3">{defText(r.def)}</span>
                      ) : null}
                      {r.updatedBy && at !== null ? (
                        <span className="mt-0.5 block text-xs text-ink-3">{`${r.updatedBy} · ${formatFull(at).slice(0, 16)}`}</span>
                      ) : null}
                    </td>
                    <td className={`${TD} whitespace-nowrap`}>
                      {limitsText(r)}
                      {r.changed && r.base ? (
                        <span className="block text-xs text-ink-3">{`처음 ${limitsText(r.base)}`}</span>
                      ) : null}
                    </td>
                    <td className={TD}>
                      {r.severity ? (
                        <SeverityBadge s={r.severity} />
                      ) : (
                        <span className="text-ink-2" title="근거 이벤트 가운데 가장 높은 심각도">판단대로</span>
                      )}
                    </td>
                    <td data-label="최근 7일 경보" className={`${TD} tnum text-right`}>{r.recent}</td>
                    <td className={TD}>
                      <Switch
                        on={r.enabled}
                        label={`${r.title} 켜기`}
                        busy={toggle.isPending || !canEdit}
                        onClick={() => toggle.mutate(r)}
                      />
                    </td>
                    <td className={`${TD} text-right`}>
                      {canEdit ? (
                        <button
                          type="button"
                          className="text-xs font-semibold text-accent hover:underline"
                          aria-label={`${r.title} 고치기`}
                          onClick={() => setEditing({ id: r.id })}
                        >
                          고치기
                        </button>
                      ) : null}
                    </td>
                  </tr>
                  {open ? (
                    <EditorSheet title={`${r.title} ${r.custom ? "고치기" : "기준 고치기"}`} size={r.custom ? "lg" : "md"} onClose={close}>
                      {r.custom ? (
                        <RuleEditor rule={r} onDone={() => (done(), close())} onCancel={close} />
                      ) : (
                        <LimitsEditor rule={r} onDone={() => (done(), close())} onCancel={close} />
                      )}
                    </EditorSheet>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── 기준 ─────────────────────────────────────────────────────────────────────

function LimitFields({
  value,
  onChange,
  judged,
}: {
  value: SIEMRuleLimits;
  onChange: (v: SIEMRuleLimits) => void;
  /** 기본 규칙 가운데 "근거 이벤트의 심각도대로" 를 고를 수 있는 것 */
  judged: boolean;
}) {
  const windows = WINDOWS.includes(value.windowSeconds) ? WINDOWS : [...WINDOWS, value.windowSeconds].sort((a, b) => a - b);
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
        시간 창
        <select
          className={FIELD}
          value={value.windowSeconds}
          onChange={(e) => onChange({ ...value, windowSeconds: Number(e.target.value) })}
        >
          {windows.map((w) => (
            <option key={w} value={w}>{windowText(w)}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
        횟수
        <input
          type="number"
          min={1}
          max={1000}
          className={`${FIELD} w-24`}
          value={value.threshold || ""}
          onChange={(e) => onChange({ ...value, threshold: Math.trunc(Number(e.target.value)) || 0 })}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
        경보 심각도
        <select
          className={FIELD}
          value={value.severity}
          onChange={(e) => onChange({ ...value, severity: e.target.value as SIEMSeverity | "" })}
        >
          {judged ? <option value="">판단대로</option> : null}
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>{SEVERITY_TEXT[s]}</option>
          ))}
        </select>
      </label>
      <p className="pb-2 text-sm text-ink-2">
        {limitsOk(value) ? `→ ${limitsText(value)} 걸리면 경보` : "횟수는 1에서 1000 사이로 적으세요."}
      </p>
    </div>
  );
}

function limitsOk(l: SIEMRuleLimits): boolean {
  return Number.isInteger(l.threshold) && l.threshold >= 1 && l.threshold <= 1000;
}

function Failure({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-st-error">
      {error instanceof Error ? error.message : "저장하지 못했습니다"}
    </p>
  );
}

function LimitsEditor({ rule, onDone, onCancel }: { rule: SIEMRule; onDone: () => void; onCancel: () => void }) {
  const [limits, setLimits] = useState<SIEMRuleLimits>({
    threshold: rule.threshold,
    windowSeconds: rule.windowSeconds,
    severity: rule.severity,
  });
  const save = useMutation({
    mutationFn: (body: { limits?: SIEMRuleLimits; reset?: boolean }) => api.updateSiemRule(rule.id, body),
    onSuccess: onDone,
  });
  const judged = rule.severity === "" || rule.base?.severity === "";
  return (
    <form
      aria-label={`${rule.title} 기준`}
      className="flex min-h-full flex-col px-4 pt-2 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (limitsOk(limits)) save.mutate({ limits });
      }}
    >
      <Row title="조건" hint="기본 규칙은 조건을 그대로 두고 기준만 바꿉니다.">
        <p className="text-sm text-ink-2">{rule.description || rule.title}</p>
        {rule.changed && rule.base ? <p className="text-xs text-ink-3">{`처음 기준: ${limitsText(rule.base)}`}</p> : null}
      </Row>
      <Row title="언제 경보" hint="바꾼 기준은 다음 검사부터 씁니다.">
        <LimitFields value={limits} onChange={setLimits} judged={judged} />
      </Row>
      <SheetFooter
        note={
          <div className="flex flex-wrap items-center gap-2">
            {rule.changed ? (
              <button type="button" className={BUTTON} disabled={save.isPending} onClick={() => save.mutate({ reset: true })}>
                처음 기준으로
              </button>
            ) : null}
            <Failure error={save.error} />
          </div>
        }
      >
        <button type="button" className={BUTTON} onClick={onCancel}>
          취소
        </button>
        <button type="submit" className={PRIMARY} disabled={save.isPending || !limitsOk(limits)}>
          기준 저장
        </button>
      </SheetFooter>
    </form>
  );
}

// ── 조건 ─────────────────────────────────────────────────────────────────────

/** 몇 개 안 되는 값은 여러 개를 고르는 단추로 */
function Toggles({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Record<string, string>;
  value: string[];
  onChange: (v: string[]) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="mb-1 text-xs font-semibold text-ink-2">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(options).map(([v, text]) => {
          const on = value.includes(v);
          return (
            <button
              key={v}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((x) => x !== v) : [...value, v])}
              className={`h-8 rounded-full border px-3 text-sm font-semibold ${on ? "border-ink bg-ink text-surface" : "border-line-strong bg-surface text-ink-2 hover:text-ink"}`}
            >
              {text}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** 자유 값 칸: Enter 나 쉼표로 넣고 × 로 뺀다. 제안 값은 지난 30일에 있던 것 */
function Tokens({
  label,
  hint,
  value,
  onChange,
  suggest = [],
}: {
  label: string;
  hint?: string;
  value: string[];
  onChange: (v: string[]) => void;
  suggest?: readonly string[];
}) {
  const [text, setText] = useState("");
  const id = `tokens-${label}`;
  const add = (raw: string) => {
    const vals = raw.split(",").map((v) => v.trim()).filter((v) => v && !value.includes(v));
    if (vals.length) onChange([...value, ...vals].slice(0, 20));
    setText("");
  };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold text-ink-2">
        {label}
        {hint ? <span className="ml-1.5 font-normal text-ink-3">{hint}</span> : null}
      </label>
      <div className="flex min-h-9 flex-wrap items-center gap-1 rounded-md border border-line-strong bg-surface px-1.5 py-1">
        {value.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded bg-raised px-1.5 py-0.5 font-mono text-xs">
            {v}
            <button type="button" aria-label={`${v} 빼기`} className="text-ink-3 hover:text-ink" onClick={() => onChange(value.filter((x) => x !== v))}>
              ×
            </button>
          </span>
        ))}
        <input
          id={id}
          list={suggest.length ? `${id}-list` : undefined}
          value={text}
          maxLength={253}
          onChange={(e) => {
            const v = e.target.value;
            if (v.endsWith(",")) add(v);
            else setText(v);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add(text);
            } else if (e.key === "Backspace" && text === "" && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => text && add(text)}
          className="min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-sm outline-none"
        />
        {suggest.length ? (
          <datalist id={`${id}-list`}>
            {suggest.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        ) : null}
      </div>
    </div>
  );
}

type Draft = Required<Omit<SIEMRuleDef, "minSeverity">> & { minSeverity: SIEMSeverity | "" };

function draftOf(rule?: SIEMRule): Draft {
  const d = rule?.def;
  return {
    title: d?.title ?? "",
    description: d?.description ?? "",
    sources: d?.sources ?? [],
    categories: d?.categories ?? [],
    outcomes: d?.outcomes ?? [],
    actorKinds: d?.actorKinds ?? [],
    actions: d?.actions ?? [],
    namespaces: d?.namespaces ?? [],
    kinds: d?.kinds ?? [],
    actors: d?.actors ?? [],
    minSeverity: d?.minSeverity ?? "",
    groupBy: d?.groupBy ?? "actor",
  };
}

/** 조건이 하나도 없으면 모든 이벤트에 걸리므로 받지 않는다 (서버와 같은 기준) */
function hasCondition(d: Draft): boolean {
  return (
    d.sources.length + d.categories.length + d.outcomes.length + d.actorKinds.length +
      d.actions.length + d.namespaces.length + d.kinds.length + d.actors.length > 0 ||
    ["medium", "high", "critical"].includes(d.minSeverity)
  );
}

function previewText(p: SIEMRulePreview, limits: SIEMRuleLimits): ReactNode {
  if (p.events === 0) return "지난 7일에 맞는 이벤트가 없습니다. 조건이 너무 좁지 않은지 보세요.";
  return (
    <>
      {`지난 7일: 맞는 이벤트 ${p.events}건 · 대상 ${p.keys}개 · `}
      <strong className="text-ink">{`경보 ${p.alerts}개`}</strong>
      {` (${limitsText(limits)} 기준)`}
      {p.sample.length ? <span className="block font-mono text-xs text-ink-3">{`예: ${p.sample.join(", ")}`}</span> : null}
    </>
  );
}

function RuleEditor({ rule, onDone, onCancel }: { rule?: SIEMRule; onDone: () => void; onCancel: () => void }) {
  const [d, setD] = useState<Draft>(() => draftOf(rule));
  const [limits, setLimits] = useState<SIEMRuleLimits>({
    threshold: rule?.threshold ?? 1,
    windowSeconds: rule?.windowSeconds ?? 300,
    severity: rule?.severity || "medium",
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fields = useQuery(siemRuleFieldsQuery());
  const set = <K extends keyof Draft>(k: K) => (v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const body = (): SIEMRuleDef & SIEMRuleLimits => ({ ...d, title: d.title.trim(), ...limits });
  const preview = useMutation({ mutationFn: () => api.previewSiemRule(body()) });
  const save = useMutation({
    mutationFn: async () => {
      if (rule) await api.updateSiemRule(rule.id, { def: { ...d, title: d.title.trim() }, limits });
      else await api.createSiemRule(body());
    },
    onSuccess: onDone,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteSiemRule(rule?.id ?? ""),
    onSuccess: onDone,
  });
  const ready = d.title.trim() !== "" && hasCondition(d) && limitsOk(limits);
  const reason = d.title.trim() === "" ? "이름을 적으세요." : !hasCondition(d) ? "조건을 하나 이상 고르세요." : "";
  const busy = save.isPending || remove.isPending;

  return (
    <form
      aria-label={rule ? `${rule.title} 조건` : "새 규칙"}
      className="flex min-h-full flex-col px-4 pt-2 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <Row title="이름과 설명" hint="경보와 채널 알림에 그대로 붙습니다.">
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
            이름
            <input className={FIELD} value={d.title} maxLength={80} onChange={(e) => set("title")(e.target.value)} placeholder="예: 운영 네임스페이스 터미널" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
            설명
            <input className={FIELD} value={d.description} maxLength={200} onChange={(e) => set("description")(e.target.value)} placeholder="경보를 받은 사람이 읽을 한 줄" />
          </label>
        </div>
      </Row>

      <Row title="셀 이벤트" hint="고른 칸을 모두 만족하는 이벤트를 셉니다. 한 칸 안의 값은 그 가운데 하나면 됩니다.">
        <div className="grid gap-3 lg:grid-cols-2">
          <Toggles label="원천" options={SOURCE_TEXT} value={d.sources} onChange={set("sources")} />
          <Toggles label="분류" options={CATEGORY_TEXT} value={d.categories} onChange={set("categories")} />
          <Toggles label="주체" options={ACTOR_KIND_TEXT} value={d.actorKinds} onChange={set("actorKinds")} />
          <Toggles label="결과" options={OUTCOME_TEXT} value={d.outcomes} onChange={set("outcomes")} />
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          <Tokens label="행동" hint="끝에 * 를 붙이면 앞부분이 같은 것 (pod.exec*)" value={d.actions} onChange={set("actions")} suggest={fields.data?.actions} />
          <Tokens label="네임스페이스" value={d.namespaces} onChange={set("namespaces")} suggest={fields.data?.namespaces} />
          <Tokens label="리소스 종류" hint="secrets, Pod 처럼 이벤트에 적힌 그대로" value={d.kinds} onChange={set("kinds")} suggest={fields.data?.kinds} />
          <Tokens label="계정" hint="로그인 아이디나 쿠버네티스 사용자 이름" value={d.actors} onChange={set("actors")} />
        </div>
        <label className="flex w-48 flex-col gap-1 text-xs font-semibold text-ink-2">
          이벤트 심각도
          <select className={FIELD} value={d.minSeverity} onChange={(e) => set("minSeverity")(e.target.value as SIEMSeverity | "")}>
            <option value="">상관없음</option>
            {SEVERITIES.filter((s) => s !== "info").map((s) => (
              <option key={s} value={s}>{`${SEVERITY_TEXT[s]} 이상`}</option>
            ))}
          </select>
        </label>
      </Row>

      <Row title="묶는 기준" hint="같은 값끼리 따로 셉니다. 사람별로 묶으면 한 사람이 기준을 넘을 때 경보가 납니다.">
        <label className="flex w-48 flex-col gap-1 text-xs font-semibold text-ink-2">
          묶는 기준
          <select className={FIELD} value={d.groupBy} onChange={(e) => set("groupBy")(e.target.value as SIEMGroupBy)}>
            {Object.entries(GROUP_TEXT).map(([v, t]) => (
              <option key={v} value={v}>{t}</option>
            ))}
          </select>
        </label>
      </Row>

      <Row title="언제 경보" hint="시간 창 안에서 횟수에 닿으면 경보를 냅니다.">
        <LimitFields value={limits} onChange={setLimits} judged={false} />
      </Row>

      <section aria-label="지난 7일에 대 보기" className="mb-4 flex flex-col gap-2 rounded-lg border border-line bg-surface p-4 text-sm text-ink-2">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={BUTTON} disabled={!ready || preview.isPending} onClick={() => preview.mutate()}>
            지난 7일에 대 보기
          </button>
          {preview.isPending ? <span>세는 중</span> : null}
          {!preview.data && !preview.isPending ? <span className="text-xs text-ink-3">저장하기 전에 이 조건이면 경보가 몇 개 났을지 셉니다.</span> : null}
        </div>
        {preview.data ? <p role="status">{previewText(preview.data, limits)}</p> : null}
        {preview.isError ? <Failure error={preview.error} /> : null}
        {reason ? <p className="text-ink-3">{reason}</p> : null}
        {rule ? <p className="text-xs text-ink-3">조건을 바꾸면 저장한 때부터 새로 봅니다.</p> : null}
      </section>

      <SheetFooter
        note={
          <div className="flex flex-wrap items-center gap-2">
            {rule ? (
              confirmDelete ? (
                <span className="flex flex-wrap items-center gap-2">
                  이 규칙을 지울까요? 만든 경보는 남습니다.
                  <button type="button" className={`${BUTTON} text-st-error`} disabled={busy} onClick={() => remove.mutate()}>
                    지우기
                  </button>
                  <button type="button" className={BUTTON} onClick={() => setConfirmDelete(false)}>
                    두기
                  </button>
                </span>
              ) : (
                <button type="button" className={`${BUTTON} hover:border-st-error hover:text-st-error`} onClick={() => setConfirmDelete(true)}>
                  규칙 지우기
                </button>
              )
            ) : null}
            <Failure error={save.error ?? remove.error} />
          </div>
        }
      >
        <button type="button" className={BUTTON} onClick={onCancel}>
          취소
        </button>
        <button type="submit" className={PRIMARY} disabled={!ready || busy}>
          {rule ? "조건 저장" : "규칙 만들기"}
        </button>
      </SheetFooter>
    </form>
  );
}
