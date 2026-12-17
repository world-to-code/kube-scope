import { slackPieces } from "../lib/slackText";

/** Slack mrkdwn 글. 줄마다 나눠 그리고, 꾸밈은 조각으로만 (HTML 을 해석하지 않는다). */
export function SlackText({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  const lines = text.split("\n");
  return (
    <div className={`flex flex-col break-words ${className}`}>
      {lines.map((line, i) =>
        line.trim() === "" ? (
          <span key={i} aria-hidden className="h-2" />
        ) : (
          <p
            key={i}
            className={
              line.startsWith("• ") || /^\s+◦ /.test(line)
                ? "pl-3 -indent-3"
                : ""
            }
          >
            {slackPieces(line).map((p, j) => {
              switch (p.t) {
                case "code":
                  return (
                    <code
                      key={j}
                      className="rounded bg-raised px-1 py-px font-mono text-[0.85em] text-ink"
                    >
                      {p.v}
                    </code>
                  );
                case "bold":
                  return (
                    <strong key={j} className="font-bold">
                      {p.v}
                    </strong>
                  );
                case "italic":
                  return (
                    <em key={j} className="text-ink-2">
                      {p.v}
                    </em>
                  );
                case "strike":
                  return <s key={j}>{p.v}</s>;
                case "link":
                  return (
                    <a
                      key={j}
                      href={p.href}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="text-accent underline underline-offset-2"
                    >
                      {p.v}
                    </a>
                  );
                default:
                  return <span key={j}>{p.v}</span>;
              }
            })}
          </p>
        ),
      )}
    </div>
  );
}
