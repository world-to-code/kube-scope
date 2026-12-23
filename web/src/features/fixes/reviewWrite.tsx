import { useId, useState } from "react";
import type { FixReviewWrite } from "../../api/types";
import { errorMessage } from "../../lib/errors";
import { MarkdownText } from "../../components/MarkdownText";

/**
 * 글 쓰는 칸. Ctrl/⌘+Enter 로 보낸다. primary 는 바로 보내기, secondary 는 다른 길(리뷰에 넣기 등).
 */
export function Composer({
  label,
  placeholder,
  primary,
  secondary,
  onCancel,
  busy,
  error,
  initial = "",
  autoFocus,
  hint: hintText = "Markdown 그대로 GitHub 에 갑니다 · Ctrl+Enter 로 보내기",
}: {
  label: string;
  placeholder?: string;
  primary: { text: string; run: (body: string) => void | Promise<void> };
  secondary?: { text: string; run: (body: string) => void };
  onCancel?: () => void;
  busy?: boolean;
  error?: unknown;
  initial?: string;
  autoFocus?: boolean;
  hint?: string;
}) {
  const [text, setText] = useState(initial);
  const [preview, setPreview] = useState(false);
  const hint = useId();
  const empty = text.trim() === "";
  const submit = async () => {
    if (empty || busy) return;
    try {
      await primary.run(text.trim());
      setText("");
    } catch {
      // 실패하면 쓴 글을 남긴다. 까닭은 error 로 보인다
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-md border border-line bg-surface p-2 font-sans">
      <div role="group" aria-label="쓰기 방식" className="flex gap-1 text-xs">
        {[
          { on: false, text: "쓰기" },
          { on: true, text: "미리보기" },
        ].map((m) => (
          <button
            key={m.text}
            type="button"
            aria-pressed={preview === m.on}
            onClick={() => setPreview(m.on)}
            className={`rounded px-2 py-0.5 font-semibold ${preview === m.on ? "bg-raised text-ink" : "text-ink-3 hover:text-ink"}`}
          >
            {m.text}
          </button>
        ))}
      </div>
      {preview ? (
        <div
          aria-label={`${label} 미리보기`}
          className="min-h-16 rounded border border-line px-2 py-1.5"
        >
          {empty ? (
            <p className="text-sm text-ink-3">미리 볼 글이 없습니다.</p>
          ) : (
            <MarkdownText text={text} />
          )}
        </div>
      ) : (
        <textarea
          aria-label={label}
          aria-describedby={hint}
          placeholder={placeholder}
          value={text}
          autoFocus={autoFocus}
          rows={3}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void submit();
            }
            if (e.key === "Escape" && onCancel) onCancel();
          }}
          className="min-h-16 w-full resize-y rounded border border-line-strong bg-surface px-2 py-1.5 text-sm text-ink hover:border-ink-3"
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span id={hint} className="mr-auto text-xs text-ink-3">
          {hintText}
        </span>
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="h-8 rounded-md px-2.5 text-sm font-semibold text-ink-2 hover:bg-raised"
          >
            취소
          </button>
        ) : null}
        {secondary ? (
          <button
            type="button"
            disabled={empty || busy}
            onClick={() => {
              secondary.run(text.trim());
              setText("");
            }}
            className="h-8 rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50"
          >
            {secondary.text}
          </button>
        ) : null}
        <button
          type="button"
          disabled={empty || busy}
          onClick={() => void submit()}
          className="h-8 rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90 disabled:opacity-50"
        >
          {primary.text}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-sm font-semibold text-st-error">
          {errorMessage(error)}
        </p>
      ) : null}
    </div>
  );
}

const EVENTS: Array<{
  value: NonNullable<FixReviewWrite["event"]>;
  label: string;
  hint: string;
}> = [
  {
    value: "COMMENT",
    label: "의견만",
    hint: "판정 없이 의견과 줄 댓글을 남깁니다.",
  },
  { value: "APPROVE", label: "승인", hint: "병합해도 된다고 알립니다." },
  {
    value: "REQUEST_CHANGES",
    label: "수정 요청",
    hint: "병합 전에 고칠 것이 있다고 알립니다.",
  },
];

/** 리뷰 마치기: 판정, 전체 의견, 넣어 둔 줄 댓글을 한 번에 보낸다. */
export function SubmitReview({
  count,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  count: number;
  busy: boolean;
  error: unknown;
  onSubmit: (
    event: NonNullable<FixReviewWrite["event"]>,
    body: string,
  ) => Promise<void>;
  onClose: () => void;
}) {
  const [event, setEvent] =
    useState<NonNullable<FixReviewWrite["event"]>>("COMMENT");
  const [body, setBody] = useState("");
  const name = useId();
  const needsText = event !== "APPROVE" && count === 0 && body.trim() === "";
  return (
    <section
      aria-label="리뷰 마치기"
      className="flex flex-col gap-3 rounded-md border border-line-strong bg-surface p-3 shadow-sm"
    >
      <textarea
        aria-label="리뷰 의견"
        placeholder="전체 의견 (선택)"
        value={body}
        rows={3}
        onChange={(e) => setBody(e.target.value)}
        className="min-h-16 w-full resize-y rounded border border-line-strong bg-surface px-2 py-1.5 text-sm text-ink"
      />
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs font-bold text-ink-3">판정</legend>
        {EVENTS.map((e) => (
          <label
            key={e.value}
            className="flex cursor-pointer items-start gap-2 text-sm"
          >
            <input
              type="radio"
              name={name}
              value={e.value}
              checked={event === e.value}
              onChange={() => setEvent(e.value)}
              className="mt-1 accent-accent"
            />
            <span>
              <span className="font-semibold text-ink">{e.label}</span>
              <span className="ml-2 text-ink-3">{e.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-xs text-ink-3">
          {count
            ? `넣어 둔 줄 댓글 ${count}개를 함께 보냅니다.`
            : needsText
              ? "의견을 쓰거나 줄 댓글을 넣어야 보낼 수 있습니다."
              : ""}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="h-8 rounded-md px-2.5 text-sm font-semibold text-ink-2 hover:bg-raised"
        >
          닫기
        </button>
        <button
          type="button"
          disabled={busy || needsText}
          onClick={() =>
            void onSubmit(event, body.trim()).then(
              () => setBody(""),
              () => undefined, // 실패하면 쓴 글을 남긴다
            )
          }
          className="h-8 rounded-md bg-primary px-3 text-sm font-bold text-primary-ink hover:opacity-90 disabled:opacity-50"
        >
          리뷰 보내기
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-sm font-semibold text-st-error">
          {errorMessage(error)}
        </p>
      ) : null}
    </section>
  );
}
