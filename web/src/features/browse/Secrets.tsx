import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, api } from "../../api/client";
import type { ConfigValue, SecretKeys, SecretList } from "../../api/types";
import { EmptyState, SkeletonRows } from "../../components/States";
import { useNow } from "../../lib/clock";
import { namespaceLabel } from "../../lib/kinds";
import { formatAge } from "../../lib/resourceTable";
import { formatClock, formatFull, parseTime } from "../../lib/time";

type Load<T> = { at: "closed" } | { at: "loading" } | { at: "open"; data: T } | { at: "failed"; message: string };

/** 열 때 한 번 읽고, 닫거나 화면을 떠나면 버린다. 읽는 중에 닫으면 요청을 끊는다. */
function useLive<T>(read: (signal: AbortSignal) => Promise<T>, failText: string) {
  const [state, setState] = useState<Load<T>>({ at: "closed" });
  const request = useRef<AbortController | null>(null);
  const reader = useRef(read);
  useEffect(() => {
    reader.current = read;
  });
  useEffect(() => () => request.current?.abort(), []);
  const open = useCallback(async () => {
    request.current?.abort();
    const mine = new AbortController();
    request.current = mine;
    setState({ at: "loading" });
    let next: Load<T>;
    try {
      next = { at: "open", data: await reader.current(mine.signal) };
    } catch (err) {
      next = { at: "failed", message: err instanceof ApiError ? err.message : failText };
    }
    if (!mine.signal.aborted) setState(next);
  }, [failText]);
  const close = useCallback(() => {
    request.current?.abort();
    setState({ at: "closed" });
  }, []);
  return { state, open, close };
}

const button = "inline-flex h-8 items-center rounded-md border border-line-strong bg-surface px-2.5 text-xs font-bold text-ink hover:bg-raised";

function SecretValueView({ namespace, name, dataKey }: { namespace: string; name: string; dataKey: string }) {
  const { state, open, close } = useLive<ConfigValue>((signal) => api.secretValue({ namespace, name, key: dataKey }, signal), "값을 읽지 못했습니다.");
  const shown = state.at === "open" || state.at === "loading";
  const readAt = state.at === "open" ? parseTime(state.data.readAt) : null;
  return (
    <div>
      <button type="button" onClick={() => (shown ? close() : void open())} aria-expanded={state.at === "open"} aria-label={`${dataKey} ${state.at === "open" ? "값 숨기기" : state.at === "loading" ? "읽기 취소" : "값 보기"}`} className={button}>
        {state.at === "open" ? "숨기기" : state.at === "loading" ? "읽는 중, 취소" : "값 보기"}
      </button>
      {state.at === "failed" ? <p role="alert" className="mt-1.5 text-sm text-st-error">{state.message}</p> : null}
      {state.at === "open" ? (
        <>
          <p className="mt-1.5 text-xs text-ink-3">
            {readAt === null ? "" : `${formatClock(readAt)}에 읽은 값`}
            {state.data.binary ? " (바이너리, base64)" : ""}
          </p>
          <pre tabIndex={0} aria-label={`${dataKey} 값`} className="mt-1 max-h-[320px] overflow-auto rounded-md border border-line bg-sunken p-2.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-ink">
            {state.data.value || "(빈 값)"}
          </pre>
        </>
      ) : null}
    </div>
  );
}

/** 키 보기 단추. 누르면 모달을 열고 그때 키 이름을 읽는다. 표 안에서 펼치면 이름 칸이 좁아져 읽을 수 없었다. */
function SecretKeysView({ namespace, name }: { namespace: string; name: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={`${name} 키 보기`} className={button}>
        키 보기
      </button>
      {open ? <SecretKeysDialog namespace={namespace} name={name} onClose={close} /> : null}
    </>
  );
}

function SecretKeysDialog({ namespace, name, onClose }: { namespace: string; name: string; onClose: () => void }) {
  const { state, open } = useLive<SecretKeys>((signal) => api.secretKeys({ namespace, name }, signal), "키를 읽지 못했습니다.");
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void open();
  }, [open]);
  useEffect(() => {
    const before = document.activeElement;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, [onClose]);
  return createPortal(
    <div className="fade-in fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
      <button type="button" tabIndex={-1} aria-label="닫기" className="absolute inset-0 cursor-default" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={`Secret ${name}`}
        tabIndex={-1}
        className="pop-in relative flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-line bg-surface shadow-pop outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3">
          <div className="min-w-0">
            <h3 className="font-mono text-base font-bold break-all text-ink">{name}</h3>
            <p className="text-xs text-ink-3">{`${namespaceLabel(namespace)} · 키 이름과 값은 누를 때 내 권한으로 읽고, 저장하지 않습니다. 읽을 때마다 감사 기록이 남습니다.`}</p>
          </div>
          <button type="button" onClick={onClose} className={button}>
            닫기
          </button>
        </div>
        <div className="min-h-0 overflow-auto px-5 py-3">
          {state.at === "loading" || state.at === "closed" ? <SkeletonRows rows={3} height={40} /> : null}
          {state.at === "failed" ? <p role="alert" className="text-sm text-st-error">{state.message}</p> : null}
          {state.at === "open" ? (
            <ul aria-label={`${name}의 키`} className="flex flex-col gap-2">
              {state.data.keys.map((k) => (
                <li key={k.name} className="rounded-md border border-line p-2.5">
                  <div className="mb-1.5 flex items-baseline gap-2">
                    <code className="font-mono text-sm break-all text-ink">{k.name}</code>
                    <span className="tnum shrink-0 text-xs text-ink-3">{k.bytes.toLocaleString("ko-KR")}바이트</span>
                  </div>
                  <SecretValueView namespace={namespace} name={name} dataKey={k.name} />
                </li>
              ))}
              {state.data.keys.length === 0 ? <li className="text-sm text-ink-2">값을 볼 수 있는 키가 없습니다.</li> : null}
              {state.data.hidden > 0 ? <li className="text-xs text-ink-3">권한이 없는 키 {state.data.hidden}개는 이름도 보여 주지 않습니다.</li> : null}
            </ul>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Secret 은 에이전트가 수집하지 않는다. 이 화면이 열릴 때 로그인한 사용자의 KubeScope 권한과 쿠버네티스 RBAC 으로 지금 목록을 읽는다.
 * 목록에는 이름, 종류, 키 개수만 있고, 키 이름과 값은 누를 때마다 따로 읽는다. 읽을 때마다 감사 기록이 남는다.
 */
export function SecretsView({ namespace, q }: { namespace: string | null; q: string }) {
  if (!namespace) return <EmptyState title="네임스페이스를 먼저 고르세요" hint="Secret은 수집하지 않고, 네임스페이스 하나씩 그때 권한을 확인해 읽습니다." />;
  return <SecretTable key={namespace} namespace={namespace} q={q} />;
}

function SecretTable({ namespace, q }: { namespace: string; q: string }) {
  const now = useNow();
  const { state, open } = useLive<SecretList>((signal) => api.secretList({ namespace }, signal), "목록을 읽지 못했습니다.");
  useEffect(() => {
    void open();
  }, [open]);

  if (state.at === "loading" || state.at === "closed") return <SkeletonRows rows={6} height={40} />;
  if (state.at === "failed") return <EmptyState title="Secret 목록을 읽지 못했습니다" hint={state.message} />;
  const needle = q.trim().toLowerCase();
  const rows = state.data.items.filter((r) => !needle || r.name.toLowerCase().includes(needle));
  const readAt = parseTime(state.data.readAt);
  const th = "px-4 py-2 text-left text-xs font-bold text-ink-2";
  const td = "px-4 py-2 align-top text-sm text-ink";
  return (
    <div>
      <p className="px-4 pt-3 text-xs text-ink-3">
        {namespaceLabel(namespace)}의 Secret을 내 권한으로 {readAt === null ? "읽었습니다" : `${formatClock(readAt)}에 읽었습니다`}. 키 이름과 값은 누를 때 읽고, 저장하지 않습니다.
        {state.data.more ? " 너무 많아 앞부분만 읽었습니다." : ""}
      </p>
      {rows.length === 0 ? (
        <EmptyState title={needle ? "맞는 Secret이 없습니다" : "볼 수 있는 Secret이 없습니다"} />
      ) : (
        <table aria-label="Secret 목록" className="mt-2 w-full border-collapse">
          <thead>
            <tr className="border-b border-line">
              <th className={th}>이름</th>
              <th className={th}>종류</th>
              <th className={`${th} text-right`}>키</th>
              <th className={th}>만든 지</th>
              <th className={th}>내용</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => {
              const created = parseTime(r.created);
              return (
                <tr key={r.name}>
                  <td className={`${td} min-w-[16rem] font-mono break-all`}>{r.name}</td>
                  <td className={`${td} whitespace-nowrap text-ink-2`}>{r.type || "—"}</td>
                  <td className={`${td} tnum text-right`}>{r.keys}</td>
                  <td className={`${td} tnum text-ink-2`} title={created === null ? undefined : formatFull(created)}>
                    {created === null ? "—" : formatAge(now - created)}
                  </td>
                  <td className={`${td} w-px whitespace-nowrap`}>
                    <SecretKeysView namespace={namespace} name={r.name} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
