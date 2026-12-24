import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { catalogMatchQuery, metaQuery } from "../../api/queries";
import type { AccessPermission } from "../../api/types";
import { Combobox } from "../../components/Combobox";
import { Toggle } from "../../components/States";
import { ANY, fitsResource } from "../../lib/access";
import { MAX_CHANGE_MS, PROTECTED } from "../../lib/policy";
import { ACTION_BUNDLES, KIND_BUNDLES, QUICK_MAX } from "../../lib/quickGrant";
import {
  APP_WORKLOADS,
  relatedKey,
  type QuickDerived,
  type QuickState,
} from "../../lib/useQuickGrant";
import { FIELD } from "./parts";

const CHIP =
  "inline-flex h-7 items-center gap-1 rounded-md border border-line bg-sunken pl-2.5 pr-1 text-xs font-semibold text-ink";
const PILL =
  "inline-flex h-8 items-center rounded-full border px-3 text-xs font-bold";
const pill = (on: boolean) =>
  `${PILL} ${on ? "border-ink bg-ink text-surface" : "border-line-strong bg-surface text-ink-2 hover:text-ink disabled:opacity-50"}`;

const EXPIRY = [
  ["1시간", 3600_000],
  ["하루", 86_400_000],
  ["7일", 7 * 86_400_000],
  ["30일", MAX_CHANGE_MS],
] as const;

/** 내 시간대의 datetime-local 값. */
function localTime(iso: string): string {
  if (!iso) return "";
  const at = new Date(iso);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

/** 한 줄: 왼쪽에 무엇을 고르는지, 오른쪽에 고르는 칸. */
function Row({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="grid gap-x-6 gap-y-2 border-b border-line py-5 first:pt-1 last:border-b-0 md:grid-cols-[148px_minmax(0,1fr)]"
    >
      <div className="min-w-0">
        <h4 className="text-sm font-bold text-ink">{title}</h4>
        {hint ? (
          <p className="mt-0.5 text-xs leading-5 text-ink-3">{hint}</p>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </section>
  );
}

/** 여러 개를 고르는 칸. 고른 것은 칩으로 보이고 ×로 뺀다. */
function Chips({
  label,
  values,
  text,
  onRemove,
}: {
  label: string;
  values: readonly string[];
  text: (v: string) => string;
  onRemove: (v: string) => void;
}) {
  if (values.length === 0) return null;
  return (
    <ul aria-label={label} className="flex flex-wrap gap-1.5">
      {values.map((v) => (
        <li key={v} className={CHIP}>
          {text(v)}
          <button
            type="button"
            aria-label={`${text(v)} 빼기`}
            onClick={() => onRemove(v)}
            className="grid size-5 place-items-center rounded text-ink-3 hover:bg-raised hover:text-ink"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

const toggleIn = (list: readonly string[], v: string, on: boolean) =>
  on
    ? list.includes(v)
      ? [...list]
      : [...list, v]
    : list.filter((x) => x !== v);

/**
 * 한 번에 고르기: 네임스페이스 여럿 × 대상 여럿 × 동작 여럿을 한 번에 고른다.
 * 대상은 종류(묶음)로 고르거나, 앱 하나를 고르면 그 앱이 만든 것과 이어진 Service, ConfigMap 등을 함께 고른다.
 */
export function QuickGrant({
  who,
  state,
  derived,
  offered,
  onChange,
}: {
  who: string;
  state: QuickState;
  derived: QuickDerived;
  offered: readonly AccessPermission[];
  onChange: (next: QuickState) => void;
}) {
  const meta = useQuery(metaQuery(null));
  const [appText, setAppText] = useState("");
  const set = (patch: Partial<QuickState>) => onChange({ ...state, ...patch });
  const { listed, kindLabel, single, related, targets, result } = derived;
  const kinds = new Set(listed.map((k) => `${k.group}/${k.resource}`));
  const actions = offered.filter((p) => !p.management && !p.cluster);
  const actionIds = new Set(actions.map((p) => p.id));
  const chosen = actions.filter((p) => state.actions.includes(p.id));
  const left = actions.filter((p) => p.ready && !state.actions.includes(p.id));
  const change = state.actions.some(
    (a) => offered.find((p) => p.id === a)?.change,
  );
  const apps = useQuery(
    catalogMatchQuery(
      {
        group: state.workload.split("/")[0] ?? "",
        resource: state.workload.split("/")[1] ?? "",
        namespace: single ?? "",
        limit: 50,
        ...(appText ? { q: appText } : {}),
      },
      state.how === "app" && single !== null,
    ),
  );
  // 고른 대상 가운데 이 동작을 쓸 수 있는 것의 수. "모든 종류" 는 그 동작의 종류로 나뉘므로 언제나 맞는다.
  const where =
    state.how === "app"
      ? (single ?? "(네임스페이스 하나를 고르세요)")
      : state.namespaces.length === 0
        ? "(네임스페이스를 고르세요)"
        : state.namespaces.map((v) => (v === ANY ? "모든 네임스페이스" : v)).join(", ");
  const names = [...new Set(targets.map((t) => t.label))];
  const what =
    names.length === 0
      ? "(대상을 고르세요)"
      : names.length > 4
        ? `${names.slice(0, 4).join(", ")} 외 ${names.length - 4}개`
        : names.join(", ");
  const fits = (p: AccessPermission) =>
    targets.filter(
      (t) =>
        t.resource === ANY ||
        (fitsResource(p, `${t.group}/${t.resource}`) && !(p.keyed && t.owner)),
    ).length;

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex min-w-0 flex-col">
        <Row
          title="어디에"
          hint="여러 곳을 고를 수 있습니다. team-* 처럼 쓰면 나중에 생기는 곳도 들어갑니다."
        >
          <Combobox
            label="네임스페이스 추가"
            placeholder="검색해 고르거나, team-* 처럼 입력하고 Enter"
            free
            adder
            value=""
            options={[
              {
                value: ANY,
                label: "모든 네임스페이스",
                note: "나중에 생기는 것도",
              },
              ...(meta.data?.namespaces ?? [])
                .filter(
                  (ns) =>
                    ns &&
                    !PROTECTED.includes(ns) &&
                    !state.namespaces.includes(ns),
                )
                .map((ns) => ({ value: ns, label: ns })),
            ]}
            onChange={(v) =>
              v.trim() &&
              set({ namespaces: toggleIn(state.namespaces, v.trim(), true) })
            }
          />
          <Chips
            label="고른 네임스페이스"
            values={state.namespaces}
            text={(v) => (v === ANY ? "모든 네임스페이스" : v)}
            onRemove={(v) =>
              set({ namespaces: toggleIn(state.namespaces, v, false) })
            }
          />
        </Row>

        <Row title="무엇에">
          <div
            role="radiogroup"
            aria-label="대상 고르는 방법"
            className="inline-flex w-fit rounded-md border border-line-strong p-0.5"
          >
            {(
              [
                ["kinds", "종류로 고르기"],
                ["app", "앱 하나와 연결된 것"],
              ] as const
            ).map(([how, label]) => (
              <button
                key={how}
                type="button"
                role="radio"
                aria-checked={state.how === how}
                onClick={() => set({ how })}
                className={`h-8 rounded px-3 text-sm font-semibold ${state.how === how ? "bg-raised text-ink ring-1 ring-line-strong" : "text-ink-2 hover:bg-raised"}`}
              >
                {label}
              </button>
            ))}
          </div>

          {state.how === "kinds" ? (
            <>
              <div
                className="flex flex-wrap gap-1.5"
                role="group"
                aria-label="종류 묶음"
              >
                {KIND_BUNDLES.map((b) => {
                  const present = b.kinds.filter((k) => kinds.has(k));
                  const on =
                    present.length > 0 &&
                    present.every((k) => state.kinds.includes(k));
                  return (
                    <button
                      key={b.id}
                      type="button"
                      aria-pressed={on}
                      title={b.hint}
                      disabled={present.length === 0}
                      onClick={() =>
                        set({
                          kinds: on
                            ? state.kinds.filter((k) => !present.includes(k))
                            : [
                                ...state.kinds.filter(
                                  (k) => k !== ANY && !present.includes(k),
                                ),
                                ...present,
                              ],
                        })
                      }
                      className={pill(on)}
                    >
                      {`${b.label} ${present.length}`}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-pressed={state.kinds.includes(ANY)}
                  title="나중에 생기는 종류도 들어갑니다"
                  onClick={() =>
                    set({ kinds: state.kinds.includes(ANY) ? [] : [ANY] })
                  }
                  className={pill(state.kinds.includes(ANY))}
                >
                  모든 종류
                </button>
              </div>
              <Combobox
                label="종류 추가"
                placeholder="Pod, Service 등을 검색해 하나씩 추가"
                adder
                value=""
                options={listed
                  .filter(
                    (k) => !state.kinds.includes(`${k.group}/${k.resource}`),
                  )
                  .map((k) => ({
                    value: `${k.group}/${k.resource}`,
                    label: k.kind,
                    note: k.group || "기본",
                  }))}
                onChange={(v) =>
                  v &&
                  set({ kinds: [...state.kinds.filter((k) => k !== ANY), v] })
                }
              />
              <Chips
                label="고른 종류"
                values={state.kinds}
                text={kindLabel}
                onRemove={(v) =>
                  set({ kinds: toggleIn(state.kinds, v, false) })
                }
              />
              <label className="flex max-w-md flex-col gap-1 text-sm font-semibold text-ink-2">
                이름 (비우면 모든 이름)
                <input
                  value={state.name}
                  maxLength={253}
                  placeholder="web-* 처럼 쓰면 web- 로 시작하는 것만"
                  onChange={(e) => set({ name: e.target.value })}
                  className={`${FIELD} font-normal`}
                />
              </label>
            </>
          ) : single === null ? (
            <p
              role="note"
              className="rounded-md bg-raised px-3 py-2 text-sm text-ink-2"
            >
              앱을 고르려면 1번에서 네임스페이스를 <b>하나만</b> 고르세요 (모든
              네임스페이스나 * 패턴은 안 됩니다).
            </p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
                <select
                  aria-label="앱 종류"
                  value={state.workload}
                  onChange={(e) =>
                    set({ workload: e.target.value, app: "", skip: [] })
                  }
                  className={FIELD}
                >
                  {APP_WORKLOADS.filter((w) => kinds.has(w)).map((w) => (
                    <option key={w} value={w}>
                      {kindLabel(w)}
                    </option>
                  ))}
                </select>
                <Combobox
                  label="앱"
                  placeholder={`${single} 에서 이름의 일부로 검색`}
                  value={state.app}
                  loading={apps.isFetching}
                  onSearch={setAppText}
                  options={(apps.data?.items ?? []).map((o) => ({
                    value: o.name,
                    label: o.name,
                  }))}
                  onChange={(v) => set({ app: v, skip: [] })}
                />
              </div>
              {state.app ? (
                <fieldset className="flex flex-col gap-1.5 rounded-md border border-line p-3">
                  <legend className="px-1 text-sm font-semibold text-ink-2">
                    함께 줄 것
                  </legend>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" checked disabled />
                    {`${kindLabel(state.workload)} ${state.app}`}
                    <span className="text-xs text-ink-3">앱 자신</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={state.owned}
                      onChange={(e) => set({ owned: e.target.checked })}
                    />
                    이 앱이 만든 ReplicaSet·Job·Pod
                    <span className="text-xs text-ink-3">
                      다시 만들어져 이름이 바뀌어도 이어집니다
                    </span>
                  </label>
                  {derived.relatedLoading ? (
                    <p className="text-xs text-ink-3">
                      이어진 것을 찾는 중입니다.
                    </p>
                  ) : null}
                  {related.map((r) => (
                    <label
                      key={relatedKey(r)}
                      className="flex flex-wrap items-center gap-2 text-sm text-ink"
                    >
                      <input
                        type="checkbox"
                        checked={!state.skip.includes(relatedKey(r))}
                        onChange={(e) =>
                          set({
                            skip: toggleIn(
                              state.skip,
                              relatedKey(r),
                              !e.target.checked,
                            ),
                          })
                        }
                      />
                      {`${r.kind} ${r.name}`}
                      <span className="text-xs text-ink-3">{r.via}</span>
                    </label>
                  ))}
                  {!derived.relatedLoading && related.length === 0 ? (
                    <p className="text-xs text-ink-3">
                      이어진 Service, ConfigMap 등을 찾지 못했습니다. 필요하면
                      종류로 고르기를 쓰세요.
                    </p>
                  ) : null}
                </fieldset>
              ) : null}
            </>
          )}
        </Row>

        <Row
          title="무엇을 할 수 있게"
          hint="묶음을 누르면 그 동작들이 골라집니다. 아래에서 하나씩 더하거나 뺍니다."
        >
          <div
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label="동작 묶음"
          >
            {ACTION_BUNDLES.map((b) => {
              const ids = b.actions.filter((a) => actionIds.has(a));
              const on =
                ids.length > 0 &&
                ids.length === state.actions.length &&
                ids.every((a) => state.actions.includes(a));
              return (
                <button
                  key={b.id}
                  type="button"
                  aria-pressed={on}
                  title={b.hint}
                  disabled={ids.length === 0}
                  onClick={() => set({ actions: on ? [] : ids })}
                  className={pill(on)}
                >
                  {b.label}
                </button>
              );
            })}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {(
              [
                [
                  "보기",
                  "클러스터를 바꾸지 않습니다",
                  actions.filter((p) => !p.change),
                ],
                [
                  "바꾸기",
                  "만료를 꼭 정합니다 (30일까지)",
                  actions.filter((p) => p.change),
                ],
              ] as const
            ).map(([title, hint, list]) => (
              <fieldset key={title} className="flex flex-col gap-0.5">
                <legend className="mb-1 text-xs font-bold text-ink-2">
                  {title} <span className="font-normal text-ink-3">{hint}</span>
                </legend>
                {list.map((p) => {
                  const n = fits(p);
                  return (
                    <label
                      key={p.id}
                      className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-ink"
                    >
                      <input
                        type="checkbox"
                        checked={state.actions.includes(p.id)}
                        onChange={(e) =>
                          set({
                            actions: toggleIn(
                              state.actions,
                              p.id,
                              e.target.checked,
                            ),
                          })
                        }
                      />
                      <span className="whitespace-nowrap">{p.label}</span>
                      {p.change ? (
                        <span className="whitespace-nowrap rounded-full bg-st-degraded-soft px-1.5 py-px text-2xs font-bold text-st-degraded">
                          바꿈
                        </span>
                      ) : null}
                      {targets.length > 0 && n < targets.length ? (
                        <span className="text-xs text-ink-3">
                          {n === 0
                            ? "고른 대상에 쓸 수 없음"
                            : `${n}/${targets.length}개 대상에만`}
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </fieldset>
            ))}
          </div>
        </Row>

        <Row
          title="언제까지"
          hint={
            change
              ? "바뀜 표시가 있는 동작은 만료를 꼭 정해야 하고, 30일을 넘길 수 없습니다."
              : "비우면 거둘 때까지 계속 씁니다."
          }
        >
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="만료 빨리 고르기"
          >
            {EXPIRY.map(([label, ms]) => (
              <button
                key={label}
                type="button"
                onClick={() =>
                  set({
                    expires: new Date(
                      Math.floor((Date.now() + ms - 60_000) / 60_000) * 60_000,
                    ).toISOString(),
                  })
                }
                className={pill(false)}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              disabled={change}
              onClick={() => set({ expires: "" })}
              className={pill(!state.expires)}
            >
              만료 없음
            </button>
          </div>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            <label className="flex flex-col gap-1 text-sm font-semibold text-ink-2">
              만료
              <input
                type="datetime-local"
                value={localTime(state.expires)}
                onChange={(e) =>
                  set({
                    expires: e.target.value
                      ? new Date(e.target.value).toISOString()
                      : "",
                  })
                }
                className={`${FIELD} font-normal`}
              />
            </label>
            <Toggle
              checked={state.delegable}
              onChange={(delegable) => set({ delegable })}
              title="받은 사람이 이 범위 안에서 다른 사람에게 다시 줄 수 있습니다"
            >
              다른 사람에게 나눠 줄 수 있게
            </Toggle>
          </div>
        </Row>
      </div>
      <section
        aria-label="고른 것 요약"
        className={`rounded-lg border bg-surface p-4 text-sm lg:sticky lg:top-0 ${result.count > QUICK_MAX ? "border-st-error" : "border-line"}`}
      >
        <p className="text-base font-bold text-ink">{`권한 ${result.count}개를 줍니다`}</p>
        {/* 문장으로: 누구에게 · 어디서 · 무엇에 · 무엇을 · 언제까지 */}
        <p className="mt-2 leading-7 text-ink-2">
          <b className="font-semibold text-ink">{who}</b>에게{" "}
          <b className="font-semibold text-ink">{where}</b>에서{" "}
          <b className="font-semibold text-ink">{what}</b>에 대한{" "}
          <b className="font-semibold text-ink">{chosen.length === 0 ? "(동작을 고르세요)" : chosen.map((p) => p.label).join(", ")}</b> 권한을{" "}
          <b className="font-semibold text-ink">{state.expires ? `${new Date(state.expires).toLocaleString("ko-KR", { dateStyle: "medium", timeStyle: "short" })}까지` : "기한 없이"}</b> 줍니다.
        </p>
        {chosen.length > 0 && left.length > 0 ? (
          <p className="mt-2 text-ink-2">{`할 수 없는 것: ${left.slice(0, 4).map((p) => p.label).join(", ")}${left.length > 4 ? ` 외 ${left.length - 4}개` : ""}`}</p>
        ) : null}
        <p className="mt-3 border-t border-line pt-3 text-xs text-ink-3">
          {`네임스페이스 ${state.how === "app" ? (single ? 1 : 0) : state.namespaces.length}곳 × 대상 ${targets.length}개 × 동작 ${state.actions.length}개`}
        </p>
        {result.skipped > 0 ? (
          <p className="mt-1 text-xs text-ink-3">{`동작이 맞지 않는 조합 ${result.skipped}개는 뺐습니다. 예: 로그 보기는 Pod에만, 재시작은 워크로드에만 씁니다.`}</p>
        ) : null}
        {result.held > 0 ? (
          <p className="mt-1 text-xs text-ink-3">{`이미 받은 권한 ${result.held}개는 다시 주지 않습니다.`}</p>
        ) : null}
        {result.count > QUICK_MAX ? (
          <p className="mt-1 font-semibold text-st-error">{`한 번에 ${QUICK_MAX}개까지 줄 수 있습니다. 모든 종류나 * 패턴으로 묶으면 수가 줄어듭니다.`}</p>
        ) : null}
        {targets.length > 0 && state.how === "app" ? (
          <p className="mt-1 break-words text-xs text-ink-3">{`대상: ${targets.map((t) => t.label).join(", ")}`}</p>
        ) : null}
      </section>
    </div>
  );
}
