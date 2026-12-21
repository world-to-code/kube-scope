import type { ReactNode } from "react";
import { SlackInline } from "../../components/SlackText";
import { botBlocks, textLine, type BotBlock } from "../../lib/slackText";

/** 이어진 줄: 목록은 표시와 내용을 나눠 맞추고, 경과는 시각을 앞에 세운다. */
function Lines({ lines }: { lines: readonly string[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      {lines.map((raw, i) => {
        const l = textLine(raw);
        if (!l.mark)
          return (
            <p key={i}>
              <SlackInline text={l.v} />
            </p>
          );
        return (
          <div key={i} className={`flex gap-2.5 ${l.depth === 1 ? "pl-6 text-ink-2" : ""}`}>
            {l.time ? <span className="tnum w-[68px] shrink-0 font-mono text-[13px] leading-[inherit] text-ink-3">{l.time}</span> : <span className={`shrink-0 ${l.mark === "•" ? "text-ink-3" : "tnum font-bold text-ink-2"}`}>{l.mark}</span>}
            <span className="min-w-0">
              <SlackInline text={l.v} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Slack 에서 버튼을 가리키는 안내. 화면에서는 버튼이 바로 아래에 있다. */
const BUTTON_HINT = /^아래 버튼으로 승인하면 실행됩니다\.?$/;

/** 이어진 같은 모양을 모은다: 영향·할 일·원인은 한 표로, 보통 줄은 한 문단 묶음으로. */
type Group = { t: "labels"; rows: [string, string][] } | { t: "lines"; lines: string[] } | Exclude<BotBlock, { t: "label" | "text" | "gap" }>;
function group(blocks: readonly BotBlock[]): Group[] {
  const out: Group[] = [];
  const useful = blocks.filter((b) => !(b.t === "text" && BUTTON_HINT.test(b.v)));
  let open = false; // 앞의 묶음에 이어도 되나 (빈 줄이 끊는다. 표는 끊지 않는다)
  for (const b of useful) {
    const last = out[out.length - 1];
    if (b.t === "gap") open = false;
    else if (b.t === "label") {
      if (last?.t === "labels") last.rows.push([b.label, b.v]);
      else out.push({ t: "labels", rows: [[b.label, b.v]] });
      open = false;
    } else if (b.t === "text") {
      if (open && last?.t === "lines") last.lines.push(b.v);
      else out.push({ t: "lines", lines: [b.v] });
      open = true;
    } else out.push(b);
  }
  return out;
}

const Heading = ({ children }: { children: ReactNode }) => <h4 className="text-[15px] font-bold text-ink">{children}</h4>;

/** 챗봇 글 본문. 영향·할 일·원인은 이름과 내용을 나눠 세우고, 근거 칸은 값을 크게, 절은 제목과 목록으로, 꼬리는 작게. */
export function BotBody({
  text,
  answered = false,
  className = "",
}: {
  text: string;
  /** 스레드에 조사 결과가 이미 달렸다 ("30~60초 뒤 …" 를 뺀다) */
  answered?: boolean;
  className?: string;
}) {
  return (
    <div className={`flex flex-col gap-4 text-[15px] leading-[1.7] break-words text-ink ${className}`}>
      {group(botBlocks(text, { answered })).map((b, i) => {
        switch (b.t) {
          case "lead":
            return (
              <p key={i} className="font-bold">
                <span className="mr-2 text-accent">{b.kind}</span>
                {b.v}
              </p>
            );
          case "labels":
            return (
              <dl key={i} className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5">
                {b.rows.map(([k, v], j) => (
                  <div key={j} className="contents">
                    <dt className="max-w-[9em] font-bold text-ink-2">{k}</dt>
                    <dd>
                      <SlackInline text={v} />
                    </dd>
                  </div>
                ))}
              </dl>
            );
          case "fields":
            return (
              <dl key={i} className="flex flex-wrap gap-x-8 gap-y-3 border-y border-line py-3">
                {b.rows.map(([k, v], j) => (
                  <div key={j}>
                    <dt className="text-[13px] leading-5 text-ink-3">{k}</dt>
                    <dd className="tnum font-bold">
                      <SlackInline text={v} />
                    </dd>
                  </div>
                ))}
              </dl>
            );
          case "section":
            return (
              <section key={i} className="flex flex-col gap-1.5">
                <Heading>{b.title}</Heading>
                <Lines lines={b.lines} />
              </section>
            );
          case "foot":
            return (
              <p key={i} className="text-[13px] text-ink-3">
                <SlackInline text={b.v.replace(/ · [^·`]*(·[^·`]*)*은 스레드에(?= ·|$)/, "")} />
              </p>
            );
          default:
            return <Lines key={i} lines={b.lines} />;
        }
      })}
    </div>
  );
}
