/** KubeScope 로고: 기울인 쌍안경. 몸통 색만 바꿔 사이드바·로그인 판에 같이 쓴다. */
export function BrandMark({ size = 28, body = "var(--rail-accent)" }: { size?: number; body?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="shrink-0">
      {/* 기울인 쌍안경: 이름의 scope. 렌즈는 빛이 비치는 유리 */}
      <g transform="translate(0 1.5) rotate(14 32 34)">
        <path d="M6.5 41L11.5 21.5Q11.5 19 14 19H22Q24.5 19 24.5 21.5L29.5 41A11.5 11.5 0 0 1 6.5 41ZM34.5 41L39.5 21.5Q39.5 19 42 19H50Q52.5 19 52.5 21.5L57.5 41A11.5 11.5 0 0 1 34.5 41ZM14.5 12h7a1.5 1.5 0 0 1 1.5 1.5V18H13v-4.5a1.5 1.5 0 0 1 1.5-1.5ZM42.5 12h7a1.5 1.5 0 0 1 1.5 1.5V18H41v-4.5a1.5 1.5 0 0 1 1.5-1.5ZM23.5 24H40.5V34H23.5Z" fill={body} />
        <path d="M11 41a7 7 0 1 0 14 0a7 7 0 1 0 -14 0ZM39 41a7 7 0 1 0 14 0a7 7 0 1 0 -14 0Z" fill="#3a4090" />
        <path d="M13.6 41a4.4 4.4 0 1 0 8.8 0a4.4 4.4 0 1 0 -8.8 0ZM41.6 41a4.4 4.4 0 1 0 8.8 0a4.4 4.4 0 1 0 -8.8 0Z" fill="#1f2350" />
        <path d="M14.4 40.5a3.8 3.8 0 0 1 3-3.2M42.4 40.5a3.8 3.8 0 0 1 3-3.2" fill="none" stroke="#ffffff" strokeWidth={1.8} strokeLinecap="round" />
      </g>
    </svg>
  );
}
