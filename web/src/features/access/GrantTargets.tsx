import { useState, type ReactNode } from "react";
import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { catalogMatchQuery, catalogObjectsQuery, channelsQuery, graphQuery, metaQuery } from "../../api/queries";
import type { AccessUnit, CatalogKind } from "../../api/types";
import { SearchIcon } from "../../components/icons";
import { Toggle } from "../../components/States";
import { ALERT_SOURCES, ANY, unitRows } from "../../lib/access";
import { OWNERS, pickKey, type GrantDraft, type PickedResource } from "../../lib/grantDraft";
import { useDebounced } from "../../lib/hooks";
import { looksGenerated, PROTECTED } from "../../lib/policy";
import { KIND_BUNDLES, relatedTo } from "../../lib/quickGrant";
import { CheckList } from "./CheckList";
import { pill } from "./form";
import { FIELD } from "./parts";

type Change<K extends keyof GrantDraft> = (patch: Partial<GrantDraft[K]>) => void;

/** 두세 가지 방법 가운데 하나를 고르는 단추 줄. */
function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex self-start rounded-md border border-line-strong p-0.5">
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} onClick={() => onChange(v)} className={`h-8 rounded px-3 text-sm font-semibold ${v === value ? "bg-raised text-ink ring-1 ring-line-strong" : "text-ink-2 hover:text-ink"}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

function Label({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-xs font-bold text-ink-2">{text}</p>
      {children}
    </div>
  );
}

function useNamespaces() {
  const meta = useQuery(metaQuery(null));
  return { loading: meta.isPending, list: (meta.data?.namespaces ?? []).filter((ns) => ns && !PROTECTED.includes(ns)) };
}

/** 네임스페이스 여럿. 모든 네임스페이스를 고르면 목록은 접는다. */
function Namespaces({ label, value, onChange }: { label: string; value: readonly string[]; onChange: (next: string[]) => void }) {
  const { list, loading } = useNamespaces();
  const all = value.includes(ANY);
  return (
    <div className="flex flex-col gap-2">
      <label className="flex min-h-8 items-center gap-2.5 text-sm text-ink">
        <input type="checkbox" checked={all} onChange={(e) => onChange(e.target.checked ? [ANY] : [])} />
        모든 네임스페이스 <span className="text-xs text-ink-3">나중에 생기는 것도</span>
      </label>
      {all ? null : <CheckList label={label} placeholder="이름 검색 또는 team-*" pattern loading={loading} options={list.map((ns) => ({ value: ns, label: ns }))} selected={value} onChange={onChange} />}
    </div>
  );
}

/** 고른 워크로드와 이어진 Service, ConfigMap, HPA 등. 누르면 고른 것에 더한다. */
function RelatedPicks({ picks, kinds, onAdd }: { picks: readonly PickedResource[]; kinds: readonly CatalogKind[]; onAdd: (v: PickedResource[]) => void }) {
  const workloads = picks.filter((p) => OWNERS.has(`${p.group}/${p.resource}`));
  const spaces = [...new Set(workloads.map((p) => p.namespace))].slice(0, 3);
  const graphs = useQueries({ queries: spaces.map((ns) => ({ ...graphQuery(ns, null, false), refetchInterval: false as const })) });
  const toResource = (kind: string) => {
    const k = kinds.find((v) => v.kind === kind && v.namespaced);
    return k ? `${k.group}/${k.resource}` : undefined;
  };
  const have = new Set(picks.map(pickKey));
  const found = new Map<string, PickedResource>();
  spaces.forEach((ns, i) => {
    const graph = graphs[i]?.data;
    if (!graph) return;
    for (const w of workloads) {
      if (w.namespace !== ns) continue;
      for (const r of relatedTo(graph, w.kind, w.name, toResource)) {
        const at = r.resource.indexOf("/");
        const v = { group: r.resource.slice(0, at), resource: r.resource.slice(at + 1), kind: r.kind, namespace: ns, name: r.name };
        if (!have.has(pickKey(v))) found.set(pickKey(v), v);
      }
    }
  });
  const list = [...found.values()];
  if (list.length === 0) return null;
  return (
    <section aria-label="연결된 리소스" className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold text-ink-2">연결된 리소스</p>
        {list.length > 1 ? (
          <button type="button" onClick={() => onAdd(list)} className="h-7 rounded px-2 text-xs font-bold text-ink-2 hover:bg-raised hover:text-ink">
            모두 더하기
          </button>
        ) : null}
      </div>
      <ul className="flex flex-wrap gap-1.5">
        {list.slice(0, 20).map((v) => (
          <li key={pickKey(v)}>
            <button type="button" aria-label={`${v.kind} ${v.name} 더하기`} onClick={() => onAdd([v])} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-dashed border-line-strong px-2 text-xs text-ink-2 hover:border-ink-3 hover:text-ink">
              <span aria-hidden="true">+</span>
              <span className="text-ink-3">{v.kind}</span>
              <span className="truncate font-semibold">{v.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

const ALL_KINDS = "";

/** 이름으로 찾아 리소스를 하나씩 고른다. 종류와 네임스페이스를 바꿔도 고른 것은 남는다. */
function PickResources({ value, kinds, onChange }: { value: GrantDraft["resource"]; kinds: readonly CatalogKind[]; onChange: Change<"resource"> }) {
  const [kind, setKind] = useState("apps/deployments");
  const [namespace, setNamespace] = useState("");
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 250);
  const { list: namespaces } = useNamespaces();
  const at = kind.indexOf("/");
  const everyKind = kind === ALL_KINDS;
  const found = useInfiniteQuery({
    ...catalogObjectsQuery({ group: everyKind ? null : kind.slice(0, at), resource: everyKind ? null : kind.slice(at + 1), namespace: namespace || null, q }),
    enabled: !everyKind || q !== "",
  });
  const kindOf = (group: string, resource: string) => kinds.find((k) => k.group === group && k.resource === resource)?.kind ?? resource;
  const rows = everyKind && q === "" ? [] : (found.data?.pages ?? []).flatMap((p) => p.items).filter((o) => !PROTECTED.includes(o.namespace)).map((o): PickedResource => ({ group: o.group, resource: o.resource, kind: kindOf(o.group, o.resource), namespace: o.namespace, name: o.name }));
  const picked = new Set(value.picks.map(pickKey));
  const add = (list: readonly PickedResource[]) => onChange({ picks: [...value.picks, ...list.filter((v) => !picked.has(pickKey(v)))] });
  const remove = (list: readonly PickedResource[]) => {
    const gone = new Set(list.map(pickKey));
    onChange({ picks: value.picks.filter((v) => !gone.has(pickKey(v))) });
  };
  const allOn = rows.length > 0 && rows.every((r) => picked.has(pickKey(r)));
  const clusterWide = kinds.filter((k) => !k.namespaced);
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="리소스" className="overflow-hidden rounded-lg border border-line-strong bg-surface">
        <div className="grid gap-2 border-b border-line p-2 sm:grid-cols-[minmax(0,1fr)_170px_170px]">
          <div className="relative">
            <SearchIcon width={15} height={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input type="search" aria-label="리소스 이름 검색" placeholder="이름 검색" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} className={`${FIELD} pl-8`} />
          </div>
          <select aria-label="종류" value={kind} onChange={(e) => setKind(e.target.value)} className={FIELD}>
            <option value={ALL_KINDS}>모든 종류</option>
            <optgroup label="네임스페이스 안">
              {kinds.filter((k) => k.namespaced).map((k) => (
                <option key={`${k.group}/${k.resource}`} value={`${k.group}/${k.resource}`}>{k.kind}</option>
              ))}
            </optgroup>
            {clusterWide.length > 0 ? (
              <optgroup label="클러스터 전체">
                {clusterWide.map((k) => (
                  <option key={`${k.group}/${k.resource}`} value={`${k.group}/${k.resource}`}>{k.kind}</option>
                ))}
              </optgroup>
            ) : null}
          </select>
          <select aria-label="네임스페이스" value={namespace} onChange={(e) => setNamespace(e.target.value)} className={FIELD}>
            <option value="">모든 네임스페이스</option>
            {namespaces.map((ns) => <option key={ns} value={ns}>{ns}</option>)}
          </select>
        </div>
        {rows.length > 0 ? (
          <label className="flex min-h-8 cursor-pointer items-center gap-2.5 border-b border-line bg-sunken px-3 text-xs font-semibold text-ink-2">
            <input type="checkbox" checked={allOn} onChange={(e) => (e.target.checked ? add(rows) : remove(rows))} />
            {`보이는 ${rows.length}개 모두`}
          </label>
        ) : null}
        <ul aria-label="찾은 리소스" className="max-h-52 overflow-y-auto py-1">
          {rows.map((r) => (
            <li key={pickKey(r)}>
              <label className="flex min-h-9 cursor-pointer items-center gap-2.5 px-3 text-sm hover:bg-raised">
                <input type="checkbox" checked={picked.has(pickKey(r))} onChange={(e) => (e.target.checked ? add([r]) : remove([r]))} />
                <span className="min-w-0 flex-1 truncate font-semibold text-ink" title={r.name}>{r.name}</span>
                {everyKind ? <span className="shrink-0 text-xs text-ink-3">{r.kind}</span> : null}
                <span className="max-w-[40%] shrink-0 truncate text-xs text-ink-2">{r.namespace || "클러스터 전체"}</span>
              </label>
            </li>
          ))}
          {rows.length === 0 ? (
            <li className="px-3 py-6 text-center text-sm text-ink-3">
              {everyKind && q === "" ? "이름을 입력하면 모든 종류에서 찾습니다." : found.isError ? "목록을 불러오지 못했습니다." : found.isFetching ? "불러오는 중입니다." : "맞는 리소스가 없습니다."}
            </li>
          ) : null}
          {rows.length > 0 && found.hasNextPage ? (
            <li className="px-3 py-1.5">
              <button type="button" disabled={found.isFetchingNextPage} onClick={() => void found.fetchNextPage()} className="h-8 w-full rounded-md text-xs font-bold text-ink-2 hover:bg-raised">
                더 보기
              </button>
            </li>
          ) : null}
        </ul>
      </div>
      {value.picks.length > 0 ? (
        <section aria-label="고른 리소스" className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-bold text-ink-2">{`고른 리소스 ${value.picks.length}개`}</p>
            <button type="button" onClick={() => onChange({ picks: [] })} className="h-7 rounded px-2 text-xs font-bold text-ink-2 hover:bg-raised hover:text-ink">
              모두 빼기
            </button>
          </div>
          <ul className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
            {value.picks.map((v) => (
              <li key={pickKey(v)} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-line bg-sunken pr-1 pl-2 text-xs text-ink">
                <span className="text-ink-3">{v.kind}</span>
                <span className="truncate font-semibold">{v.namespace ? `${v.namespace}/${v.name}` : v.name}</span>
                <button type="button" aria-label={`${v.kind} ${v.name} 빼기`} onClick={() => remove([v])} className="grid size-5 place-items-center rounded text-ink-3 hover:bg-raised hover:text-ink">
                  ×
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {value.picks.some(looksGenerated) ? (
        <p role="note" className="rounded-md bg-st-degraded-soft px-3 py-2 text-xs leading-5 text-ink">
          Pod는 다시 뜰 때마다 이름이 바뀌어 권한이 끊깁니다. Deployment 같은 워크로드를 고르고 딸린 Pod를 함께 주세요.
        </p>
      ) : null}
      {value.picks.some((p) => OWNERS.has(`${p.group}/${p.resource}`)) ? (
        <Toggle checked={value.owned} onChange={(owned) => onChange({ owned })} title="재시작하거나 새 버전을 배포해 Pod 이름이 바뀌어도 이어집니다">
          워크로드에 딸린 Pod도 함께
        </Toggle>
      ) : null}
      <RelatedPicks picks={value.picks} kinds={kinds} onAdd={add} />
    </div>
  );
}

/** 네임스페이스와 종류로 고른다. 나중에 생기는 리소스도 들어간다. */
function PickSpaces({ value, kinds, onChange }: { value: GrantDraft["resource"]; kinds: readonly CatalogKind[]; onChange: Change<"resource"> }) {
  const listed = kinds.filter((k) => k.namespaced);
  const ids = new Set(listed.map((k) => `${k.group}/${k.resource}`));
  const all = value.kinds.includes(ANY);
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Label text="네임스페이스">
        <Namespaces label="네임스페이스" value={value.namespaces} onChange={(namespaces) => onChange({ namespaces })} />
      </Label>
      <Label text="종류">
        <div className="flex flex-col gap-2">
          <div className="flex min-h-8 flex-wrap items-center gap-1.5">
            <button type="button" aria-pressed={all} onClick={() => onChange({ kinds: all ? [] : [ANY] })} className={pill(all)}>
              모든 종류
            </button>
            {KIND_BUNDLES.map((b) => {
              const mine = b.kinds.filter((k) => ids.has(k));
              const on = !all && mine.length > 0 && mine.every((k) => value.kinds.includes(k));
              return mine.length === 0 ? null : (
                <button key={b.id} type="button" title={b.hint} aria-pressed={on} onClick={() => onChange({ kinds: on ? value.kinds.filter((k) => !mine.includes(k)) : [...new Set([...value.kinds.filter((k) => k !== ANY), ...mine])] })} className={pill(on)}>
                  {b.label}
                </button>
              );
            })}
          </div>
          {all ? null : <CheckList label="종류" placeholder="종류 검색" options={listed.map((k) => ({ value: `${k.group}/${k.resource}`, label: k.kind, note: k.group }))} selected={value.kinds} onChange={(next) => onChange({ kinds: next })} />}
        </div>
      </Label>
      <label className="flex flex-col gap-1.5 text-xs font-bold text-ink-2 xl:col-span-2">
        이름 규칙 (비우면 모든 이름)
        <input value={value.name} placeholder="web-*" onChange={(e) => onChange({ name: e.target.value })} className={`${FIELD} max-w-sm font-normal`} />
      </label>
    </div>
  );
}

export function ResourceTarget({ value, kinds, keyed, onChange }: { value: GrantDraft["resource"]; kinds: readonly CatalogKind[]; keyed: boolean; onChange: Change<"resource"> }) {
  return (
    <div className="flex flex-col gap-3">
      <Choice
        label="리소스 고르는 방법"
        value={value.how}
        options={[
          ["pick", "이름으로 고르기"],
          ["space", "네임스페이스로 고르기"],
        ]}
        onChange={(how) => onChange({ how })}
      />
      {value.how === "pick" ? <PickResources value={value} kinds={kinds} onChange={onChange} /> : <PickSpaces value={value} kinds={kinds} onChange={onChange} />}
      {keyed ? (
        <label className="flex flex-col gap-1.5 text-xs font-bold text-ink-2">
          ConfigMap·Secret 키 (비우면 모든 키)
          <input value={value.key} placeholder="app.yaml" onChange={(e) => onChange({ key: e.target.value })} className={`${FIELD} max-w-sm font-normal`} />
        </label>
      ) : null}
    </div>
  );
}

export function NodeTarget({ value, onChange }: { value: GrantDraft["node"]; onChange: Change<"node"> }) {
  const nodes = useQuery(catalogMatchQuery({ group: "", resource: "nodes", limit: 200 }, true));
  return (
    <div className="flex flex-col gap-2">
      <label className="flex min-h-8 items-center gap-2.5 text-sm text-ink">
        <input type="checkbox" checked={value.all} onChange={(e) => onChange({ all: e.target.checked })} />
        모든 노드 <span className="text-xs text-ink-3">나중에 더하는 것도</span>
      </label>
      {value.all ? null : <CheckList label="노드" pattern loading={nodes.isPending} options={(nodes.data?.items ?? []).map((n) => ({ value: n.name, label: n.name }))} selected={value.names} onChange={(names) => onChange({ names })} />}
    </div>
  );
}

export function TerminalTarget({ value, onChange }: { value: GrantDraft["terminal"]; onChange: Change<"terminal"> }) {
  return (
    <div className="flex flex-col gap-2">
      <Namespaces label="터미널 네임스페이스" value={value.namespaces} onChange={(namespaces) => onChange({ namespaces })} />
      <p className="text-xs leading-5 text-ink-3">터미널 안에서 치는 명령은 받은 리소스 권한 안에서만 됩니다. 로그 보기나 재시작이 필요하면 리소스에서 함께 주세요.</p>
    </div>
  );
}

export function UnitTarget({ label, units, value, hint, onChange }: { label: string; units: readonly AccessUnit[]; value: string; hint: string; onChange: (id: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={`${FIELD} max-w-sm`}>
        <option value="">영역을 고르세요</option>
        {unitRows(units).map(({ unit, depth }) => (
          <option key={unit.id} value={unit.id}>
            {"　".repeat(depth) + unit.name}
          </option>
        ))}
      </select>
      <p className="text-xs leading-5 text-ink-3">{hint}</p>
    </div>
  );
}

/** 위 셋은 Alertmanager, 나머지는 보안 관제도 쓰는 심각도 */
const SEVERITIES = ["critical", "high", "warning", "medium", "low", "info"];
const flip = (list: readonly string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** 채널을 고르고, 고른 채널에서 볼 수 있는 알림을 네임스페이스·심각도·출처로 좁힌다. */
export function ChannelTarget({ value, units, narrow, onChange }: { value: GrantDraft["channel"]; units: readonly AccessUnit[]; narrow: boolean; onChange: Change<"channel"> }) {
  const channels = useQuery(channelsQuery());
  const { list, loading } = useNamespaces();
  const [byUnit, setByUnit] = useState(value.unit !== "");
  // 질문방(나만 보는 것)과 채널이 정해지지 않은 알림은 권한을 따로 줄 수 없다
  const items = (channels.data?.items ?? []).filter((c) => !c.room && c.unit !== "");
  const unitName = (id: string) => units.find((u) => u.id === id)?.name ?? "";
  const narrowed = value.namespaces.length + value.severities.length + value.sources.length > 0;
  const [open, setOpen] = useState(narrowed);
  return (
    <div className="flex flex-col gap-4">
      <Choice
        label="채널 고르는 방법"
        value={byUnit ? "unit" : "pick"}
        options={[
          ["pick", "채널 고르기"],
          ["unit", "영역의 모든 채널"],
        ]}
        onChange={(how) => {
          setByUnit(how === "unit");
          onChange({ unit: how === "unit" ? (unitRows(units)[0]?.unit.id ?? "") : "" });
        }}
      />
      {byUnit ? (
        <UnitTarget label="채널의 관리 영역" units={units} value={value.unit} hint="이 영역과 아래 영역의 채널 모두이고, 나중에 만드는 채널도 들어갑니다. 알림은 좁힐 수 없습니다." onChange={(unit) => onChange({ unit })} />
      ) : (
        <>
          <CheckList
            label="채널"
            placeholder="채널 검색"
            loading={channels.isPending}
            empty="고를 수 있는 채널이 없습니다."
            options={items.map((c) => ({ value: c.id, label: `# ${c.name}`, note: unitName(c.unit) }))}
            selected={value.channels.map((c) => c.id)}
            onChange={(ids) => onChange({ channels: ids.map((id) => value.channels.find((c) => c.id === id) ?? { id, name: items.find((c) => c.id === id)?.name ?? id }) })}
          />
          <section aria-label="볼 수 있는 알림" className="flex flex-col gap-3">
            <p className="text-xs font-bold text-ink-2">볼 수 있는 알림</p>
            <Choice
              label="알림 범위"
              value={open ? "some" : "all"}
              options={[
                ["all", "모든 알림"],
                ["some", "일부 알림만"],
              ]}
              onChange={(v) => {
                setOpen(v === "some");
                if (v === "all") onChange({ namespaces: [], severities: [], sources: [] });
              }}
            />
            {open ? (
              <div className="grid gap-4 xl:grid-cols-2">
                <Label text="네임스페이스 (고르지 않으면 모두)">
                  <CheckList label="알림 네임스페이스" placeholder="이름 검색 또는 team-*" pattern loading={loading} options={list.map((ns) => ({ value: ns, label: ns }))} selected={value.namespaces} onChange={(namespaces) => onChange({ namespaces })} />
                </Label>
                <div className="flex flex-col gap-4">
                  <Label text="심각도 (고르지 않으면 모두)">
                    <div className="flex flex-wrap gap-1.5">
                      {SEVERITIES.map((v) => (
                        <button key={v} type="button" aria-pressed={value.severities.includes(v)} onClick={() => onChange({ severities: flip(value.severities, v) })} className={pill(value.severities.includes(v))}>
                          {v}
                        </button>
                      ))}
                    </div>
                  </Label>
                  <Label text="출처 (고르지 않으면 모두)">
                    <div className="flex flex-wrap gap-1.5">
                      {Object.entries(ALERT_SOURCES).map(([v, text]) => (
                        <button key={v} type="button" aria-pressed={value.sources.includes(v)} onClick={() => onChange({ sources: flip(value.sources, v) })} className={pill(value.sources.includes(v))}>
                          {text}
                        </button>
                      ))}
                    </div>
                  </Label>
                </div>
                {narrow ? null : <p className="text-xs text-ink-3 xl:col-span-2">고른 권한에는 알림 범위가 없습니다. 채널 글 보기, 챗봇에게 묻기, 챗봇 조치 승인에만 쓰입니다.</p>}
              </div>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}
