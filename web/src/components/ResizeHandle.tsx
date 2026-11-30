import { useRef, type KeyboardEvent, type PointerEvent } from "react";

/** 패널 사이의 세로 손잡이. 끌거나 ←/→ 로 너비를 바꾼다. */
export function ResizeHandle({
  label,
  width,
  min,
  max,
  onChange,
  side,
}: {
  label: string;
  width: number;
  min: number;
  max: number;
  onChange: (w: number) => void;
  /** 손잡이가 조절하는 패널이 어느 쪽에 있는가 */
  side: "left" | "right";
}) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const dir = side === "left" ? 1 : -1;

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    start.current = { x: e.clientX, w: width };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (start.current) onChange(start.current.w + (e.clientX - start.current.x) * dir);
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    start.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") onChange(width - 16 * dir);
    else if (e.key === "ArrowRight") onChange(width + 16 * dir);
    else return;
    e.preventDefault();
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      className="group relative z-10 -mx-[3px] w-[7px] shrink-0 cursor-col-resize touch-none focus-visible:outline-none"
    >
      <div className="absolute inset-y-0 left-[3px] w-px bg-line group-hover:w-[3px] group-hover:-translate-x-px group-hover:bg-accent group-focus-visible:w-[3px] group-focus-visible:-translate-x-px group-focus-visible:bg-accent" />
    </div>
  );
}
