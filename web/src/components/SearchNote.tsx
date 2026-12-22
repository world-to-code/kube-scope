import type { ParsedSearch } from "../lib/search";

/** 검색 칸 아래: 무엇으로 찾는 중인지, 틀려서 뺀 낱말이 무엇인지. 이름만 찾을 때는 비운다. */
export function SearchNote({ parsed }: { parsed: ParsedSearch }) {
  const only = parsed.parts.length <= 1 && parsed.names.length > 0;
  if (parsed.errors.length === 0 && (only || parsed.parts.length === 0))
    return null;
  return (
    <div className="flex flex-col gap-0.5 text-xs" aria-live="polite">
      {parsed.parts.length > 0 && !only ? (
        <p className="text-ink-2">{parsed.parts.join(" · ")}</p>
      ) : null}
      {parsed.errors.map((e) => (
        <p key={e} role="alert" className="font-semibold text-st-error">
          {e}
        </p>
      ))}
    </div>
  );
}
