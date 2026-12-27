import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { accessRequestsQuery } from "../../api/queries";
import type { AccessMe, AccessRequest, AccessScope, AccessUnit } from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { fitsResource, grantScopeText } from "../../lib/access";
import { UNSET } from "../../lib/policy";
import { formatFull, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { pill } from "./form";
import { BUTTON, Failure, FIELD, PRIMARY, Row, SheetFooter } from "./parts";
import { TargetFields } from "./TargetFields";
import { EditorSheet } from "./EditorSheet";

const DURATIONS = [
  [15, "15분"],
  [30, "30분"],
  [60, "1시간"],
  [120, "2시간"],
  [240, "4시간"],
  [480, "8시간"],
  [1440, "24시간"],
] as const;

const STATUS: Record<AccessRequest["status"], { text: string; color: string }> = {
  pending: { text: "기다리는 중", color: "bg-st-degraded-soft text-st-degraded" },
  approved: { text: "승인됨", color: "bg-st-healthy-soft text-st-healthy" },
  rejected: { text: "거절됨", color: "bg-st-error-soft text-st-error" },
  cancelled: { text: "거둠", color: "bg-sunken text-ink-3" },
  expired: { text: "만료됨", color: "bg-sunken text-ink-3" },
};

const minutesText = (m: number) => DURATIONS.find(([v]) => v === m)?.[1] ?? `${m}분`;

/** 요청할 수 있는 권한: 관리 권한이 아니고, 지금 쓸 수 있고, 예전 쿠버네티스 권한이 아닌 것. */
const requestable = (me: AccessMe) => me.catalog.filter((p) => !p.management && p.ready && !p.cluster);

/** 나에게 줄 권한을 요청한다. 승인한 사람의 권한에서 나오고, 정한 시간이 지나면 사라진다. */
function RequestForm({ me, ttlHours, onDone }: { me: AccessMe; ttlHours: number; onDone: () => void }) {
  const [scope, setScope] = useState<AccessScope>({ namespace: UNSET, group: "", resource: "", name: "" });
  const [permission, setPermission] = useState("");
  const [minutes, setMinutes] = useState(60);
  const [reason, setReason] = useState("");
  const [sent, setSent] = useState(false);
  const change = useChange();
  const resource = scope.resource ? `${scope.group}/${scope.resource}` : "";
  const options = requestable(me).filter((p) => !resource || fitsResource(p, resource));
  const chosen = options.find((p) => p.id === permission);
  // 노드는 네임스페이스가 없다
  const ready = chosen !== undefined && resource !== "" && scope.namespace !== UNSET && (scope.namespace !== "" || resource === "/nodes") && reason.trim() !== "";
  const durations = DURATIONS.filter(([v]) => v >= 30 || chosen?.maxMinutes).filter(([v]) => !chosen?.maxMinutes || v <= chosen.maxMinutes);
  const span = durations.some(([v]) => v === minutes) ? minutes : (durations.at(-1)?.[0] ?? 60);

  return (
    <form
      aria-label="권한 요청하기"
      className="flex min-h-full flex-col px-4 pt-2 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        setSent(false);
        change.mutate(
          async () => {
            const { namespace, group, resource: res, name, owner, key } = scope;
            await api.accessRequestCreate({ permission, scope: { namespace, group, resource: res, name, ...(owner ? { owner } : {}), ...(key ? { key } : {}) }, minutes: span, reason: reason.trim() });
          },
          {
            onSuccess: () => {
              setReason("");
              setSent(true);
            },
          },
        );
      }}
    >
      <p className="border-b border-line py-3 text-xs leading-5 text-ink-3">
        {`그 권한을 줄 수 있는 다른 관리자가 승인하면 바로 생기고, 정한 시간이 지나면 저절로 사라집니다. ${ttlHours}시간 안에 결정되지 않으면 요청이 만료됩니다.`}
      </p>
      <Row title="대상" hint="종류를 먼저 고르면 그 종류에 쓸 수 있는 권한만 나옵니다.">
        <TargetFields scope={scope} keyed={chosen?.keyed ?? false} label="요청할 대상" onChange={setScope} />
      </Row>
      <Row title="권한">
        <label className="flex max-w-md flex-col gap-1 text-sm font-semibold text-ink-2">
          <select aria-label="요청할 권한" value={permission} onChange={(e) => setPermission(e.target.value)} className={`${FIELD} font-normal`}>
            <option value="">{resource ? "고르세요" : "먼저 종류를 고르세요"}</option>
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          {chosen?.help ? <span className="text-xs leading-5 font-normal text-ink-3">{chosen.help}</span> : null}
        </label>
      </Row>
      <Row title="기간" hint={chosen?.maxMinutes ? `이 권한은 ${minutesText(chosen.maxMinutes)}까지만 요청할 수 있습니다.` : "승인된 때부터 셉니다."}>
        <div role="group" aria-label="쓸 시간" className="flex flex-wrap gap-1.5">
          {durations.map(([v, label]) => (
            <button key={v} type="button" aria-pressed={span === v} onClick={() => setMinutes(v)} className={pill(span === v)}>
              {label}
            </button>
          ))}
        </div>
      </Row>
      <Row title="이유" hint="승인하는 사람이 봅니다.">
        <label className="flex flex-col gap-1">
          <span className="sr-only">이유 (승인하는 사람이 봅니다)</span>
          <textarea value={reason} maxLength={500} rows={3} placeholder="예: checkout 장애 원인을 보려고" onChange={(e) => setReason(e.target.value)} className="rounded-md border border-line-strong bg-surface px-2.5 py-2 text-sm font-normal text-ink" />
        </label>
      </Row>
      <section aria-label="고른 것 요약" className="mb-4 rounded-lg border border-line bg-surface p-4 text-sm leading-7 text-ink-2">
        나에게 <b className="font-semibold text-ink">{scope.namespace === UNSET || scope.namespace === "" ? (resource === "/nodes" ? "클러스터" : "(네임스페이스를 고르세요)") : scope.namespace}</b>의{" "}
        <b className="font-semibold text-ink">{scope.resource ? `${scope.resource}${scope.name && scope.name !== "*" ? ` › ${scope.name}` : ""}` : "(종류를 고르세요)"}</b>에 대한 <b className="font-semibold text-ink">{chosen?.label ?? "(할 일을 고르세요)"}</b> 권한을{" "}
        <b className="font-semibold text-ink">{minutesText(span)}</b> 동안 요청합니다.
      </section>
      <SheetFooter
        note={
          sent ? (
            <p role="status" className="font-semibold text-st-healthy">
              요청했습니다. 승인되면 내 요청에 표시됩니다.
            </p>
          ) : (
            <Failure error={change.error} />
          )
        }
      >
        <button type="button" onClick={onDone} className={BUTTON}>
          닫기
        </button>
        <button type="submit" disabled={!ready || change.isPending} className={PRIMARY}>
          요청하기
        </button>
      </SheetFooter>
    </form>
  );
}

function RequestRow({ r, me, units, mine }: { r: AccessRequest; me: AccessMe; units: readonly AccessUnit[]; mine: boolean }) {
  const [note, setNote] = useState("");
  const change = useChange();
  const created = parseTime(r.createdAt);
  const decided = parseTime(r.decidedAt);
  const label = me.catalog.find((p) => p.id === r.permission)?.label ?? r.permission;
  return (
    <li className="grid gap-x-6 gap-y-3 px-5 py-4 md:grid-cols-[minmax(0,1fr)_minmax(240px,320px)]">
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-2 py-px text-xs font-bold ${STATUS[r.status].color}`}>{STATUS[r.status].text}</span>
          <strong className="text-ink">{mine ? label : `${r.userName}: ${label}`}</strong>
          <span className="text-sm text-ink-3">{`${minutesText(r.minutes)} 동안`}</span>
        </div>
        <p className="font-mono text-xs break-all text-ink-2">{grantScopeText(r.permission, r.scope, me.catalog, units)}</p>
        <p className="mt-1 rounded-md bg-sunken px-3 py-2 text-sm break-all text-ink">
          <span className="sr-only">이유: </span>
          {r.reason}
        </p>
        <p className="tnum text-xs text-ink-3">
          {created === null ? r.createdAt : `${formatFull(created)} 요청`}
          {decided === null ? "" : ` · ${formatFull(decided)} 결정`}
          {r.note ? ` · 메모: ${r.note}` : ""}
        </p>
      </div>
      {r.canDecide ? (
        <div className="flex flex-col gap-2 md:self-center">
          <input aria-label={`${r.userName}의 요청에 남길 메모`} placeholder="메모 (선택, 요청한 사람이 봅니다)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} className={FIELD} />
          <div className="flex gap-2">
            <button type="button" disabled={change.isPending} onClick={() => change.mutate(() => api.accessRequestDecide(r.id, true, note.trim()))} className={`${PRIMARY} flex-1 justify-center`}>
              {`승인 (${minutesText(r.minutes)})`}
            </button>
            <button type="button" disabled={change.isPending} onClick={() => change.mutate(() => api.accessRequestDecide(r.id, false, note.trim()))} className={`${BUTTON} hover:border-st-error hover:text-st-error`}>
              거절
            </button>
          </div>
        </div>
      ) : mine && r.status === "pending" ? (
        <div className="md:self-center md:justify-self-end">
          <button type="button" disabled={change.isPending} onClick={() => change.mutate(() => api.accessChange("DELETE", `/requests/${encodeURIComponent(r.id)}`))} className={BUTTON}>
            요청 거두기
          </button>
        </div>
      ) : null}
      <Failure error={change.error} />
    </li>
  );
}

function List({ title, items, me, units, mine, empty }: { title: string; items: readonly AccessRequest[]; me: AccessMe; units: readonly AccessUnit[]; mine: boolean; empty: string }) {
  return (
    <section aria-label={title} className="overflow-hidden rounded-lg border border-line bg-surface">
      <h3 className="border-b border-line px-5 py-3 text-base font-bold text-ink">{`${title} ${items.length}`}</h3>
      {items.length === 0 ? (
        <p className="px-5 py-4 text-sm text-ink-3">{empty}</p>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((r) => (
            <RequestRow key={r.id} r={r} me={me} units={units} mine={mine} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** 권한 요청과 승인. 승인할 수 있는지는 서버가 다시 판정한다. */
export function Requests({ me, units }: { me: AccessMe; units: readonly AccessUnit[] }) {
  const requests = useQuery({ ...accessRequestsQuery(), refetchInterval: 15_000 });
  const [picked, setPicked] = useState<"decide" | "mine" | "past" | null>(null);
  const [asking, setAsking] = useState(false);
  if (requests.isPending) return <SkeletonRows />;
  if (requests.isError) return <ErrorState error={requests.error} onRetry={() => void requests.refetch()} />;
  const items = requests.data.items;
  const toDecide = items.filter((r) => r.canDecide);
  const mine = items.filter((r) => r.user === me.id);
  const others = items.filter((r) => r.user !== me.id && !r.canDecide);
  // 결정할 요청 · 내 요청 · 지난 요청을 세그먼트로. 처음에는 결정할 것이 있으면 그것, 없으면 내 요청
  const segments = (
    [
      ["decide", "결정할 요청", toDecide.length, toDecide.length > 0 || !me.root],
      ["mine", "내 요청", mine.length, !me.root],
      ["past", "지난 요청", others.length, others.length > 0],
    ] as const
  ).filter(([, , , show]) => show);
  const fallback = toDecide.length > 0 ? "decide" : !me.root ? "mine" : "past";
  const seg = segments.some(([k]) => k === picked) ? picked : segments.some(([k]) => k === fallback) ? fallback : null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {segments.length > 1 ? (
          <div role="group" aria-label="요청 묶음" className="flex rounded-md border border-line-strong p-0.5">
            {segments.map(([k, label, n]) => (
              <button key={k} type="button" aria-pressed={seg === k} onClick={() => setPicked(k)} className={`h-8 rounded px-3 text-sm font-bold ${seg === k ? "bg-raised text-ink ring-1 ring-line-strong" : "text-ink-2 hover:bg-raised"}`}>
                {label}
                {k !== "past" ? <span className={`ml-1.5 tnum ${k === "decide" && n > 0 ? "text-accent" : "text-ink-3"}`}>{n}</span> : null}
              </button>
            ))}
          </div>
        ) : (
          <span />
        )}
        {me.root ? null : (
          <button type="button" onClick={() => setAsking(true)} className={PRIMARY}>
            권한 요청하기
          </button>
        )}
      </div>
      {asking ? (
        <EditorSheet title="권한 요청하기" size="md" onClose={() => setAsking(false)}>
          <RequestForm me={me} ttlHours={requests.data.ttlHours} onDone={() => setAsking(false)} />
        </EditorSheet>
      ) : null}
      {seg === "decide" ? <List title="결정할 요청" items={toDecide} me={me} units={units} mine={false} empty="기다리는 요청이 없습니다." /> : null}
      {seg === "mine" ? <List title="내 요청" items={mine} me={me} units={units} mine empty="최근 30일 동안 한 요청이 없습니다." /> : null}
      {seg === "past" ? <List title="지난 요청" items={others} me={me} units={units} mine={false} empty="" /> : null}
      {seg === null ? <EmptyState title="기다리는 요청이 없습니다" hint="다른 사람이 권한을 요청하면 여기에서 승인하거나 거절합니다." /> : null}
    </div>
  );
}
