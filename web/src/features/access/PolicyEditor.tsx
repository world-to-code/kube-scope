import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { catalogKindsQuery, channelsQuery, metaQuery } from "../../api/queries";
import type { AccessGrant, AccessMe, AccessPreview, AccessStatement, AccessUnit } from "../../api/types";
import { YamlEditor } from "../../components/YamlEditor";
import { givable, grantScopeText, heldAt } from "../../lib/access";
import { errorMessage } from "../../lib/errors";
import { draftStatements, emptyDraft, type GrantDraft } from "../../lib/grantDraft";
import { formatPolicy, missing, parsePolicy, policyExamples, PROTECTED, toDocument, type PolicyFormat } from "../../lib/policy";
import { suggestPolicy, type PolicyHints } from "../../lib/policyComplete";
import { QUICK_MAX } from "../../lib/quickGrant";
import { useChange } from "../../lib/useChange";
import { draftProblem, firstUnit, useGrantDraft } from "../../lib/useGrantDraft";
import { GrantBuilder } from "./GrantBuilder";
import { BUTTON, Failure, PRIMARY, SheetFooter } from "./parts";

type Mode = "screen" | PolicyFormat;
const MODES: ReadonlyArray<{ mode: Mode; label: string; hint: string }> = [
  { mode: "screen", label: "화면", hint: "대상과 권한을 골라서 줍니다" },
  { mode: "yaml", label: "YAML", hint: "글로 쓰거나 붙여 넣습니다. 쓰는 자리에 맞는 값을 추천합니다" },
  { mode: "json", label: "JSON", hint: "글로 쓰거나 붙여 넣습니다. 쓰는 자리에 맞는 값을 추천합니다" },
];
interface Checked {
  document: string;
  items: AccessPreview[];
  drops: AccessGrant[];
}
const RESULT: Record<AccessPreview["result"], string> = {
  ok: "줄 수 있음",
  forbidden: "줄 권한이 없음",
  invalid: "올바르지 않음",
};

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
  ["unit", "관리 영역 ID. 사용자·채널·감사 기록·보안 관제·설정 권한에 쓰고 다른 항목과 함께 쓸 수 없습니다", "(추천 목록에서 고르기)"],
  ["channel", "채널 하나의 ID. channel 로 시작하는 동작에 씁니다", "(추천 목록에서 고르기)"],
  ["severity", "channel 과 함께: 이 심각도의 알림만 보입니다", "critical"],
  ["source", "channel 과 함께: 이 출처의 알림만 보입니다", "alertmanager, chatops, siem"],
];

/**
 * 권한을 화면이나 글(YAML, JSON)로 정하고, 서버에서 확인한 뒤 한 번에 준다.
 * 화면과 글은 같은 정책(statements)을 보여 준다. 확인한 뒤 고치면 다시 확인해야 줄 수 있다.
 */
export function PolicyEditor({ me, units, target: to, existing = [], canRevoke = false, onDone }: {
  me: AccessMe;
  units: readonly AccessUnit[];
  target: { user: string } | { group: string };
  /** 받는 사람이 이미 가진 권한. 같은 대상을 고르면 체크된 채로 나오고, 풀면 거둔다. */
  existing?: readonly AccessGrant[];
  canRevoke?: boolean;
  onDone: () => void;
}) {
  const offered = useMemo(() => givable(me), [me]);
  const ids = useMemo(() => new Set(offered.map((p) => p.id)), [offered]);
  const [mode, setMode] = useState<Mode>("screen");
  const [draft, setDraft] = useState<GrantDraft>(() => emptyDraft(firstUnit(units)));
  const derived = useGrantDraft(draft, me.catalog, units, existing);
  const channels = useQuery(channelsQuery());
  const meta = useQuery(metaQuery(null));
  const kinds = useQuery(catalogKindsQuery());
  // 글로 쓸 때 추천할 값. 이름은 쓸 때 찾는다.
  const hints: PolicyHints = {
    namespaces: (meta.data?.namespaces ?? []).filter((ns) => ns && !PROTECTED.includes(ns)),
    kinds: (kinds.data?.items ?? []).filter((k) => k.access !== "excluded"),
    actions: offered.map((p) => ({ id: p.id, label: p.label, ...(p.change ? { change: true } : {}) })),
    units: units.map((u) => ({ id: u.id, name: u.name })),
    channels: (channels.data?.items ?? []).filter((c) => !c.room).map((c) => ({ id: c.id, name: c.name })),
    names: async (namespace, group, resource, prefix) =>
      (await api.catalogObjects({ namespace, group, resource, limit: 30, ...(prefix ? { q: prefix } : {}) })).items.map((o) => o.name),
  };
  const [text, setText] = useState("");
  // 화면에서 고른 것으로 만든 글. 글을 고친 뒤 화면에 다녀와도, 화면에서 고른 것이 그대로면 고친 글을 지킨다.
  const [generated, setGenerated] = useState({ text: "", from: "" });
  const [format, setFormat] = useState<PolicyFormat>("yaml");
  const edited = text !== "" && text !== generated.text;
  const [problem, setProblem] = useState("");
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [drop, setDrop] = useState<ReadonlySet<string>>(new Set());
  const change = useChange();

  if (offered.length === 0) return <p className="px-5 py-4 text-sm text-ink-2">나눠 줄 수 있는 권한이 없습니다.</p>;

  const reset = () => {
    setChecked(null);
    setProblem("");
  };
  const markHeld = (list: readonly AccessGrant[], keep: boolean) => {
    const next = new Set(drop);
    for (const g of list) {
      if (keep) next.delete(g.id ?? "");
      else next.add(g.id ?? "");
    }
    setDrop(next);
    reset();
  };
  const screen = () => draftStatements(derived.result.entries, draft, me.catalog);
  /** 지금 보이는 것을 정책으로. 글을 읽을 수 없으면 이유를 보여 주고 null. */
  const current = async (): Promise<AccessStatement[] | null> => {
    if (mode === "screen") return screen();
    const parsed = await parsePolicy(text, mode);
    if ("error" in parsed) {
      setProblem(parsed.error);
      return null;
    }
    return parsed.statements;
  };
  const write = (made: string, as: PolicyFormat) => {
    setText(made);
    setFormat(as);
  };
  const switchTo = async (next: Mode) => {
    if (next === mode) return;
    reset();
    if (next === "screen") return setMode(next); // 쓴 글은 남겨 둔다
    if (mode === "screen") {
      const now = screen();
      const from = JSON.stringify(now);
      if (!edited || from !== generated.from) {
        const made = now.length > 0 ? await formatPolicy(now, next) : "";
        write(made, next);
        setGenerated({ text: made, from });
        return setMode(next);
      }
    }
    if (format !== next && text.trim() !== "") {
      const parsed = await parsePolicy(text, format);
      if ("error" in parsed) return setProblem(parsed.error); // 읽을 수 없는 글을 버리지 않는다
      write(await formatPolicy(parsed.statements, next), next);
    } else setFormat(next);
    setMode(next);
  };
  const load = async (next: AccessStatement[]) => {
    reset();
    if (mode !== "screen") write(await formatPolicy(next, mode), mode);
  };
  const check = async () => {
    reset();
    if (mode === "screen") {
      const { result, ctx } = derived;
      if (result.entries.length > QUICK_MAX) return setProblem(`한 번에 ${QUICK_MAX}개까지 줄 수 있습니다. 지금 ${result.entries.length}개입니다.`);
      const why = draftProblem(draft, result, ctx);
      if (why && drop.size === 0) return setProblem(why);
    }
    const now = await current();
    if (!now) return;
    // 이미 받은 동작을 다시 고른 것은 빼고, 동작이 없는 묶음도 뺀다 (받은 권한을 거두기만 할 수 있다).
    const gives = now
      .map((st) => {
        const held = heldAt(existing, st.resources);
        return { ...st, actions: st.actions.filter((a) => !held.has(a)) };
      })
      .filter((st) => st.actions.length > 0);
    const drops = existing.filter((g) => g.id && drop.has(g.id));
    if (gives.length === 0 && drops.length === 0) {
      setProblem(now.some((st) => st.actions.length > 0) ? "고른 것은 모두 이미 받은 권한입니다." : "줄 권한을 고르거나, 거둘 권한의 체크를 푸세요.");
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
      const items = gives.length > 0 ? await api.accessPreview(to, document) : [];
      const next = { document: JSON.stringify(document), items, drops };
      // 화면에서는 줄 권한이 이미 하나씩 보인다. 모두 줄 수 있고 거두는 것이 없으면 바로 준다
      if (mode === "screen" && drops.length === 0 && items.every((i) => i.result === "ok")) give(next);
      else setChecked(next);
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setChecking(false);
    }
  };
  const give = (what: Checked) => {
    // 확인한 바로 그 정책을 보내고, 거두기로 한 것을 거둔다. 주기가 실패하면 거두지 않는다.
    const statements = JSON.parse(what.document) as unknown[];
    change.mutate(
      async () => {
        if (statements.length > 0) await api.accessChange("POST", "/policies", { ...to, statements });
        for (const g of what.drops) await api.accessChange("DELETE", `/grants/${encodeURIComponent(g.id ?? "")}`);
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
      // 칸에서 Enter 를 눌러도 보내지 않는다. 아래 단추로만 준다
      onSubmit={(e) => e.preventDefault()}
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

        {examples.length > 0 && mode !== "screen" ? (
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

        {mode === "screen" ? (
          <>
            {edited ? <p className="text-xs text-ink-3">{`${format.toUpperCase()}에서 고친 글은 그 탭에 남아 있습니다. 화면에서 고른 것과는 따로 줍니다.`}</p> : null}
            <GrantBuilder
              draft={draft}
              derived={derived}
              offered={offered}
              units={units}
              existing={existing}
              dropped={drop}
              canRevoke={canRevoke}
              onHeld={markHeld}
              onChange={(next) => {
                setDraft(next);
                reset();
              }}
            />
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
                write(v, mode);
                reset();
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
                          <span className="font-semibold text-ink">{p.label}</span>
                          {p.change ? <span className="ml-1.5 rounded-full bg-st-degraded-soft px-1.5 py-px text-2xs font-bold text-st-degraded">기간 필수</span> : null}
                          {p.help ? <span className="block text-xs text-ink-3">{p.help}</span> : null}
                        </td>
                        <td className="py-1.5 text-xs">{p.channel ? "관리 영역(unit) 또는 채널(channel)" : p.top ? "맨 위 관리 영역(unit)" : p.management ? "관리 영역(unit)" : p.cluster ? "네임스페이스 전체" : p.resources.length ? p.resources.map((r) => r.replace(/^\//, "")).join(", ") : "모든 종류"}</td>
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
        <section aria-label="확인한 내용" ref={(el) => el?.scrollIntoView?.({ block: "nearest" })} className="rounded-lg border border-line bg-surface">
          <h4 className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">
            {!allowed ? "줄 수 없는 권한이 있어 아무것도 바꾸지 않습니다" : headline(checked.items.length, checked.drops.length)}
          </h4>
          <ul className="divide-y divide-line">
            {[...checked.items].sort((a, b) => Number(a.result === "ok") - Number(b.result === "ok")).map((item, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm">
                <div className="min-w-0">
                  <p className="font-semibold text-ink">{me.catalog.find((p) => p.id === item.permission)?.label ?? item.permission}</p>
                  <p className="break-all text-ink-2">{grantScopeText(item.permission, item.scope, me.catalog, units, channels.data?.items.find((c) => c.id === item.scope.channel)?.name)}</p>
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
                    <p className="break-all text-ink-2">{grantScopeText(g.permission, g.scope, me.catalog, units, g.channelName)}</p>
                  </div>
                  <span className="text-xs font-bold text-st-error">거둠 · 여기서 나눠 준 권한도 함께</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <SheetFooter
        note={
          problem ? (
            <p role="alert" className="font-semibold break-words text-st-error">
              {problem}
            </p>
          ) : (
            <Failure error={change.error} />
          )
        }
      >
        <button type="button" onClick={onDone} className={BUTTON}>
          닫기
        </button>
        {allowed ? (
          <button type="button" disabled={busy} onClick={() => give(checked)} className={PRIMARY}>
            {summary(checked.items.length, checked.drops.length)}
          </button>
        ) : (
          <button type="button" disabled={busy} onClick={() => void check()} className={PRIMARY}>
            {busy ? "확인하는 중" : mode !== "screen" || drop.size > 0 ? "확인하기" : derived.result.entries.length > 0 ? `권한 ${derived.result.entries.length}개 주기` : "권한 주기"}
          </button>
        )}
      </SheetFooter>
    </form>
  );
}
