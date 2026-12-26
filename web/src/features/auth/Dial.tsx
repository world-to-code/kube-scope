const TICKS = 360;
/** 붉은 눈금: 장애가 난 자리 */
const FAILED = { from: 40, to: 52 };

/** 하루 동안의 변화량처럼 보이는 길이. 볼 때마다 같게 식으로 정한다. */
const length = (i: number) => 9 + 15 * Math.abs(Math.sin(i * 0.14) * Math.sin(i * 0.055 + 1)) + 7 * Math.abs(Math.sin(i * 12.9898));

function ticks(red: boolean) {
  let d = "";
  for (let i = 0; i < TICKS; i++) {
    const failed = i >= FAILED.from && i <= FAILED.to;
    if (failed !== red) continue;
    const a = (i / TICKS) * 2 * Math.PI;
    const inner = 492 - (failed ? 16 + 30 * Math.sin((Math.PI * (i - FAILED.from)) / (FAILED.to - FAILED.from)) : length(i));
    const at = (r: number) => `${(500 + r * Math.sin(a)).toFixed(1)} ${(500 - r * Math.cos(a)).toFixed(1)}`;
    d += `M${at(inner)}L${at(492)}`;
  }
  return d;
}
const NORMAL = ticks(false);
const RED = ticks(true);

/**
 * 시계판이자 렌즈인 눈금 고리. 빛이 거꾸로 돌며 지나온 시간을 비춘다.
 * 눈금은 그대로 두고 위에 덮은 바탕색 판만 돌려, 매 프레임 다시 그리지 않는다.
 */
export function Dial() {
  return (
    <div aria-hidden className="absolute inset-0">
      <svg viewBox="0 0 1000 1000" className="absolute inset-0 size-full" fill="none" strokeWidth={1.3} strokeLinecap="round">
        <path d={NORMAL} stroke="#fafafa" />
        <path d={RED} stroke="#f87171" />
      </svg>
      <div className="dial-shade absolute inset-0 rounded-full" />
    </div>
  );
}
