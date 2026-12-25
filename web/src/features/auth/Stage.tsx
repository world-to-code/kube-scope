import { useEffect, useState } from "react";
import { PauseIcon, PlayIcon } from "../../components/icons";
import { useMediaQuery } from "../../lib/hooks";

/** 한 장면이 머무는 시간(ms). 아래 단추의 채워지는 줄도 이 시간에 맞춘다. */
const STAY = 5200;

type Tone = "ok" | "bad" | "warn" | "past";

interface Scene {
  key: string;
  title: string;
  text: string;
  /** 시간 막대에서의 자리(%)와 그 시각 */
  at: number;
  clock: string;
  tone: Tone;
  /** 정상이 아닌 앱만 적는다 */
  apps: Partial<Record<App, { tone: Tone; note: string }>>;
  card: { head: string; lines: [string, string] };
}
type App = "web" | "storefront" | "cart" | "checkout" | "redis" | "payments" | "postgres";

/** 배포 하나가 장애가 되고, 되감아 원인을 찾고, 수정안으로 돌아오기까지. 모두 지어낸 예시다. */
const SCENES: Scene[] = [
  {
    key: "rollout",
    title: "배포 추적",
    text: "무엇이 언제 어떤 커밋으로 바뀌었는지",
    at: 24,
    clock: "14:05:12",
    tone: "ok",
    apps: { checkout: { tone: "past", note: "새 버전 배포 중" } },
    card: { head: "checkout 배포", lines: ["이미지 2.18.6 → 2.19.0", "Argo CD · 자동 동기화"] },
  },
  {
    key: "incident",
    title: "장애와 영향",
    text: "어디서 시작해 어디까지 번졌는지",
    at: 46,
    clock: "14:07:40",
    tone: "bad",
    apps: { checkout: { tone: "bad", note: "CrashLoopBackOff" }, storefront: { tone: "warn", note: "응답 지연" }, web: { tone: "warn", note: "5xx 증가" } },
    card: { head: "checkout 이 반복해서 죽음", lines: ["메모리 한도 초과 (OOMKilled)", "재시작 4회 · 영향 받는 앱 2개"] },
  },
  {
    key: "replay",
    title: "재연",
    text: "장애 직전으로 되감아 원인 찾기",
    at: 25,
    clock: "14:05:31",
    tone: "past",
    apps: { checkout: { tone: "past", note: "되감은 시점" } },
    card: { head: "장애 2분 전에 바뀐 값", lines: ["메모리 한도 512Mi → 256Mi", "이 배포에서 함께 바뀜"] },
  },
  {
    key: "fix",
    title: "수정안 PR",
    text: "고칠 곳을 저장소에 PR 로, 반영까지 확인",
    at: 84,
    clock: "14:21:05",
    tone: "ok",
    apps: { checkout: { tone: "ok", note: "회복됨" } },
    card: { head: "PR #128 병합됨", lines: ["메모리 한도 256Mi → 512Mi", "반영 뒤 3분째 정상"] },
  },
];

const W = 194;
const H = 66;
const PLACE: Record<App, [number, number]> = {
  web: [4, 172], storefront: [254, 172], cart: [504, 34], checkout: [504, 172], redis: [754, 34], payments: [754, 172], postgres: [1002, 172],
};
const KIND: Record<App, string> = { web: "Ingress", storefront: "Deployment", cart: "Deployment", checkout: "Deployment", redis: "StatefulSet", payments: "Deployment", postgres: "StatefulSet" };
const LINKS: [App, App][] = [["web", "storefront"], ["storefront", "cart"], ["storefront", "checkout"], ["cart", "redis"], ["checkout", "payments"], ["payments", "postgres"]];

const COLOR: Record<Tone, string> = { ok: "#34d399", bad: "#f87171", warn: "#fbbf24", past: "#7dd3fc" };

function wire([a, b]: [App, App]): string {
  const [x1, y1] = [PLACE[a][0] + W, PLACE[a][1] + H / 2];
  const [x2, y2] = [PLACE[b][0], PLACE[b][1] + H / 2];
  const mid = (x1 + x2) / 2;
  return `M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`;
}

/** 좁으면 양 끝을 잘라 가운데 앱들만 크게 보여 준다. */
function Topology({ scene, moving, wide }: { scene: Scene; moving: boolean; wide: boolean }) {
  const broken = scene.apps.checkout?.tone === "bad";
  return (
    <svg viewBox={wide ? "0 0 1200 372" : "250 0 702 372"} className={`block w-full ${wide ? "overflow-visible" : ""}`}>
      {LINKS.map((link, i) => {
        const d = wire(link);
        const cut = broken && (link[0] === "checkout" || link[1] === "checkout");
        return (
          <g key={d}>
            <path d={d} fill="none" strokeWidth={2} className="stage-ease" stroke={cut ? COLOR.bad : "#52525b"} strokeDasharray={cut ? "5 7" : undefined} />
            {moving && !cut
              ? [0, 1].map((n) => (
                  <circle key={n} r={3.5} fill={scene.tone === "past" ? COLOR.past : "#e4e4e7"}>
                    <animateMotion dur="2.4s" begin={`${-(i * 0.45 + n * 1.2)}s`} repeatCount="indefinite" path={d} />
                  </circle>
                ))
              : null}
          </g>
        );
      })}
      {(Object.keys(PLACE) as App[]).map((app) => {
        const [x, y] = PLACE[app];
        const state = scene.apps[app];
        const color = COLOR[state?.tone ?? "ok"];
        return (
          <g key={app} transform={`translate(${x} ${y})`}>
            {state?.tone === "bad" && moving ? <rect width={W} height={H} rx={12} fill="none" stroke={color} strokeWidth={2} className="stage-ripple" /> : null}
            <rect width={W} height={H} rx={12} fill="#18181b" stroke={state ? color : "#3f3f46"} strokeWidth={state ? 2 : 1.5} className="stage-ease" />
            <circle cx={20} cy={26} r={5} fill={color} className="stage-ease" />
            <text x={34} y={32} fill="#fafafa" fontSize={18} fontWeight={700}>
              {app}
            </text>
            <text x={20} y={53} fill={state ? color : "#a1a1aa"} fontSize={15} className="stage-ease">
              {state?.note ?? KIND[app]}
            </text>
          </g>
        );
      })}
      {/* checkout 아래에 매달린 설명. 장면이 바뀔 때마다 새로 올라온다 */}
      <g key={scene.key} className="stage-rise">
        <path d={`M${504 + W / 2} ${172 + H} V268`} stroke={COLOR[scene.tone]} strokeWidth={2} />
        <rect x={436} y={268} width={330} height={100} rx={12} fill="#09090b" stroke={COLOR[scene.tone]} strokeOpacity={0.55} strokeWidth={1.5} />
        <text x={456} y={298} fill="#fafafa" fontSize={18} fontWeight={700}>
          {scene.card.head}
        </text>
        <text x={456} y={325} fill="#e4e4e7" fontSize={16}>
          {scene.card.lines[0]}
        </text>
        <text x={456} y={350} fill="#a1a1aa" fontSize={15}>
          {scene.card.lines[1]}
        </text>
      </g>
    </svg>
  );
}

/** 되감기가 보이는 시간 막대. 손잡이는 장면의 시각으로 미끄러진다. */
function Track({ scene }: { scene: Scene }) {
  return (
    <div className="relative h-14">
      <div className="absolute inset-x-0 top-9 h-1.5 rounded-full bg-zinc-800" />
      <div className="absolute top-9 h-1.5 rounded-full bg-red-400/70" style={{ left: "40%", width: "34%" }} />
      {[8, 24, 76].map((at) => (
        <span key={at} className="absolute top-[30px] h-[18px] w-1 -translate-x-1/2 rounded-full bg-zinc-400" style={{ left: `${at}%` }} />
      ))}
      <div className="stage-slide absolute top-0 flex -translate-x-1/2 flex-col items-center" style={{ left: `${scene.at}%` }}>
        <span className="tnum rounded-md border border-zinc-700 bg-zinc-950 px-2 py-0.5 text-xs font-semibold" style={{ color: COLOR[scene.tone] }}>
          {scene.clock}
        </span>
        <span className="h-2.5 w-px bg-zinc-500" />
        <span className="size-4 rounded-full border-[3px] border-zinc-950 bg-zinc-50" />
      </div>
    </div>
  );
}

/**
 * 로그인 화면의 소개 장면: 배포 → 장애 → 되감기 → 수정안이 이어서 돈다.
 * 눌러서 고를 수 있고 멈출 수 있다. 움직임 줄이기 설정이면 저절로 넘어가지 않는다.
 */
export function Stage({ onTone }: { onTone: (color: string) => void }) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const wide = useMediaQuery("(min-width: 1280px)");
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const playing = !paused && !reduced;
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => setIndex((i) => (i + 1) % SCENES.length), STAY);
    return () => window.clearTimeout(timer);
  }, [playing, index]);
  const scene = SCENES[index] ?? SCENES[0];
  const color = COLOR[scene?.tone ?? "ok"];
  useEffect(() => onTone(color), [onTone, color]);
  if (!scene) return null;
  return (
    <div className="relative">
      {/* 뒤의 빛은 장면을 따라간다: 장애면 붉게, 되감으면 푸르게 */}
      <div aria-hidden className="stage-glow absolute -inset-x-[12%] -top-[45%] -bottom-[25%] -z-10" style={{ backgroundColor: color }} />
      <div aria-hidden>
        <Topology scene={scene} moving={playing} wide={wide} />
        <div className="mt-5">
          <Track scene={scene} />
        </div>
      </div>
      <div className="mt-6 flex items-start gap-4">
        <ul className="grid min-w-0 flex-1 grid-cols-2 gap-x-5 gap-y-4 xl:grid-cols-4">
          {SCENES.map((s, i) => (
            <li key={s.key}>
              <button type="button" aria-pressed={i === index} onClick={() => setIndex(i)} className="group block w-full rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-zinc-50">
                <span className="block h-0.5 overflow-hidden rounded-full bg-zinc-700">
                  {i === index ? <span key={String(playing)} className={`block h-full bg-zinc-50 ${playing ? "stage-fill" : ""}`} style={{ animationDuration: `${STAY}ms` }} /> : null}
                </span>
                <span className={`mt-3 block text-base font-bold ${i === index ? "text-zinc-50" : "text-zinc-400 group-hover:text-zinc-200"}`}>{s.title}</span>
                <span className="mt-1 block text-sm leading-relaxed text-balance text-zinc-400">{s.text}</span>
              </button>
            </li>
          ))}
        </ul>
        {reduced ? null : (
          <button type="button" aria-label={paused ? "소개 장면 재생" : "소개 장면 멈춤"} onClick={() => setPaused(!paused)} className="grid size-9 shrink-0 place-items-center rounded-full border border-zinc-700 text-zinc-300 hover:border-zinc-500 hover:text-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-50">
            {paused ? <PlayIcon width={14} height={14} /> : <PauseIcon width={14} height={14} />}
          </button>
        )}
      </div>
    </div>
  );
}
