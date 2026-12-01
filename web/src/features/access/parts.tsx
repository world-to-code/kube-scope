import { useState, type ReactNode } from "react";
import type { AccessGrant, AccessPermission, AccessUnit } from "../../api/types";
import { scopeText } from "../../lib/access";
import { useChange } from "../../lib/useChange";
import { errorMessage } from "../../lib/errors";
import { formatFull, parseTime } from "../../lib/time";

export const BUTTON = "inline-flex h-9 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:cursor-default disabled:opacity-50";
export const PRIMARY = "inline-flex h-9 shrink-0 items-center justify-center rounded-md bg-accent px-3.5 text-sm font-bold text-accent-ink hover:opacity-90 disabled:cursor-default disabled:opacity-50";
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

export function GrantRow({ grant, catalog, units, children }: { grant: AccessGrant; catalog: readonly AccessPermission[]; units: readonly AccessUnit[]; children?: ReactNode }) {
  const expires = parseTime(grant.expires);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
      <div className="min-w-[220px] flex-1">
        <p className="flex flex-wrap items-center gap-2 text-base font-semibold text-ink">
          {catalog.find((p) => p.id === grant.permission)?.label ?? grant.permission}
          {grant.delegable ? <span className="rounded-full bg-accent-soft px-2 py-px text-xs font-bold text-accent">나눠 줄 수 있음</span> : null}
        </p>
        <p className="mt-0.5 text-sm break-all text-ink-2">{scopeText(grant.scope, units)}</p>
        {expires === null ? null : <p className="tnum mt-0.5 text-xs text-ink-3">{formatFull(expires)}까지</p>}
      </div>
      {children}
    </li>
  );
}
