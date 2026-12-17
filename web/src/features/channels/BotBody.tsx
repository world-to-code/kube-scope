import { SlackText } from "../../components/SlackText";
import { botBlocks } from "../../lib/slackText";

/** 챗봇 글 본문: 머리 줄은 굵게, 근거 칸은 표로, 절은 제목과 목록으로, 꼬리는 작게. */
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
  const blocks = botBlocks(text, { answered });
  return (
    <div className={`flex flex-col gap-0.5 break-words ${className}`}>
      {blocks.map((b, i) => {
        switch (b.t) {
          case "gap":
            return <span key={i} aria-hidden className="h-2" />;
          case "lead":
            return (
              <p key={i} className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-full bg-accent-soft px-1.5 py-px text-xs font-bold text-accent">
                  {b.kind}
                </span>
                <span className="font-bold text-ink">{b.v}</span>
              </p>
            );
          case "label":
            // 머리는 굵게 (Slack 의 *영향:* 처럼)
            return <SlackText key={i} text={`*${b.label}* ${b.v}`.trim()} />;
          case "fields":
            return (
              <dl
                key={i}
                className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 rounded-lg bg-raised px-3 py-2 text-[13px]"
              >
                {b.rows.map(([k, v], j) => (
                  <div key={j} className="contents">
                    <dt className="text-ink-3">{k}</dt>
                    <dd className="tnum text-ink">
                      <SlackText text={v} />
                    </dd>
                  </div>
                ))}
              </dl>
            );
          case "section":
            return (
              <section key={i} className="flex flex-col gap-0.5">
                <h4 className="text-xs font-bold text-ink-2">{b.title}</h4>
                <SlackText text={b.lines.join("\n")} />
              </section>
            );
          case "foot":
            return (
              <SlackText key={i} text={b.v} className="text-xs text-ink-3" />
            );
          default:
            return <SlackText key={i} text={b.v} />;
        }
      })}
    </div>
  );
}
