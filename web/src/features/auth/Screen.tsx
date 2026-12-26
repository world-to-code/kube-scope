import { useRef, type ReactNode } from "react";
import { BrandMark } from "../../components/BrandMark";
import { ShieldIcon } from "../../components/icons";
import { Dial } from "./Dial";

const BASE = "inline-flex h-12 w-full 2xl:h-14 items-center justify-center rounded-lg px-4 text-base font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-50 disabled:opacity-50";
/** 로고 렌즈의 남색. 로그인 전 화면에서만 주 단추에 쓴다. */
export const MAIN = `${BASE} lens-button text-white`;
export const PLAIN = `${BASE} border border-white/15 text-ink hover:bg-white/5`;

/**
 * 로그인 전 화면들의 틀. 왼쪽에 문구 하나, 오른쪽에 폼만 둔다. 테마와 상관없이 늘 어둡다.
 * 좁은 화면은 문구를 빼고 로고와 폼만 둔다. 폼을 먼저 적어 키보드로 바로 닿게 한다.
 */
export function Screen({ title = "로그인", text, children }: { title?: string; text: string; children: ReactNode }) {
  const lens = useRef<HTMLDivElement>(null);
  return (
    <main data-stage className="always-dark lens-room relative isolate flex min-h-screen flex-col overflow-hidden text-zinc-50 lg:flex-row-reverse">
      <div className="flex items-center gap-2.5 px-6 pt-8 text-lg lg:hidden">
        <BrandMark body="#fafafa" />
        <span className="display">KubeScope</span>
      </div>
      <section className="relative z-10 flex flex-1 flex-col px-6 pt-14 pb-8 lg:w-[440px] lg:flex-none lg:px-12 lg:py-9 2xl:w-[620px] 2xl:px-24 2xl:py-14">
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
      <section aria-label="KubeScope 소개" className="relative hidden min-w-0 flex-1 items-center justify-center lg:flex">
        <div className="absolute top-9 left-10 flex items-center gap-2.5 text-lg 2xl:top-14 2xl:left-14">
          <BrandMark body="#fafafa" />
          <span className="display">KubeScope</span>
        </div>
        <div ref={lens} className="@container relative flex aspect-square w-[min(74vh,84%)] flex-col items-center justify-center text-center">
          <Dial lens={lens} />
          <p className="display lens-text relative text-[7.4cqw] leading-[1.2]">
            장애가 난 순간으로
            <br />
            되돌아갑니다.
          </p>
          <p className="stage-rise relative mt-[2.6cqw] text-[max(14px,2cqw)] text-[#a9afd6]">클러스터의 모든 변화를 기록하고 다시 재생합니다.</p>
        </div>
      </section>
    </main>
  );
}
