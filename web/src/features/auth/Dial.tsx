import { useEffect, useRef, type RefObject } from "react";

/* 고리는 최근 한 시간이다. 아래가 트인 계기판처럼 왼쪽 아래가 가장 오래된 때, 오른쪽 아래가 지금이다. */
const TICKS = 320;
const START = 202;
const SPAN = 316;
/** 장애가 시작된 자리(0~1)와 지금 시각(초) */
const FAILED = 0.31;
const NOW = 14 * 3600 + 46 * 60;

/** 한 바퀴의 순서(초): 되감기 → 장애 시작점에서 멈춤 → 고친 뒤 다시 재생 → 쉼 */
const REWIND = 6.5;
const HOLD = 10;
const REPLAY = 13;
const LOOP = 14.5;

type Rgb = readonly [number, number, number];
const LENS: Rgb = [104, 116, 232];
const LIGHT: Rgb = [226, 231, 255];
const RED: Rgb = [255, 86, 77];

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (v: number) => clamp(v) ** 2 * (3 - 2 * clamp(v));
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c: Rgb, alpha: number) => `rgb(${c.map(Math.round).join(" ")} / ${alpha.toFixed(3)})`;
const noise = (i: number) => Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1;

/** 그 순간의 빛 위치와 장애의 세기. */
function scene(t: number) {
  if (t < REWIND) return { head: 1 - (1 - FAILED) * smooth(t / REWIND), back: true, heat: 0, since: 0, label: "되감기" };
  if (t < HOLD) return { head: FAILED, back: true, heat: 1 - 0.25 * smooth((t - REWIND) / 2), since: t - REWIND, label: "장애 시작" };
  return { head: FAILED + (1 - FAILED) * smooth((t - HOLD) / (REPLAY - HOLD)), back: false, heat: 0.75 * (1 - smooth((t - HOLD) / 1.2)), since: 0, label: "다시 재생" };
}

const at = (u: number, r: number): [number, number] => {
  const a = ((START + SPAN * u) * Math.PI) / 180;
  return [r * Math.sin(a), -r * Math.cos(a)];
};

/** 가운데가 원점이고 고리 상자의 한 변이 1000 인 좌표에 그린다. */
function draw(g: CanvasRenderingContext2D, t: number) {
  const { head, back, heat, since } = scene(t);
  const fadeIn = smooth(t / 1.2);
  g.globalCompositeOperation = "lighter";
  g.lineCap = "round";
  g.lineWidth = 1.7;
  for (let i = 0; i <= TICKS; i++) {
    const u = i / TICKS;
    const ahead = back ? u - head : head - u; // 지나온 쪽이 +
    const lit = ahead >= 0 ? Math.exp(-ahead / 0.13) : Math.exp(ahead / 0.008);
    const bulge = Math.exp(-(((u - head) / 0.02) ** 2)) * (1 - heat);
    // 장애: 갑자기 솟고 서서히 가라앉는다. 다시 재생하며 지나간 자리는 정상으로 돌아온다.
    const left = back ? fadeIn : 1 - smooth((head - u) / 0.03 + 1);
    const error = u >= FAILED ? Math.exp(-(u - FAILED) / 0.06) * (0.55 + 0.45 * noise(i)) * left : 0;
    const wave = 6 + 9 * Math.abs(Math.sin(i * 0.17) * Math.sin(i * 0.061 + 1)) + 6 * noise(i);
    const beat = 1 + heat * 0.16 * Math.sin(since * 7 - (u - FAILED) * 60);
    const color = mix(mix(LENS, LIGHT, lit), RED, clamp(error * 2.4));
    g.strokeStyle = css(color, clamp(0.5 + 0.5 * lit + error * (0.35 + 0.6 * heat)));
    g.beginPath();
    g.moveTo(...at(u, 458 - wave - 16 * bulge - error * 34 * beat));
    g.lineTo(...at(u, 458 + 26 * bulge + error * (52 + 34 * heat) * beat));
    g.stroke();
  }
  // 빛의 머리
  const [x, y] = at(head, 458);
  const glow = (r: number, c: Rgb, alpha: number) => {
    const fill = g.createRadialGradient(x, y, 0, x, y, r);
    fill.addColorStop(0, css(c, alpha));
    fill.addColorStop(0.35, css(c, alpha * 0.3));
    fill.addColorStop(1, css(c, 0));
    g.fillStyle = fill;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  const seen = fadeIn * (1 - smooth((t - REPLAY) / (LOOP - REPLAY)));
  glow(150, LENS, 0.5 * seen * (1 - heat));
  glow(34, LIGHT, 0.9 * seen);
  if (heat > 0) {
    glow(300, RED, 0.42 * heat);
    for (let k = 0; k < 3; k++) {
      const p = (since - k * 0.45) / 2.2;
      if (p <= 0 || p >= 1) continue;
      g.strokeStyle = css(RED, 0.55 * (1 - p) ** 2);
      g.beginPath();
      g.arc(x, y, 20 + 240 * (1 - (1 - p) ** 3), 0, Math.PI * 2);
      g.stroke();
    }
  }
}

function clock(head: number) {
  const s = Math.round(NOW - (1 - head) * 3600);
  return [s / 3600, (s / 60) % 60, s % 60].map((v) => String(Math.floor(v)).padStart(2, "0")).join(":");
}

/**
 * 로고의 렌즈를 키운 고리. 빛이 지나온 시간을 되감다가 장애가 시작된 자리에서 멈춘다.
 * 같은 빛이 문구에도 비치도록 위치와 색을 부모의 CSS 변수로 넘긴다(styles.css 의 lens-*).
 */
export function Dial({ lens }: { lens: RefObject<HTMLElement | null> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const g = el?.getContext("2d");
    const root = lens.current;
    if (!el || !g || !root) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let began = 0;
    let drawn = -100;
    const render = (now: number) => {
      frame = requestAnimationFrame(render);
      if (now - drawn < 30) return; // 초당 30번이면 충분하다. 켜 둔 로그인 화면이 CPU 를 쓰지 않게 한다
      drawn = now;
      began ||= now;
      const size = Math.round(el.clientWidth * Math.min(window.devicePixelRatio, 2));
      if (!size) return; // 좁은 화면에서는 숨어 있다
      const t = still.matches ? REWIND + 1.1 : ((now - began) / 1000) % LOOP;
      if (el.width !== size) el.width = el.height = size;
      const unit = size / 1500; // 캔버스는 고리 상자의 1.5배
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, size, size);
      g.setTransform(unit, 0, 0, unit, size / 2, size / 2);
      draw(g, t);
      const { head, heat, since, label: name } = scene(t);
      const [x, y] = at(head, 458);
      root.style.setProperty("--light-x", (x / 10).toFixed(2));
      root.style.setProperty("--light-y", (y / 10).toFixed(2));
      root.style.setProperty("--heat", heat.toFixed(3));
      root.style.setProperty("--jolt", (heat > 0 && since > 0 && !still.matches ? Math.exp(-since * 5) * Math.abs(Math.cos(since * 20)) : 0).toFixed(3));
      if (time.current) time.current.textContent = clock(head);
      if (label.current) label.current.textContent = name;
    };
    frame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(frame);
  }, [lens]);
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      <div className="lens-glass absolute inset-[7%] rounded-full" />
      <canvas ref={canvas} className="absolute top-1/2 left-1/2 size-[150%] max-w-none -translate-1/2" />
      <p className="lens-clock absolute inset-x-0 bottom-[14%] flex flex-col items-center gap-[0.6cqw]">
        <span ref={label} className="text-[max(12px,1.5cqw)] font-medium" />
        <span ref={time} className="tnum text-[max(18px,3cqw)] font-semibold tracking-tight" />
      </p>
    </div>
  );
}
