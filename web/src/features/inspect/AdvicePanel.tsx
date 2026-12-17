import { useEffect, useState } from "react";
import { adviseManifest, type Advice, type AdviceHints, type UsageStat } from "../../lib/manifestAdvice";

const GROUP: Record<Advice["group"], string> = {
  usage: "요청량",
  probe: "준비 확인",
  security: "보안 설정",
  image: "이미지",
  reference: "참조",
};
const SMALL = "inline-flex h-7 items-center rounded-md border border-line-strong bg-surface px-2 text-xs font-bold text-ink hover:bg-raised disabled:opacity-50";

/**
 * 편집기 옆 추천. 쓰는 것을 멈추면 다시 본다. 누르면 그 줄로 가고, 고칠 수 있는 것은 사람이 고르면 넣는다.
 * 넣은 뒤에도 확인하기(dry-run)를 거쳐야 바뀐다.
 */
export function AdvicePanel({
  text,
  namespace,
  exists,
  usage,
  readOnly,
  onJump,
  onApply,
}: {
  text: string;
  namespace?: string;
  exists?: AdviceHints["exists"];
  usage?: UsageStat | null;
  readOnly?: boolean;
  onJump: (at: number) => void;
  onApply: (apply: (text: string) => string) => void;
}) {
  // 어느 글로 만든 추천인지 함께 둔다: 글이 바뀐 뒤의 옛 추천은 자리(컨테이너 순서)가 틀릴 수 있어 넣지 않는다
  const [result, setResult] = useState<{ text: string; items: Advice[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      adviseManifest(text, { ...(namespace ? { namespace } : {}), ...(exists ? { exists } : {}), usage: usage ?? null }).then(
        (a) => {
          if (live) setResult({ text, items: a });
        },
        () => {
          // 추천을 못 만들면 지난 것을 둔다
        },
      );
    }, 600);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [text, namespace, exists, usage]);

  const items = result?.items ?? null;
  const stale = result !== null && result.text !== text;
  const shown = (items ?? []).filter((a) => !hidden.has(a.id));
  const apply = (fix: (text: string) => string) => {
    try {
      const next = fix(text);
      setFailed(false);
      onApply(() => next);
    } catch {
      setFailed(true);
    }
  };
  return (
    <section aria-label="추천" className="flex flex-col gap-2 rounded-md border border-line bg-surface p-3">
      <h3 className="flex items-center gap-2 text-sm font-bold text-ink">
        추천
        {items ? <span className="tnum rounded bg-raised px-1.5 text-xs text-ink-2">{shown.length}</span> : null}
        <span className="text-xs font-normal text-ink-3">글을 바꾸지 않습니다. 고르면 넣고, 확인하기에서 다시 봅니다.</span>
      </h3>
      {items === null ? (
        <p className="text-xs text-ink-3">살펴보는 중입니다.</p>
      ) : shown.length === 0 ? (
        <p className="text-xs text-ink-3">추천할 것이 없습니다.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {shown.map((a) => (
            <li key={a.id} className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="rounded bg-raised px-1.5 text-xs font-semibold text-ink-2">{GROUP[a.group]}</span>
                {a.container ? <code className="font-mono text-xs text-ink-3">{a.container}</code> : null}
                <span className="text-sm font-semibold text-ink">{a.title}</span>
              </div>
              <p className="text-xs text-ink-2">{a.detail}</p>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={SMALL} onClick={() => onJump(a.at)}>
                  그 줄로
                </button>
                {a.fix ? (
                  <button type="button" className={SMALL} disabled={readOnly || stale} title={stale ? "글이 바뀌어 다시 살펴보는 중입니다" : undefined} onClick={() => a.fix && apply(a.fix.apply)}>
                    {a.fix.label}
                  </button>
                ) : null}
                <button type="button" className={`${SMALL} text-ink-3`} onClick={() => setHidden(new Set([...hidden, a.id]))}>
                  숨기기
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {failed ? <p role="alert" className="text-xs text-st-error">이 글에는 넣지 못했습니다. 그 줄로 가서 직접 고쳐 주세요.</p> : null}
      {usage === null ? <p className="text-xs text-ink-3">사용량 기록이 하루가 안 되어 요청량은 추천하지 않습니다.</p> : null}
    </section>
  );
}
