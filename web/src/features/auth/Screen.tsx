import type { ReactNode } from "react";

const BASE = "inline-flex h-11 w-full items-center justify-center rounded-md px-4 text-base font-bold disabled:opacity-50";
export const MAIN = `${BASE} bg-primary text-primary-ink hover:opacity-90`;
export const PLAIN = `${BASE} border border-line-strong text-ink hover:bg-raised`;

/** 로그인 전 화면들의 틀. */
export function Screen({ text, children }: { text: string; children: ReactNode }) {
  return (
    <main className="grid h-full min-h-screen place-items-center bg-bg p-6">
      <div className="w-full max-w-[400px] rounded-lg border border-line-strong bg-surface p-8">
        <h1 className="display text-2xl text-ink">KubeScope</h1>
        <p className="mt-2 text-base text-ink-2">{text}</p>
        {children}
      </div>
    </main>
  );
}
