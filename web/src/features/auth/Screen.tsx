import type { ReactNode } from "react";
import { BrandMark } from "../../components/BrandMark";
import { ShieldIcon } from "../../components/icons";
import { Stage } from "./Stage";

const BASE = "inline-flex h-10 w-full items-center justify-center rounded-md px-4 text-sm font-semibold disabled:opacity-50";
export const MAIN = `${BASE} bg-primary text-primary-ink hover:opacity-90`;
export const PLAIN = `${BASE} border border-line-strong text-ink hover:bg-raised`;

const WORKS_WITH = ["Argo CD", "Flux", "Cilium", "Kyverno", "Slack", "GitHub"];

/**
 * 로그인 전 화면들의 틀. 화면 전체가 어두운 무대이고, 오른쪽에 폼 카드가 떠 있다.
 * 좁은 화면은 소개 장면을 빼고 로고와 카드만 둔다. 폼을 먼저 적어 키보드로 바로 닿게 한다.
 */
export function Screen({ title = "로그인", text, children }: { title?: string; text: string; children: ReactNode }) {
  return (
    <main className="relative isolate flex min-h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-50 lg:flex-row-reverse">
      <div aria-hidden className="stage-grid absolute inset-0 -z-10" />
      <div className="flex items-center gap-2.5 px-6 pt-8 text-lg lg:hidden">
        <BrandMark body="#fafafa" />
        <span className="display">KubeScope</span>
      </div>
      <section className="flex flex-1 flex-col items-center justify-center px-5 py-10 lg:w-[460px] lg:flex-none lg:py-8 lg:pr-10 lg:pl-0 2xl:w-[600px] 2xl:pr-24">
        <div className="stage-rise w-full max-w-[420px] rounded-2xl border border-line bg-surface p-7 text-ink shadow-2xl shadow-black/50 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
          <p className="mt-2 text-sm text-ink-2">{text}</p>
          {children}
          <p className="mt-6 flex items-center gap-2 border-t border-line pt-4 text-xs text-ink-3">
            <ShieldIcon width={14} height={14} className="shrink-0" />
            <span className="min-w-0 truncate">{window.location.host}</span>
          </p>
        </div>
      </section>
      <section aria-label="KubeScope 소개" className="hidden min-w-0 flex-1 flex-col justify-between gap-8 px-10 py-9 lg:flex 2xl:px-24 2xl:py-14">
        <div className="mx-auto flex w-full max-w-[1560px] items-center gap-2.5 text-lg">
          <BrandMark body="#fafafa" />
          <span className="display">KubeScope</span>
        </div>
        <div className="mx-auto w-full max-w-[1560px]">
          <p className="display stage-rise text-[clamp(2.25rem,3.4vw,4.75rem)] leading-[1.12] text-balance">
            장애가 난 순간으로
            <br />
            되돌아갑니다.
          </p>
          <p className="stage-rise mt-4 text-base leading-relaxed text-balance text-zinc-300 2xl:text-xl">클러스터에서 바뀐 것을 기록해 두었다가 그대로 다시 재생합니다. 원인을 찾고, 고칠 곳은 PR 로 올립니다.</p>
          <div className="mt-8 2xl:mt-14">
            <Stage />
          </div>
        </div>
        <ul aria-label="함께 쓰는 도구" className="mx-auto flex w-full max-w-[1560px] flex-wrap items-center gap-x-7 gap-y-2 text-sm font-semibold text-zinc-400">
          {WORKS_WITH.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </section>
    </main>
  );
}
