/** 한 줄 글. `백틱` 으로 싼 부분만 코드로 보인다 (챗봇이 쓴 까닭·근거처럼 Markdown 전체가 필요 없는 글). */
export function InlineText({ text }: { text: string }) {
  return text.split(/`([^`\n]+)`/).map((s, i) =>
    i % 2 ? (
      <code key={i} className="rounded bg-raised px-1 font-mono text-[0.9em] break-all">
        {s}
      </code>
    ) : (
      s
    ),
  );
}
