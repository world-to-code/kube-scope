import { useId, useRef, useState } from "react";
import type { Kind, ReachWorkload } from "../../api/types";
import { CloseIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { endText, NS_PREFIX, workloadKey } from "../../lib/reach";

interface Option {
  key: string;
  kind: Kind;
  label: string;
  note: string;
}
const MAX_SHOWN = 60;


/**
 * 출발지나 도착지를 여러 개 고른다. 목록에서 네임스페이스와 워크로드를 켜고 끄며, free 가 있으면 주소를 직접 적어 넣을 수 있다.
 * free 는 적은 글을 넣고 실패한 까닭을 돌려준다 (빈 글이면 성공).
 */
export function EndPicker({ label, placeholder, workloads, picked, onChange, free }: { label: string; placeholder: string; workloads: readonly ReachWorkload[]; picked: readonly string[]; onChange: (keys: string[]) => void; free?: (text: string) => string }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [error, setError] = useState("");
  const needle = text.trim().toLowerCase();
  const options: Option[] = [];
  let last = "";
  for (const w of workloads) {
    const ns = w.target.namespace;
    if (ns !== last && ns.includes(needle)) options.push({ key: NS_PREFIX + ns, kind: "Namespace", label: ns, note: "네임스페이스 전체" });
    last = ns;
    if (workloadKey(w).toLowerCase().includes(needle)) options.push({ key: workloadKey(w), kind: w.target.kind, label: w.target.name, note: ns });
  }
  // 네임스페이스를 먼저 고를 수 있게 앞에 모은다.
  const shown = [...options.filter((o) => o.kind === "Namespace"), ...options.filter((o) => o.kind !== "Namespace")].slice(0, MAX_SHOWN);
  const toggle = (key: string) => {
    setError("");
    onChange(picked.includes(key) ? picked.filter((k) => k !== key) : [...picked, key]);
  };
  const enter = () => {
    const option = shown[active];
    if (option) toggle(option.key);
    else if (needle === "") return;
    else if (free) {
      const failed = free(text);
      setError(failed);
      if (!failed) setText("");
    } else if (shown[0]) {
      toggle(shown[0].key);
      setText("");
    } else setError("목록에 있는 네임스페이스나 워크로드를 고르세요.");
  };
  return (
    <div
      className="relative flex min-w-0 flex-col gap-1.5"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <label htmlFor={id} className="text-sm font-bold text-ink">
        {label}
      </label>
      <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2 py-1.5 focus-within:border-accent">
        {picked.map((key) => (
          <span key={key} className="inline-flex h-7 max-w-full items-center gap-1 rounded bg-accent-soft pl-2 text-sm font-semibold text-ink">
            {key.startsWith(NS_PREFIX) ? <span className="text-xs font-normal text-ink-2">네임스페이스</span> : null}
            <span className="truncate">{endText(key)}</span>
            <button type="button" aria-label={`${label}에서 ${endText(key)} 빼기`} onClick={() => toggle(key)} className="inline-flex h-7 w-6 shrink-0 items-center justify-center text-ink-3 hover:text-ink">
              <CloseIcon width={10} height={10} />
            </button>
          </span>
        ))}
        <input
          ref={input}
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
          autoComplete="off"
          value={text}
          placeholder={picked.length === 0 ? placeholder : "더 넣기"}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(e) => {
            setText(e.target.value);
            setActive(-1);
            setError("");
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setOpen(true);
              setActive((n) => Math.max(-1, Math.min(shown.length - 1, n + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter") {
              e.preventDefault();
              enter();
            } else if (e.key === "Escape") setOpen(false);
            else if (e.key === "Backspace" && text === "" && picked.length > 0) onChange(picked.slice(0, -1));
          }}
          className="h-7 min-w-[160px] flex-1 bg-transparent px-1 text-sm text-ink outline-none placeholder:text-ink-3"
        />
      </div>
      {error ? (
        <p role="alert" className="text-sm font-semibold text-st-error">
          {error}
        </p>
      ) : null}
      {open ? (
        // 누를 때 입력란의 초점을 뺏지 않아야 여러 개를 이어서 고를 수 있다.
        <div onMouseDown={(e) => e.preventDefault()} className="pop-in absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-md border border-line-strong bg-surface shadow-lg">
          {free && needle !== "" ? (
            <button type="button" tabIndex={-1} onClick={enter} className="flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left text-sm font-bold text-accent hover:bg-raised">
              <span className="min-w-0 truncate font-mono">{text.trim()}</span> 넣기
            </button>
          ) : null}
          <ul id={`${id}-list`} role="listbox" aria-label={`${label} 목록`} aria-multiselectable="true" className="max-h-[300px] overflow-y-auto">
            {shown.map((o, i) => {
              const on = picked.includes(o.key);
              return (
                <li key={o.key} id={`${id}-${i}`} role="option" aria-selected={on} onClick={() => toggle(o.key)} className={`flex min-h-9 cursor-pointer items-center gap-2.5 px-3 py-1 text-sm ${i === active ? "bg-raised" : "hover:bg-raised"}`}>
                  <span aria-hidden="true" className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border text-2xs font-bold ${on ? "border-accent bg-accent text-surface" : "border-line-strong"}`}>
                    {on ? "✓" : ""}
                  </span>
                  <KindBadge kind={o.kind} />
                  <span className="min-w-0 truncate font-semibold text-ink">{o.label}</span>
                  <span className="ml-auto shrink-0 text-xs text-ink-3">{o.note}</span>
                </li>
              );
            })}
          </ul>
          {shown.length === 0 && !free ? <p className="px-3 py-3 text-sm text-ink-3">맞는 것이 없습니다.</p> : null}
          {options.length > MAX_SHOWN ? <p className="border-t border-line px-3 py-2 text-xs text-ink-3">{options.length - MAX_SHOWN}개가 더 있습니다. 이름을 적어 찾으세요.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
