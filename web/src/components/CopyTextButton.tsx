import { useState } from "react";

/** 늘 보이는 복사 단추. */
export function CopyTextButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text); // 보안 연결이 아니면 clipboard 가 없다
      setState("done");
    } catch {
      setState("failed");
    }
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      onBlur={() => setState("idle")}
      className="inline-flex h-8 shrink-0 items-center rounded-md border border-line-strong bg-surface px-2.5 font-sans text-xs font-bold text-ink hover:bg-raised"
    >
      {state === "done" ? "복사됨" : state === "failed" ? "복사하지 못함" : label}
    </button>
  );
}
