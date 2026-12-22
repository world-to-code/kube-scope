import { useEffect, useRef } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { connectTerminal, type TerminalTarget } from "../lib/terminal";

export interface TerminalScreenProps {
  target: TerminalTarget;
  onReady: () => void;
  onEnd: (reason: string) => void;
}

/** 터미널 하나. 나타날 때 연결하고 사라질 때 끊는다. 다시 연결하려면 key 를 바꾼다. 내용은 저장하지 않는다. */
export default function TerminalScreen({ target, onReady, onEnd }: TerminalScreenProps) {
  const box = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onReady, onEnd });
  useEffect(() => {
    handlers.current = { onReady, onEnd };
  });
  const { namespace, name, uid, container, context } = target;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const term = new Terminal({
      cursorBlink: true,
      disableStdin: true,
      fontFamily: 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace',
      fontSize: 13,
      scrollback: 5000,
      // 기본 빨강과 파랑은 어두운 바탕에서 읽기 어렵다.
      theme: { background: "#12151c", foreground: "#e6e8ee", red: "#ff7b7b", green: "#63d297", yellow: "#e8c468", blue: "#7fb0ff", magenta: "#d79bff", cyan: "#63d4e0", brightBlack: "#8b93a7" },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    const link = connectTerminal({ namespace, name, uid, container, ...(context ? { context } : {}) }, { cols: term.cols, rows: term.rows }, {
      ready: () => {
        term.options.disableStdin = false;
        term.focus();
        handlers.current.onReady();
      },
      output: (data) => term.write(data),
      end: (reason) => {
        term.options.disableStdin = true;
        term.options.cursorBlink = false;
        handlers.current.onEnd(reason);
      },
    });
    const encoder = new TextEncoder();
    term.onData((text) => link.input(encoder.encode(text)));
    term.onBinary((text) => link.input(Uint8Array.from(text, (c) => c.charCodeAt(0))));
    term.onResize(({ cols, rows }) => link.resize({ cols, rows }));
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(el);
    return () => {
      observer.disconnect();
      link.close();
      term.dispose();
    };
  }, [namespace, name, uid, container, context]);

  return <div ref={box} className="h-full w-full" />;
}
