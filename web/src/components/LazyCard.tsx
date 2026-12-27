import { useEffect, useRef, useState, type ReactNode } from "react";
import { SkeletonRows } from "./States";

/** 아직 받지 못한 카드의 자리: 제목은 바로 보이고 내용만 뼈대. */
export function CardSkeleton({ title, rows = 3, height = 40 }: { title: string; rows?: number; height?: number }) {
  return (
    <div aria-busy="true" className="min-w-0 rounded-xl border border-line bg-surface shadow-card">
      <p className="px-5 pt-4 pb-3 text-base font-bold text-ink">{title}</p>
      <div className="px-2 pb-4">
        <SkeletonRows rows={rows} height={height} />
      </div>
    </div>
  );
}

/** 화면 가까이 내려왔을 때 그리는 카드. 그리기 전에는 자료도 부르지 않는다. */
export function LazyCard({ children, placeholder }: { children: ReactNode; placeholder?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    // 화면 본문이 스크롤되므로 그 칸을 기준으로 미리(300px) 알아챈다
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), {
      root: el.closest(".overflow-y-auto"),
      rootMargin: "300px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  if (near) return children;
  return (
    <div ref={ref} className="min-h-24">
      {placeholder}
    </div>
  );
}
