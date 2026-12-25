import type { ReactNode } from "react";
import { BrandMark } from "../../components/BrandMark";
import { AuditIcon, GraphIcon, PullRequestIcon, ReplayIcon } from "../../components/icons";

const BASE = "inline-flex h-10 w-full items-center justify-center rounded-md px-4 text-sm font-semibold disabled:opacity-50";
export const MAIN = `${BASE} bg-primary text-primary-ink hover:opacity-90`;
export const PLAIN = `${BASE} border border-line-strong text-ink hover:bg-raised`;

/** 왼쪽 판의 작은 관계 그림. 장식이라 읽지 않는다. */
function GraphArt() {
  const nodes: [number, number, number][] = [
    [30, 40, 5], [92, 22, 4], [84, 74, 7], [150, 56, 4.5], [140, 108, 5], [206, 34, 4], [200, 92, 6], [48, 108, 4],
  ];
  const edges: [number, number][] = [[0, 1], [0, 2], [1, 2], [2, 3], [2, 4], [3, 5], [3, 6], [4, 6], [2, 7]];
  return (
    <svg viewBox="0 0 236 130" aria-hidden className="h-full w-full">
      {edges.map(([a, b]) => {
        const from = nodes[a];
        const to = nodes[b];
        return from && to ? <line key={`${a}-${b}`} x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="currentColor" strokeOpacity={0.22} strokeWidth={1.2} /> : null;
      })}
      {nodes.map(([x, y, r], i) => (
        <circle key={i} cx={x} cy={y} r={r} fill={i === 4 ? "#f87171" : i === 2 ? "#fafafa" : "#27272a"} stroke={i === 4 ? "#f87171" : "currentColor"} strokeOpacity={0.5} strokeWidth={1.2} />
      ))}
    </svg>
  );
}

/** 제품 화면을 줄인 그림: 배포 시간 막대, 장애 한 줄, 관계 그림. 장식이라 읽지 않는다. */
function Preview() {
  const marks: [number, string][] = [[14, "bg-emerald-400"], [38, "bg-emerald-400"], [61, "bg-red-400"], [79, "bg-emerald-400"], [90, "bg-emerald-400"]];
  return (
    <div aria-hidden className="w-full max-w-[560px] rounded-xl 2xl:max-w-[680px] border border-zinc-800 bg-zinc-950/60 p-4 shadow-2xl shadow-black/40">
      <div className="flex items-center gap-1.5 border-b border-zinc-800 pb-3">
        <span className="size-2 rounded-full bg-zinc-700" />
        <span className="size-2 rounded-full bg-zinc-700" />
        <span className="size-2 rounded-full bg-zinc-700" />
        <span className="ml-3 rounded-md bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-500">prod · 전체 네임스페이스 · 지금</span>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {[["리소스", "650", "text-zinc-50"], ["진행 중 장애", "1", "text-red-400"], ["6시간 배포", "4", "text-zinc-50"]].map(([label, value, tone]) => (
          <div key={label} className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2">
            <p className="text-[11px] text-zinc-500">{label}</p>
            <p className={`text-lg font-semibold ${tone}`}>{value}</p>
          </div>
        ))}
      </div>
      <div className="mt-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2.5">
        <p className="text-[11px] text-zinc-500">시간대별 배포</p>
        <div className="relative mt-2 h-5 rounded bg-zinc-800/60">
          {marks.map(([at, tone]) => (
            <span key={at} className={`absolute top-1 h-3 w-1 rounded-sm ${tone}`} style={{ left: `${at}%` }} />
          ))}
        </div>
      </div>
      <div className="mt-2 grid grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)] gap-2">
        <div className="flex flex-col gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-2.5">
          <p className="text-[11px] text-zinc-500">장애</p>
          <p className="flex items-center gap-1.5 text-xs text-zinc-100">
            <span className="size-1.5 rounded-full bg-red-400" />
            checkout · 이미지를 받지 못함
          </p>
          <p className="flex items-center gap-1.5 text-xs text-zinc-400">
            <span className="size-1.5 rounded-full bg-emerald-400" />
            cart · 재시작 3회 뒤 회복
          </p>
          <p className="mt-1 inline-flex w-fit items-center gap-1 rounded-md border border-zinc-700 px-1.5 py-0.5 text-[11px] text-zinc-300">
            <ReplayIcon width={11} height={11} />
            재연으로 보기
          </p>
        </div>
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-2 py-1.5 text-zinc-300">
          <GraphArt />
        </div>
      </div>
    </div>
  );
}

const FEATURES = [
  { Icon: GraphIcon, title: "관계 그래프", text: "리소스가 어떻게 이어졌는지 한 장에" },
  { Icon: ReplayIcon, title: "재연", text: "장애 직전의 클러스터를 그대로 되돌려 보기" },
  { Icon: AuditIcon, title: "감사 기록 · 보안 관제", text: "누가 무엇을 했는지와 규칙에 걸린 경보" },
  { Icon: PullRequestIcon, title: "수정안 PR", text: "고칠 곳을 찾아 Git 저장소에 PR 로" },
];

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
        <div className="flex flex-col items-center gap-10 py-8">
          <Preview />
          <ul className="grid w-full max-w-[560px] grid-cols-2 2xl:max-w-[680px] gap-x-6 gap-y-5">
            {FEATURES.map(({ Icon, title, text }) => (
              <li key={title} className="flex gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-md border border-zinc-800 bg-zinc-950/50 text-zinc-300">
                  <Icon width={16} height={16} />
                </span>
                <span>
                  <span className="block text-sm font-semibold text-zinc-100">{title}</span>
                  <span className="block text-xs leading-relaxed text-zinc-400">{text}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex items-end justify-between gap-6">
          <div className="max-w-md">
            <p className="text-xl leading-snug font-semibold">클러스터의 지금과 지나간 일을 한곳에서.</p>
            <p className="mt-2 text-sm text-zinc-400">보는 것은 내 쿠버네티스 권한으로, 바꾸는 일은 모두 감사 기록에 남습니다.</p>
          </div>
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
