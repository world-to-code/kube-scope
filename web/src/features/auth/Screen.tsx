import type { ReactNode } from "react";
import { BrandMark } from "../../components/BrandMark";

const BASE = "inline-flex h-10 w-full items-center justify-center rounded-md px-4 text-sm font-semibold disabled:opacity-50";
export const MAIN = `${BASE} bg-primary text-primary-ink hover:opacity-90`;
export const PLAIN = `${BASE} border border-line-strong text-ink hover:bg-raised`;

/** 왼쪽 판의 그림: 노드와 선으로 그린 관계 그래프. 장식이라 읽지 않는다. */
function GraphArt() {
  const nodes: [number, number, number][] = [
    [60, 70, 7], [170, 40, 5], [150, 140, 9], [270, 110, 6], [250, 210, 7], [370, 60, 5], [360, 180, 8], [90, 210, 5], [190, 260, 6], [320, 280, 5], [420, 250, 6],
  ];
  const edges: [number, number][] = [[0, 1], [0, 2], [1, 2], [2, 3], [2, 4], [3, 5], [3, 6], [4, 6], [2, 7], [4, 8], [8, 9], [6, 10], [9, 10], [7, 8]];
  return (
    <svg viewBox="0 0 460 320" aria-hidden className="w-full max-w-[540px]">
      {edges.map(([a, b]) => {
        const from = nodes[a];
        const to = nodes[b];
        return from && to ? <line key={`${a}-${b}`} x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="currentColor" strokeOpacity={0.18} strokeWidth={1.2} /> : null;
      })}
      {nodes.map(([x, y, r], i) => (
        <circle key={i} cx={x} cy={y} r={r} fill={i === 2 ? "currentColor" : "#18181b"} fillOpacity={i === 2 ? 0.9 : 1} stroke="currentColor" strokeOpacity={0.45} strokeWidth={1.2} />
      ))}
    </svg>
  );
}

/**
 * 로그인 전 화면들의 틀. 넓은 화면은 왼쪽에 제품 판, 오른쪽에 폼.
 * 좁은 화면은 폼만 두고 로고를 폼 위에 올린다.
 */
export function Screen({ title = "로그인", text, children }: { title?: string; text: string; children: ReactNode }) {
  return (
    <main className="grid min-h-screen bg-bg lg:grid-cols-[minmax(0,1fr)_minmax(440px,560px)]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-zinc-900 p-10 text-zinc-50 lg:flex dark:border-r dark:border-line">
        <div className="flex items-center gap-2.5 text-lg">
          <BrandMark body="#fafafa" />
          <span className="display">KubeScope</span>
        </div>
        <div className="flex justify-center text-zinc-50">
          <GraphArt />
        </div>
        <div className="max-w-md">
          <p className="text-xl font-semibold leading-snug">클러스터의 지금과 지나간 일을 한곳에서.</p>
          <p className="mt-2 text-sm text-zinc-400">관계 그래프 · 재연 · 감사 기록 · 수정안 PR</p>
        </div>
      </section>
      <section className="flex flex-col px-6 py-8 sm:px-10">
        <div className="flex items-center gap-2.5 text-lg text-ink lg:hidden">
          <BrandMark />
          <span className="display">KubeScope</span>
        </div>
        <div className="mx-auto flex w-full max-w-[360px] flex-1 flex-col justify-center py-10">
          <h1 className="text-2xl font-semibold tracking-tight text-ink">{title}</h1>
          <p className="mt-2 text-sm text-ink-2">{text}</p>
          {children}
        </div>
        <p className="text-center text-xs text-ink-3">{window.location.host}</p>
      </section>
    </main>
  );
}
