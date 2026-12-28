import { PageHead } from "../../components/PageHead";
import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import { accessMeQuery, costHeadQuery, costQuery } from "../../api/queries";
import type { CostPrice, CostReport } from "../../api/types";
import { SummaryCards, type SummaryItem } from "../../components/SummaryCards";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { CLUSTER_NAMESPACE_PARAM, namespaceLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { bytesText, coresText } from "../../lib/resourceTable";
import { BUTTON, FIELD, PRIMARY } from "../access/parts";
import { money, percent } from "./format";
import { FixPanel } from "./FixPanel";
import { useUidOf } from "./uidOf";
import { basisOf, coresQuantity, memoryQuantity, priceDelta, workloadDelta } from "./recommend";
import { CenterDialog, DialogActions } from "../../components/CenterDialog";
import { Drawer } from "../../components/Drawer";
import { IdleIcon, NamespacesIcon, OrphanIcon, SavingsIcon } from "../../components/icons";
import { hasFeature } from "../../lib/access";

const NO_USAGE = "사용량을 읽지 못함";

type View = "savings" | "namespaces" | "storage" | "nodes";
const VIEW_ICON: Record<View, typeof SavingsIcon> = { savings: SavingsIcon, namespaces: NamespacesIcon, storage: OrphanIcon, nodes: IdleIcon };

const HINT: Record<View, string> = {
  savings: "",
  namespaces:
    "네임스페이스마다 요청한 CPU·메모리와 PVC 크기로 센 한 달 비용입니다.",
  storage:
    "지금 있는 Pod 가 하나도 쓰지 않는 PVC 와, 아무 PVC 에도 묶이지 않은 PV 입니다.",
  nodes:
    "노드 위 Pod 들의 요청 합이 할당 가능량의 20% 아래인 노드입니다 (CPU·메모리 둘 다). 비우면 노드를 줄일 수 있습니다.",
};

const PAGE = 20;

/** 긴 표는 앞의 몇 줄만 그리고, 나머지는 단추로 더 편다. */
function useRows<T>(all: T[]): { rows: T[]; more: ReactNode } {
  const [shown, setShown] = useState(PAGE);
  const left = all.length - shown;
  return {
    rows: all.slice(0, shown),
    more:
      left > 0 ? (
        <div className="flex items-center justify-center gap-3 border-t border-line px-4 py-2.5">
          <button type="button" className={BUTTON} onClick={() => setShown(shown + PAGE)}>
            {`${Math.min(left, PAGE)}개 더 보기`}
          </button>
          <span className="tnum text-xs text-ink-3">{`${all.length}개 중 ${shown}개`}</span>
        </div>
      ) : null,
  };
}

function Table({
  label,
  head,
  more,
  children,
}: {
  label: string;
  head: string[];
  more?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-sm [&_td:first-child]:min-w-44">
        <thead>
          <tr className="border-b border-line text-left text-xs text-ink-3">
            {head.map((h, i) => (
              <th
                key={h}
                scope="col"
                className={`px-4 py-2 font-semibold whitespace-nowrap ${i > 0 ? "text-right" : ""}`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
    {more}
    </>
  );
}

const TD = "px-4 py-2 text-right tnum whitespace-nowrap";

function Savings({ r, onFix }: { r: CostReport; onFix: (key: string) => void }) {
  const [url] = useUrlState();
  const c = r.price.currency;
  const { rows, more } = useRows(r.workloads);
  if (r.workloads.length === 0)
    return (
      <EmptyState
        title="줄일 곳이 없습니다"
        hint={
          r.summary.measured === 0
            ? "사용량 기록이 하루가 넘은 Pod 가 아직 없습니다."
            : "요청이 사용량에 맞습니다."
        }
      />
    );
  return (
    <Table more={more}
      label="줄일 곳"
      head={[
        "워크로드",
        "CPU 요청 → 추천",
        "메모리 요청 → 추천",
        basisOf(r).head,
        "줄일 금액",
        "",
      ]}
    >
      {rows.map((w) => {
        const key = `${w.namespace}/${w.kind}/${w.name}`;
        const delta = w.under ? Math.max(0, workloadDelta(w, r.rates)) : -w.savings;
        return (
          <tr key={key} className="border-b border-line last:border-0">
            <td className="px-4 py-2">
              <Link
                to={{
                  pathname: "/resources",
                  search: carrySearch(url, { namespace: w.namespace, q: w.name }),
                }}
                className="font-bold text-ink hover:text-accent"
              >
                {`${w.namespace}/${w.name}`}
              </Link>
              <span className="ml-2 text-xs text-ink-3">
                {`${w.kind} · Pod ${w.pods}개`}
              </span>
            </td>
            <td className={TD}>
              <span className="text-ink-2">{coresQuantity(w.cpu)} →</span>{" "}
              <b className="text-ink">{coresQuantity(w.cpuWant)}</b>
            </td>
            <td className={TD}>
              <span className="text-ink-2">{memoryQuantity(w.memory)} →</span>{" "}
              <b className="text-ink">{memoryQuantity(w.memoryWant)}</b>
            </td>
            <td className={`${TD} text-ink-2`}>
              {`${coresText(w.cpuUsed)} · ${bytesText(w.memoryUsed)}`}
            </td>
            <td className={`${TD} font-bold`}>
              {w.under ? (
                <span className="text-st-error" title="요청이 사용보다 작음 · 올려야 합니다">{`+${money(delta, c)}`}</span>
              ) : (
                <span className="text-st-healthy">{money(-delta, c)}</span>
              )}
            </td>
            <td className="px-4 py-2 text-right">
              <button type="button" onClick={() => onFix(key)} className={BUTTON}>
                고치기
              </button>
            </td>
          </tr>
        );
      })}
    </Table>
  );
}

function Namespaces({ r }: { r: CostReport }) {
  const c = r.price.currency;
  const { rows, more } = useRows(r.namespaces);
  if (r.namespaces.length === 0)
    return <EmptyState title="볼 수 있는 네임스페이스가 없습니다" />;
  const top = Math.max(...r.namespaces.map((n) => n.total), 1);
  return (
    <Table more={more}
      label="네임스페이스별 비용"
      head={["네임스페이스", "몫", "CPU", "메모리", "저장소", "합계", "효율"]}
    >
      {rows.map((n) => (
        <tr key={n.namespace} className="border-b border-line last:border-0">
          <td className="px-4 py-2 font-bold text-ink">
            {namespaceLabel(n.namespace)}
          </td>
          <td className="px-4 py-2">
            <div
              className="ml-auto flex h-2 w-40 overflow-hidden rounded bg-raised"
              title={`CPU ${money(n.cpu, c)} · 메모리 ${money(n.memory, c)} · 저장소 ${money(n.storage, c)}`}
            >
              <span
                className="bg-accent"
                style={{ width: `${(n.cpu / top) * 100}%` }}
              />
              <span
                className="bg-st-healthy"
                style={{ width: `${(n.memory / top) * 100}%` }}
              />
              <span
                className="bg-st-degraded"
                style={{ width: `${(n.storage / top) * 100}%` }}
              />
            </div>
          </td>
          <td className={TD}>{money(n.cpu, c)}</td>
          <td className={TD}>{money(n.memory, c)}</td>
          <td className={TD}>{money(n.storage, c)}</td>
          <td className={`${TD} font-bold`}>{money(n.total, c)}</td>
          <td className={TD}>
            {r.partial ? "—" : n.efficiency === null ? "모름" : percent(n.efficiency)}
          </td>
        </tr>
      ))}
    </Table>
  );
}

function Storage({ r }: { r: CostReport }) {
  const [url] = useUrlState();
  const c = r.price.currency;
  const { rows, more } = useRows(r.orphans);
  if (r.orphans.length === 0)
    return <EmptyState title="버려진 저장소가 없습니다" />;
  return (
    <Table more={more} label="버려진 저장소" head={["이름", "상태", "크기", "월 비용"]}>
      {rows.map((o) => (
        <tr
          key={`${o.kind}/${o.namespace ?? ""}/${o.name}`}
          className="border-b border-line last:border-0"
        >
          <td className="px-4 py-2">
            <Link
              to={{
                pathname: "/resources",
                search: carrySearch(url, {
                  namespace: o.namespace ?? null,
                  kinds: [o.kind],
                  q: o.name,
                }),
              }}
              className="font-bold text-ink hover:text-accent"
            >
              {o.name}
            </Link>
            <span className="ml-2 text-xs text-ink-3">
              {o.kind === "PersistentVolume"
                ? "PV"
                : `PVC · ${namespaceLabel(o.namespace ?? "")}`}
            </span>
          </td>
          <td className={TD}>{o.phase}</td>
          <td className={TD}>{o.bytes > 0 ? bytesText(o.bytes) : "모름"}</td>
          <td className={`${TD} font-bold`}>
            {o.monthly === null ? "모름" : money(o.monthly, c)}
          </td>
        </tr>
      ))}
    </Table>
  );
}

function Nodes({ r }: { r: CostReport }) {
  const [url] = useUrlState();
  const c = r.price.currency;
  if (!r.nodes || r.nodes.length === 0)
    return <EmptyState title="남는 노드가 없습니다" />;
  return (
    <Table
      label="남는 노드"
      head={["노드", "Pod", "CPU 요청 몫", "메모리 요청 몫", "월 비용", ""]}
    >
      {r.nodes.map((n) => (
        <tr key={n.name} className="border-b border-line last:border-0">
          <td className="px-4 py-2">
            <Link
              to={{
                pathname: "/resources",
                search: carrySearch(url, {
                  namespace: null,
                  kinds: ["Node"],
                  q: n.name,
                }),
              }}
              className="font-bold text-ink hover:text-accent"
            >
              {n.name}
            </Link>
          </td>
          <td className={TD}>{n.pods}</td>
          <td className={TD}>{percent(n.cpuShare)}</td>
          <td className={TD}>{percent(n.memoryShare)}</td>
          <td className={`${TD} font-bold`}>{money(n.monthly, c)}</td>
          <td className="px-4 py-2 text-right">
            <DrainLink name={n.name} />
          </td>
        </tr>
      ))}
    </Table>
  );
}

/** 노드 자세히의 비우기(dry-run 미리 보기)로 바로 */
function DrainLink({ name }: { name: string }) {
  const uid = useUidOf("Node", "", name).data;
  if (!uid) return null;
  return (
    <Link to={`/inspect/${encodeURIComponent(uid)}?do=drain`} className={BUTTON}>
      비우기 미리 보기
    </Link>
  );
}

type PriceForm = {
  mode: CostPrice["mode"];
  currency: CostPrice["currency"];
  cpuHour: string;
  memoryGbHour: string;
  storageGbMonth: string;
  nodeMonth: string;
};

const MODES: { value: PriceForm["mode"]; label: string; note: string }[] = [
  { value: "rate", label: "자원 단가", note: "클라우드처럼 CPU·메모리 시간당 값으로" },
  { value: "node", label: "노드 한 대 월 비용", note: "직접 산 서버를 CPU·메모리 몫으로 나눠서" },
];

function PriceEditor({
  price,
  report,
  onDone,
}: {
  price: CostPrice;
  report: CostReport;
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const [f, setF] = useState<PriceForm>({
    mode: price.mode,
    currency: price.currency,
    cpuHour: String(price.cpuHour),
    memoryGbHour: String(price.memoryGbHour),
    storageGbMonth: String(price.storageGbMonth),
    nodeMonth: String(price.nodeMonth),
  });
  const save = useMutation({
    mutationFn: () =>
      api.setCostPrice({
        mode: f.mode,
        currency: f.currency,
        cpuHour: Number(f.cpuHour) || 0,
        memoryGbHour: Number(f.memoryGbHour) || 0,
        storageGbMonth: Number(f.storageGbMonth) || 0,
        nodeMonth: Number(f.nodeMonth) || 0,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cost"] });
      onDone();
    },
  });
  const num = (k: keyof PriceForm, label: string) => (
    <label className="flex flex-col gap-1 text-xs text-ink-2">
      {label}
      <input
        type="number"
        min="0"
        step="any"
        inputMode="decimal"
        aria-label={label}
        className={FIELD}
        value={f[k]}
        onChange={(e) => setF({ ...f, [k]: e.target.value })}
      />
    </label>
  );
  return (
    <form
      aria-label="단가"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <fieldset>
        <legend className="mb-1.5 text-xs font-semibold text-ink-2">정하는 방식</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {MODES.map((m) => (
            <label key={m.value} className="flex cursor-pointer gap-2.5 rounded-lg border border-line px-3 py-2.5 hover:border-line-strong has-checked:border-ink">
              <input type="radio" name="mode" value={m.value} checked={f.mode === m.value} onChange={() => setF({ ...f, mode: m.value })} className="mt-0.5 size-4 shrink-0 accent-ink" />
              <span className="min-w-0">
                <span className="block font-semibold text-ink">{m.label}</span>
                <span className="mt-0.5 block text-xs text-ink-3">{m.note}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-ink-2">
          통화
          <select
            aria-label="통화"
            className={FIELD}
            value={f.currency}
            onChange={(e) =>
              setF({ ...f, currency: e.target.value as PriceForm["currency"] })
            }
          >
            <option value="USD">USD</option>
            <option value="KRW">KRW</option>
          </select>
        </label>
        {f.mode === "node" ? (
          num("nodeMonth", "노드 한 대 월 비용")
        ) : (
          <>
            {num("cpuHour", "vCPU 시간당")}
            {num("memoryGbHour", "메모리 GiB 시간당")}
          </>
        )}
        {num("storageGbMonth", "저장소 GiB 월")}
      </div>
      <PricePreview report={report} f={f} />
      {save.isError ? (
        <p role="alert" className="text-sm text-st-error">
          저장하지 못했습니다. 값을 확인하세요 (노드 방식은 노드 비용이, 자원 방식은 CPU 나 메모리 단가가 있어야 합니다).
        </p>
      ) : null}
      <DialogActions>
        <button type="submit" className={PRIMARY} disabled={save.isPending}>
          저장
        </button>
        <button type="button" className={BUTTON} onClick={onDone}>
          닫기
        </button>
      </DialogActions>
    </form>
  );
}

/** 저장 전에: 이 단가면 월 비용이 어떻게 바뀌는지 */
function PricePreview({ report, f }: { report: CostReport; f: PriceForm }) {
  if (f.currency !== report.price.currency)
    return <p className="text-xs text-ink-3">통화를 바꾸면 금액을 새로 셉니다.</p>;
  const c = report.price.currency;
  const now = report.summary.monthly;
  const d = priceDelta(report, {
    mode: f.mode,
    cpuHour: Number(f.cpuHour) || 0,
    memoryGbHour: Number(f.memoryGbHour) || 0,
    storageGbMonth: Number(f.storageGbMonth) || 0,
    nodeMonth: Number(f.nodeMonth) || 0,
  });
  return (
    <section aria-label="바꾸면" className="rounded-lg bg-raised px-4 py-3 text-sm">
      <p className="text-xs font-semibold text-ink-3">바꾸면</p>
      <p className="tnum mt-1 text-ink">
        {`월 ${money(now, c)} → `}
        <b>{money(now + d, c)}</b>
        <span className={`ml-2 font-semibold ${d > 0 ? "text-st-error" : d < 0 ? "text-st-healthy" : "text-ink-3"}`}>
          {d === 0 ? "같음" : `${d > 0 ? "+" : "−"}${money(Math.abs(d), c)}`}
        </span>
      </p>
    </section>
  );
}

function priceText(r: CostReport): string {
  const p = r.price;
  const c = p.currency;
  const head = p.default
    ? "기본 단가(AWS 일반)"
    : p.mode === "node"
      ? `노드 한 대 월 ${money(p.nodeMonth, c)}`
      : "정한 단가";
  return `${head} · vCPU 시간당 ${money(r.rates.cpuHour, c, 4)} · 메모리 GiB 시간당 ${money(r.rates.memoryGbHour, c, 4)} · 저장소 GiB 월 ${money(r.rates.storageGbMonth, c, 3)}`;
}

/** 비용: 요청량과 사용량으로 한 달 비용을 추정하고, 줄일 곳과 버려진 것을 보여 준다. */
export default function CostPage() {
  const [url] = useUrlState();
  const [params, setParams] = useSearchParams();
  const namespace =
    url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM
      ? url.namespace
      : null;
  const full = useQuery(costQuery(namespace));
  // 전부 올 때까지 요청량만으로 아는 것을 먼저 보인다
  const waiting = !full.data || full.isPlaceholderData;
  const head = useQuery({ ...costHeadQuery(namespace), enabled: waiting });
  const me = useQuery({ ...accessMeQuery(), retry: false });
  const [editing, setEditing] = useState(false);
  const r = waiting ? (head.data ?? full.data) : full.data;
  const c = r?.price.currency ?? "USD";
  const s = r?.summary;
  // 사용량으로 세는 숫자는 전부 온 뒤에 안다
  const used = r && !r.partial ? r.summary : null;
  const workloads = r?.workloads ?? [];
  const views: { key: View; label: string; count?: number }[] = [
    { key: "savings", label: "줄일 곳", count: workloads.length },
    { key: "namespaces", label: "네임스페이스" },
    { key: "storage", label: "버려진 저장소", count: r?.orphans.length },
    ...(r?.nodes ? [{ key: "nodes" as const, label: "남는 노드", count: r.nodes.length }] : []),
  ];
  const fixing = workloads.find((w) => `${w.namespace}/${w.kind}/${w.name}` === params.get("fix"));
  const setFix = (key: string | null) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (key) next.set("fix", key);
      else next.delete("fix");
      return next;
    });
  const asked = params.get("view");
  const view = views.find((v) => v.key === asked)?.key ?? "savings";
  // 전부를 받지 못했으면, 먼저 온 것으로 볼 수 있는 탭만 남기고 나머지 자리에 까닭을 적는다
  const failed = full.isError && (!r || (view === "savings" && r.partial === true));
  // 사용량만 못 읽었으면 월 비용은 그대로 보이고, 사용량으로 세는 숫자는 모른다고 적는다
  const unread = full.isError ? "모름" : null;
  const savers = workloads.filter((w) => !w.under).length;
  const cards: SummaryItem[] = [
    {
      label: "월 비용",
      value: s ? money(s.monthly, c) : null,
      detail: s && `계산 ${money(s.compute, c)} · 저장소 ${money(s.storage, c)} · 요청량 기준`,
    },
    {
      label: "줄일 수 있는 금액",
      value: used ? money(used.savings, c) : unread,
      detail: unread && !used ? NO_USAGE : savers > 0 ? `워크로드 ${savers}곳` : "없음",
      tone: used && used.savings > 0 ? "healthy" : undefined,
      to: { search: "?view=savings" },
    },
    {
      label: "놀고 있는 몫",
      value: used ? money(used.idle, c) : unread,
      detail:
        unread && !used ? NO_USAGE : used && used.unmeasured > 0
          ? `사용량 모르는 Pod ${used.unmeasured}개 빼고`
          : "요청 − 사용량 p95",
      tone: used && used.idle > used.monthly * 0.3 ? "degraded" : undefined,
    },
    {
      label: "효율",
      value: !used ? unread : used.efficiency === null ? "모름" : percent(used.efficiency),
      detail: unread && !used ? NO_USAGE : "사용량 p95 ÷ 요청",
      tone:
        used && used.efficiency !== null && used.efficiency < 0.4 ? "degraded" : undefined,
    },
  ];
  return (
    <div className="relative h-full">
    <div className="flex h-full min-h-0 flex-col">
      <PageHead
        title="비용"
        note={`요청량 기준 한 달(730시간) 추정${namespace ? ` · ${namespaceLabel(namespace)}` : ""}`}
        actions={
          r && hasFeature(me.data, "setting.cost") && !editing ? (
            <button type="button" className={BUTTON} onClick={() => setEditing(true)}>
              단가 바꾸기
            </button>
          ) : null
        }
      />
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-4 p-4 sm:p-6">
        <p className="-mb-1 text-xs text-ink-3" title="할인과 예약 인스턴스는 반영하지 않습니다">{r ? `단가: ${priceText(r)}` : "단가를 불러오는 중"}</p>
        {full.isError && !r ? null : <SummaryCards label="비용 요약" items={cards} />}
        {s && s.unknownSize > 0 ? (
          <p className="text-xs text-ink-3">
            크기를 모르는 PVC {s.unknownSize}개는 금액에서 뺐습니다 (agent 를
            새로 올리면 크기를 받습니다).
          </p>
        ) : null}
        <div
          role="tablist"
          aria-label="비용 보기"
          className="flex flex-wrap gap-1 border-b border-line"
        >
          {views.map((v) => (
            <button
              key={v.key}
              type="button"
              role="tab"
              aria-selected={view === v.key}
              onClick={() =>
                setParams((prev) => {
                  const next = new URLSearchParams(prev);
                  next.set("view", v.key);
                  return next;
                })
              }
              className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-bold ${view === v.key ? "border-accent text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}
            >
              {(() => {
                const Icon = VIEW_ICON[v.key];
                return <Icon width={16} height={16} />;
              })()}
              {v.label}
              {v.count ? <span className="tnum rounded-full bg-raised px-1.5 text-xs font-semibold text-ink-2">{v.count}</span> : null}
            </button>
          ))}
        </div>
        <p className="text-sm text-ink-2">
          {view === "savings"
            ? `요청이 추천보다 1.5배 넘게 크거나 사용보다 작은 워크로드입니다. 추천은 ${r && !r.partial ? basisOf(r).used : "사용량"}에 20% 여유를 둔 값입니다.${r?.refining ? " 14일 최대 사용량을 읽는 중이라 곧 바뀔 수 있습니다." : ""} 고치기를 누르면 사용 그래프, 바뀌는 줄, 영향을 보고 수정안(PR), 바로 적용, YAML 편집, kubectl 가운데 골라 바꿉니다.`
            : HINT[view]}
        </p>
        <section
          aria-label={views.find((v) => v.key === view)?.label}
          className="overflow-hidden rounded-lg border border-line bg-surface"
        >
          {failed ? (
            <ErrorState error={full.error} onRetry={() => void full.refetch()} />
          ) : !r || (view === "savings" && r.partial) ? (
            <SkeletonRows />
          ) : view === "savings" ? (
            <Savings r={r} onFix={setFix} />
          ) : view === "namespaces" ? (
            <Namespaces r={r} />
          ) : view === "storage" ? (
            <Storage r={r} />
          ) : (
            <Nodes r={r} />
          )}
        </section>
      </div>
    </div>
    </div>
      {editing && r ? (
        <CenterDialog label="단가 바꾸기" title="단가 바꾸기" onClose={() => setEditing(false)}>
          <PriceEditor price={r.price} report={r} onDone={() => setEditing(false)} />
        </CenterDialog>
      ) : null}
      {fixing && r ? (
        <Drawer label="고치기" side="right" className="w-full max-w-[560px] bg-surface" onClose={() => setFix(null)}>
          <FixPanel w={fixing} r={r} onClose={() => setFix(null)} />
        </Drawer>
      ) : null}
    </div>
  );
}
