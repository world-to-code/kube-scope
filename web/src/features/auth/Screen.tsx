import { useState, type ReactNode } from "react";
import { BrandMark } from "../../components/BrandMark";
import { ShieldIcon } from "../../components/icons";
import { Stage } from "./Stage";

const BASE = "inline-flex h-12 w-full 2xl:h-14 items-center justify-center rounded-lg px-4 text-base font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-50 disabled:opacity-50";
export const MAIN = `${BASE} bg-primary text-primary-ink hover:bg-zinc-200`;
export const PLAIN = `${BASE} border border-white/15 text-ink hover:bg-white/5`;

/**
 * 로그인 전 화면들의 틀. 왼쪽 소개 장면과 오른쪽 폼이 한 무대에 있도록 테마와 상관없이 늘 어둡다.
 * 좁은 화면은 소개 장면을 빼고 로고와 폼만 둔다. 폼을 먼저 적어 키보드로 바로 닿게 한다.
 */
export function Screen({ title = "로그인", text, children }: { title?: string; text: string; children: ReactNode }) {
  const [tone, setTone] = useState("transparent");
  return (
    <main data-stage className="always-dark relative isolate flex min-h-screen flex-col overflow-hidden bg-zinc-950 text-zinc-50 lg:flex-row-reverse">
      <div aria-hidden className="stage-grid absolute inset-0 -z-10" />
      <div className="flex items-center gap-2.5 px-6 pt-8 text-lg lg:hidden">
        <BrandMark body="#fafafa" />
        <span className="display">KubeScope</span>
      </div>
      <section className="stage-panel relative flex flex-1 flex-col px-6 pt-14 pb-8 lg:w-[440px] lg:flex-none lg:px-12 lg:py-9 2xl:w-[620px] 2xl:px-24 2xl:py-14">
        {/* 왼쪽 장면의 빛이 경계를 넘어 들어온다 */}
        <div aria-hidden className="stage-spill absolute inset-0 -z-10 hidden lg:block" style={{ backgroundColor: tone }} />
        <div aria-hidden className="stage-edge absolute inset-y-0 left-0 hidden w-px lg:block" style={{ backgroundColor: tone }} />
        <div className="stage-rise mx-auto flex w-full max-w-[420px] flex-1 flex-col lg:justify-center">
          <h1 className="display text-3xl 2xl:text-5xl">{title}</h1>
          <p className="mt-3 text-base leading-relaxed text-balance text-ink-2 2xl:text-lg">{text}</p>
          {children}
        </div>
        <p className="mx-auto mt-10 flex w-full max-w-[420px] items-center gap-2 text-sm text-ink-3">
          <ShieldIcon width={15} height={15} className="shrink-0" />
          <span className="min-w-0 truncate">{window.location.host}</span>
        </p>
      </section>
      <section aria-label="KubeScope 소개" className="hidden min-w-0 flex-1 flex-col gap-8 px-10 py-9 lg:flex 2xl:px-24 2xl:py-14">
        <div className="mx-auto flex w-full max-w-[1560px] items-center gap-2.5 text-lg">
          <BrandMark body="#fafafa" />
          <span className="display">KubeScope</span>
        </div>
        <div className="mx-auto my-auto w-full max-w-[1560px]">
          <p className="display stage-rise text-[clamp(2.25rem,3.4vw,4.75rem)] leading-[1.12] text-balance">
            장애가 난 순간으로
            <br />
            되돌아갑니다.
          </p>
          <p className="stage-rise mt-4 text-base leading-relaxed text-balance text-zinc-300 2xl:text-xl">클러스터에서 바뀐 것을 기록해 두었다가 그대로 다시 재생합니다. 원인을 찾고, 고칠 곳은 PR 로 올립니다.</p>
          <div className="mt-8 2xl:mt-14">
            <Stage onTone={setTone} />
          </div>
        </div>
      </section>
    </main>
  );
}
