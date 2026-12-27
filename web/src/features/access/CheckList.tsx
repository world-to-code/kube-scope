import { useState } from "react";
import { ANY } from "../../lib/access";
import { FIELD } from "./parts";

export interface CheckOption {
  value: string;
  label: string;
  note?: string;
}

const MAX = 200;

/**
 * 이름으로 걸러 여러 개를 고르는 목록. pattern 이면 web-* 처럼 별표를 넣어 규칙도 더할 수 있다.
 * onSearch 를 주면 거르는 일은 부르는 쪽(서버)이 한다. 고른 것은 거른 뒤에도 남는다.
 */
export function CheckList({
  label,
  options,
  selected,
  onChange,
  placeholder = "이름 검색",
  pattern = false,
  loading = false,
  empty = "맞는 것이 없습니다.",
}: {
  label: string;
  options: readonly CheckOption[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  pattern?: boolean;
  loading?: boolean;
  empty?: string;
}) {
  const [text, setText] = useState("");
  const typed = text.trim();
  const known = new Set(options.map((o) => o.value));
  // 규칙이나 지금은 없는 이름도 고른 것이면 맨 위에 보인다
  const all = [...selected.filter((v) => !known.has(v) && v !== ANY).map((v) => ({ value: v, label: v, note: v.includes(ANY) ? "이름 규칙" : "" })), ...options];
  const found = typed.includes(ANY) ? all : all.filter((o) => `${o.label} ${o.value} ${o.note ?? ""}`.toLowerCase().includes(typed.toLowerCase()));
  const canAdd = pattern && typed.includes(ANY) && typed !== ANY && !selected.includes(typed);
  const add = () => {
    onChange([...selected, typed]);
    setText("");
  };
  const toggle = (v: string, on: boolean) => onChange(on ? [...selected, v] : selected.filter((x) => x !== v));
  const allOn = found.length > 0 && found.every((o) => selected.includes(o.value));
  return (
    <div role="group" aria-label={label} className="overflow-hidden rounded-lg border border-line-strong bg-surface">
      <div className="flex items-center gap-2 border-b border-line p-2">
        <input
          type="search"
          aria-label={`${label} 검색`}
          placeholder={placeholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault(); // 양식을 보내지 않는다
            const only = found.length === 1 ? found[0] : undefined;
            if (canAdd) add();
            else if (typed && only && !selected.includes(only.value)) {
              toggle(only.value, true);
              setText("");
            }
          }}
          className={FIELD}
        />
        {found.length > 1 && found.length <= MAX ? (
          <button
            type="button"
            onClick={() => {
              const shown = found.map((o) => o.value);
              onChange(allOn ? selected.filter((v) => !shown.includes(v)) : [...selected, ...shown.filter((v) => !selected.includes(v))]);
            }}
            className="h-9 shrink-0 rounded-md px-2 text-xs font-bold text-ink-2 hover:bg-raised hover:text-ink"
          >
            {allOn ? "모두 해제" : typed ? "검색된 것 모두" : "모두 고르기"}
          </button>
        ) : null}
      </div>
      {canAdd ? (
        <button type="button" onClick={add} className="flex min-h-9 w-full items-center gap-2 border-b border-line bg-raised px-3 text-left text-sm font-semibold text-ink">
          <code className="font-mono">{typed}</code> 규칙 더하기
          <span className="text-xs font-normal text-ink-3">나중에 생기는 것도 들어갑니다</span>
        </button>
      ) : null}
      <ul className="max-h-52 overflow-y-auto py-1">
        {found.slice(0, MAX).map((o) => (
          <li key={o.value}>
            <label className="flex min-h-9 cursor-pointer items-center gap-2.5 px-3 text-sm text-ink hover:bg-raised">
              <input type="checkbox" checked={selected.includes(o.value)} onChange={(e) => toggle(o.value, e.target.checked)} />
              <span className="min-w-0 flex-1 truncate" title={o.label}>
                {o.label}
              </span>
              {o.note ? <span className="shrink-0 text-xs text-ink-3">{o.note}</span> : null}
            </label>
          </li>
        ))}
        {found.length === 0 ? <li className="px-3 py-4 text-sm text-ink-3">{loading ? "불러오는 중입니다." : empty}</li> : null}
        {found.length > MAX ? <li className="px-3 py-2 text-xs text-ink-3">{`${found.length - MAX}개가 더 있습니다. 이름으로 좁혀 보세요.`}</li> : null}
      </ul>
    </div>
  );
}
