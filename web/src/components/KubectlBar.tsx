import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { CLUSTER_NAMESPACE_PARAM } from "../lib/kinds";
import { parseKubectl } from "../lib/kubectl";
import { useUrlState } from "../lib/params";

/** kubectl 문법으로 화면을 연다. 단축키 ":". 바꾸는 명령은 미리 보기까지만 열고 실행은 화면에서 누른다. */
export function KubectlBar() {
  const [open, setOpen] = useState(false);
  const [line, setLine] = useState("");
  const [error, setError] = useState("");
  const [url] = useUrlState();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const hint = useId();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== ":" || e.ctrlKey || e.metaKey || e.altKey || t?.closest("input, textarea, select, [contenteditable=true], .xterm")) return;
      e.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    setError("");
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const ns = url.namespace && url.namespace !== CLUSTER_NAMESPACE_PARAM ? url.namespace : "";
    const result = parseKubectl(line, ns);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    close();
    setLine("");
    void navigate(result.to);
  };

  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} title="단축키 :" className="hidden h-9 shrink-0 items-center rounded-md border border-line-strong px-2.5 font-mono text-sm font-semibold text-ink-2 hover:bg-raised md:inline-flex">
        kubectl
      </button>
    );
  return (
    <form role="search" aria-label="kubectl" onSubmit={submit} className="relative">
      <input
        ref={input}
        value={line}
        onChange={(e) => {
          setLine(e.target.value);
          setError("");
        }}
        onKeyDown={(e) => e.key === "Escape" && close()}
        onBlur={() => !line && close()}
        aria-describedby={hint}
        aria-invalid={error !== ""}
        spellCheck={false}
        autoComplete="off"
        placeholder="get pods -n shop"
        className="h-9 w-[min(360px,60vw)] rounded-md border border-line-strong bg-surface px-2.5 font-mono text-sm text-ink"
      />
      <p id={hint} role={error ? "alert" : undefined} className={`absolute top-full right-0 z-30 mt-1 w-[min(420px,80vw)] rounded-md border border-line bg-raised px-3 py-2 text-sm shadow ${error ? "font-semibold text-st-error" : "text-ink-2"}`}>
        {error || "get, describe, logs, rollout restart, scale, delete, cordon, uncordon, drain. 바꾸는 명령은 미리 보기까지만 엽니다."}
      </p>
    </form>
  );
}
