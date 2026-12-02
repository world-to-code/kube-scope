import { useId, useState, type KeyboardEvent } from "react";

export interface Option {
  value: string;
  label: string;
  note?: string;
}

/**
 * 일부만 입력해 찾는 입력칸. free 면 목록에 없는 값도 그대로 쓴다 (web-* 등).
 * options 는 value 와 같은 값이면 label 을 보여 준다. 서버에서 찾을 때는 onSearch 로 입력한 말을 받는다.
 */
export function Combobox({
  label,
  value,
  options,
  onChange,
  onSearch,
  free = false,
  adder = false,
  placeholder,
  loading = false,
  className = "",
}: {
  label: string;
  value: string;
  options: readonly Option[];
  onChange: (value: string) => void;
  onSearch?: (text: string) => void;
  free?: boolean;
  /** 여러 개를 더하는 칸: 고르거나 Enter 를 눌렀을 때만 onChange 를 부르고 비운다. free 와 함께 쓰면 입력한 값을 그대로 더한다 */
  adder?: boolean;
  placeholder?: string;
  loading?: boolean;
  className?: string;
}) {
  const id = useId();
  // null 이면 입력 중이 아니다: 고른 값을 보여 준다.
  const [draft, setDraft] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const typed = (draft ?? "").trim().toLowerCase();
  const found = onSearch ? options : options.filter((o) => `${o.label} ${o.value} ${o.note ?? ""}`.toLowerCase().includes(typed));
  const shown = found.slice(0, 50);

  const chosen = options.find((o) => o.value === value)?.label ?? value;
  // 목록에서만 고를 때는 열면 비워서 바로 새로 찾게 한다. 고르지 않고 닫으면 원래 값이 남는다.
  const search = open && !free;

  const close = () => {
    setOpen(false);
    setDraft(null);
    setActive(-1);
    onSearch?.("");
  };
  const pick = (v: string) => {
    onChange(v);
    close();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // 한글을 조합하는 중의 Enter 는 글자를 끝내는 것이지 고르는 것이 아니다.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (shown.length === 0 ? -1 : (Math.max(a, step > 0 ? -1 : 0) + step + shown.length) % shown.length));
    } else if (e.key === "Enter" && open) {
      e.preventDefault(); // 고르는 중에는 양식을 보내지 않는다
      const option = shown[active];
      if (option) pick(option.value);
      else if (free) {
        const typedValue = (draft ?? "").trim();
        if (adder && typedValue) onChange(typedValue);
        close();
      }
    } else if (e.key === "Escape" && open) {
      e.stopPropagation();
      close();
    }
  };

  return (
    <div className={`relative min-w-0 ${className}`}>
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && shown[active] ? `${id}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        maxLength={253}
        placeholder={(search && chosen) || placeholder}
        value={draft ?? (search ? "" : chosen)}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={close}
        onKeyDown={onKeyDown}
        onChange={(e) => {
          setDraft(e.target.value);
          setOpen(true);
          setActive(-1);
          onSearch?.(e.target.value.trim());
          if (free && !adder) onChange(e.target.value.trim());
        }}
        className="h-9 w-full min-w-0 rounded-md border border-line-strong bg-surface px-2.5 text-sm font-normal text-ink hover:border-ink-3"
      />
      <ul
        id={`${id}-list`}
        role="listbox"
        aria-label={`${label} 후보`}
        hidden={!open}
        className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-md border border-line-strong bg-surface py-1 shadow-lg"
      >
        {shown.map((o, i) => (
          <li
            key={o.value}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === active}
            // 누르는 순간 입력칸이 초점을 잃으면 목록이 먼저 닫힌다.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(o.value)}
            onMouseEnter={() => setActive(i)}
            className={`flex min-h-9 cursor-pointer items-center justify-between gap-3 px-2.5 py-1 text-sm font-normal text-ink ${i === active ? "bg-accent-soft" : ""}`}
          >
            <span className="min-w-0 break-all">{o.label}</span>
            {o.note ? <span className="shrink-0 text-xs text-ink-3">{o.note}</span> : null}
          </li>
        ))}
        {found.length > shown.length ? (
          <li role="presentation" className="px-2.5 py-1 text-xs font-normal text-ink-3">
            더 있습니다. 이름을 더 입력하세요.
          </li>
        ) : null}
        {shown.length === 0 ? (
          <li role="presentation" className="px-2.5 py-1.5 text-sm font-normal text-ink-3">
            {loading ? "찾는 중" : free && adder ? "찾은 것이 없습니다. Enter 를 누르면 입력한 값을 더합니다." : free ? "찾은 것이 없습니다. 입력한 값을 그대로 쓸 수 있습니다." : "찾은 것이 없습니다."}
          </li>
        ) : null}
      </ul>
    </div>
  );
}
