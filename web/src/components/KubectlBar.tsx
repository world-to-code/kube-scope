import { useEffect } from "react";
import { useNavigate } from "react-router";

/** 터미널로 가는 단추. 단축키 ":". kubectl 은 터미널에서 칩니다. */
export function KubectlBar() {
  const navigate = useNavigate();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== ":" || e.ctrlKey || e.metaKey || e.altKey || t?.closest("input, textarea, select, [contenteditable=true], .xterm")) return;
      e.preventDefault();
      void navigate("/terminal");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);
  return (
    <button
      type="button"
      onClick={() => void navigate("/terminal")}
      title="터미널 열기 (단축키 :)"
      className="hidden h-9 shrink-0 items-center rounded-md border border-line-strong px-2.5 font-mono text-sm font-semibold text-ink-2 hover:bg-raised md:inline-flex"
    >
      &gt;_ kubectl
    </button>
  );
}
