import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

const PLUGINS = [remarkGfm];

// GitHub 댓글처럼: 표, 체크 목록, 지운 줄, 자동 링크. HTML 은 그리지 않고(skipHtml), 링크는 안전한 주소만(기본 urlTransform).
const COMPONENTS: Components = {
  p: ({ children }) => <p className="my-1 first:mt-0 last:mb-0">{children}</p>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer" className="font-semibold text-accent hover:underline">
      {children}
    </a>
  ),
  ul: ({ children }) => <ul className="my-1 list-disc pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="my-1 list-decimal pl-5">{children}</ol>,
  li: ({ children, className }) => (
    <li className={className?.includes("task-list-item") ? "list-none -ml-5" : undefined}>{children}</li>
  ),
  input: ({ checked }) => <input type="checkbox" checked={!!checked} disabled className="mr-1.5 accent-accent align-middle" />,
  blockquote: ({ children }) => <blockquote className="my-1 border-l-2 border-line-strong pl-3 text-ink-2">{children}</blockquote>,
  h1: ({ children }) => <p className="mt-2 mb-1 font-bold">{children}</p>,
  h2: ({ children }) => <p className="mt-2 mb-1 font-bold">{children}</p>,
  h3: ({ children }) => <p className="mt-2 mb-1 font-bold">{children}</p>,
  h4: ({ children }) => <p className="mt-2 mb-1 font-semibold">{children}</p>,
  h5: ({ children }) => <p className="mt-2 mb-1 font-semibold">{children}</p>,
  h6: ({ children }) => <p className="mt-2 mb-1 font-semibold">{children}</p>,
  hr: () => <hr className="my-2 border-line" />,
  table: ({ children }) => (
    <div className="my-1 overflow-x-auto">
      <table className="border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-line bg-raised px-2 py-1 text-left font-semibold">{children}</th>,
  td: ({ children }) => <td className="border border-line px-2 py-1">{children}</td>,
  // 다른 곳의 그림은 불러오지 않고 링크로 둔다
  img: ({ src, alt }) =>
    typeof src === "string" && src ? (
      <a href={src} target="_blank" rel="noreferrer" className="font-semibold text-accent hover:underline">
        {`그림${alt ? `: ${alt}` : ""}`}
      </a>
    ) : null,
  pre: ({ children, node }) => {
    const code = node?.children[0];
    const cls = code && code.type === "element" ? code.properties.className : undefined;
    const suggestion = Array.isArray(cls) && cls.includes("language-suggestion");
    return suggestion ? (
      <div className="my-1 overflow-hidden rounded border border-line">
        <p className="border-b border-line bg-raised px-2 py-1 text-xs font-semibold text-ink-2">제안한 바꿈</p>
        <pre className="overflow-x-auto bg-st-healthy-soft px-2 py-1 font-mono text-xs">{children}</pre>
      </div>
    ) : (
      <pre className="my-1 overflow-x-auto rounded bg-raised px-2 py-1.5 font-mono text-xs">{children}</pre>
    );
  },
  // 묶음 코드는 언어 이름(className)이 있거나 줄바꿈으로 끝난다. 나머지는 글 속 코드
  code: ({ children, className }) =>
    className || String(children).includes("\n") ? (
      <code>{children}</code>
    ) : (
      <code className="rounded bg-raised px-1 font-mono text-[0.85em]">{children}</code>
    ),
};

/** GitHub 식 Markdown 을 안전하게 그린다 (댓글, 리뷰 본문). */
export function MarkdownText({ text, className = "" }: { text: string; className?: string }) {
  return (
    <div className={`text-sm break-words text-ink ${className}`}>
      <Markdown remarkPlugins={PLUGINS} skipHtml components={COMPONENTS}>
        {text}
      </Markdown>
    </div>
  );
}
