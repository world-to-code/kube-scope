import { useState, type ReactNode } from "react";
import type { AccessGrant, AccessPermission, AccessUnit, ClusterState } from "../../api/types";
import { grantScopeText } from "../../lib/access";
import { useChange } from "../../lib/useChange";
import { errorMessage } from "../../lib/errors";
import { formatFull, parseTime } from "../../lib/time";

export const BUTTON = "inline-flex h-9 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:cursor-default disabled:opacity-50";
export const PRIMARY = "inline-flex h-9 shrink-0 items-center justify-center rounded-md bg-primary px-3.5 text-sm font-bold text-primary-ink hover:opacity-90 disabled:cursor-default disabled:opacity-50";
export const DANGER = "inline-flex h-9 shrink-0 items-center justify-center rounded-md bg-st-error px-3 text-sm font-bold text-surface disabled:opacity-50";
export const FIELD = "h-9 w-full min-w-0 rounded-md border border-line-strong bg-surface px-2.5 text-sm text-ink hover:border-ink-3";

export function Failure({ error }: { error: unknown }) {
  return error ? (
    <p role="alert" className="text-sm font-semibold text-st-error">
      {errorMessage(error)}
    </p>
  ) : null;
}

/** 한 번 더 눌러야 실행되는 버튼. 무엇이 사라지는지 먼저 보여 준다. */
export function Confirm({ label, name, warning, run }: { label: string; name: string; warning: string; run: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const change = useChange();
  if (!asking) {
    return (
      <button type="button" aria-label={`${name} ${label}`} onClick={() => setAsking(true)} className={BUTTON}>
        {label}
      </button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-sm text-ink-2">{warning}</p>
      <button type="button" disabled={change.isPending} onClick={() => change.mutate(run)} className={DANGER}>
        {label}
      </button>
      <button
        type="button"
        onClick={() => {
          setAsking(false);
          change.reset();
        }}
        className={BUTTON}
      >
        취소
      </button>
      <Failure error={change.error} />
    </div>
  );
}

/** 이름 하나를 받아 저장하는 한 줄짜리 양식. */
export function NameForm({ label, initial = "", submit, onDone, run }: { label: string; initial?: string; submit: string; onDone: () => void; run: (name: string) => Promise<void> }) {
  const [name, setName] = useState(initial);
  const change = useChange();
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        change.mutate(() => run(name.trim()), { onSuccess: onDone });
      }}
    >
      <input aria-label={label} placeholder={label} autoFocus required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} className={`${FIELD} max-w-[260px] flex-1`} />
      <button type="submit" disabled={change.isPending || !name.trim()} className={PRIMARY}>
        {submit}
      </button>
      <button type="button" onClick={onDone} className={BUTTON}>
        취소
      </button>
      <Failure error={change.error} />
    </form>
  );
}

const CLUSTER_STATE: Record<ClusterState, { text: string; color: string }> = {
  applied: { text: "쿠버네티스 권한(RBAC)도 적용됨", color: "text-st-healthy" },
  pending: { text: "아직 확인되지 않음. 적용 중이거나 관리기가 멈췄을 수 있습니다", color: "text-ink-3" },
  none: { text: "적용할 사람 없음", color: "text-ink-3" },
  denied: { text: "클러스터의 정책이나 권한이 거부함", color: "text-st-error" },
  missing: { text: "적용하지 못함. 네임스페이스가 없습니다", color: "text-st-error" },
  conflict: { text: "적용하지 못함. 같은 이름의 다른 바인딩이 있습니다", color: "text-st-error" },
  error: { text: "적용하지 못함. 다시 시도하는 중입니다", color: "text-st-error" },
};

export function GrantRow({ grant, catalog, units, children }: { grant: AccessGrant; catalog: readonly AccessPermission[]; units: readonly AccessUnit[]; children?: ReactNode }) {
  const expires = parseTime(grant.expires);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
      <div className="min-w-[220px] flex-1">
        <p className="flex flex-wrap items-center gap-2 text-base font-semibold text-ink">
          {catalog.find((p) => p.id === grant.permission)?.label ?? grant.permission}
          {grant.delegable ? <span className="rounded-full bg-accent-soft px-2 py-px text-xs font-bold text-accent">나눠 줄 수 있음</span> : null}
          {catalog.find((p) => p.id === grant.permission)?.ready === false ? <span className="rounded-full bg-sunken px-2 py-px text-xs font-bold text-ink-3">예전 권한, 효과 없음</span> : null}
        </p>
        <p className="mt-0.5 text-sm break-all text-ink-2">{grantScopeText(grant.permission, grant.scope, catalog, units, grant.channelName)}</p>
        {grant.cluster ? <p className={`mt-0.5 text-sm font-semibold ${CLUSTER_STATE[grant.cluster].color}`}>{CLUSTER_STATE[grant.cluster].text}</p> : null}
        {expires === null ? null : <p className="tnum mt-0.5 text-xs text-ink-3">{formatFull(expires)}까지</p>}
      </div>
      {children}
    </li>
  );
}

/** 한 줄: 왼쪽에 무엇을 고르는지, 오른쪽에 고르는 칸. */
export function Row({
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

/** 서랍 아래에 붙는 단추 줄. 오른쪽 끝이 주 단추다 (확인 창과 같은 차례: 닫기 → 주 단추). */
export function SheetFooter({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div className="sticky bottom-0 -mx-4 mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-line bg-surface px-4 py-3 sm:-mx-6 sm:px-6">
      {note ? <div className="mr-auto min-w-0 text-sm">{note}</div> : null}
      {children}
    </div>
  );
}
