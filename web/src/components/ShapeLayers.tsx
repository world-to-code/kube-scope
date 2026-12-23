import type { KindShape } from "../lib/kindShape";

/**
 * 종류 윤곽의 층: 뒤에 겹친 장, 본체, 덧선, 점선, 작은 면. 선 색과 굵기는 감싸는 <g> 가 정한다.
 * dashedBody 가 거짓이면 본체를 점선으로 그리지 않는다 (지워지는 중 표시처럼 바깥 점선이 따로 있을 때).
 */
export function ShapeLayers({ shape, bodyFill, bodyClass, dashedBody = true }: { shape: KindShape; bodyFill?: string; bodyClass?: string; dashedBody?: boolean }) {
  return (
    <>
      {shape.back.map((d) => (
        <path key={d} d={d} />
      ))}
      <path d={shape.body} fill={bodyFill} className={bodyClass} strokeDasharray={shape.dashed && dashedBody ? "6 4" : undefined} />
      {shape.lines.map((d) => (
        <path key={d} d={d} fill="none" />
      ))}
      {shape.dashes?.map((d) => (
        <path key={d} d={d} fill="none" strokeDasharray="3 3" />
      ))}
      {shape.fills?.map((d) => (
        <path key={d} d={d} fill="currentColor" stroke="none" opacity={0.55} />
      ))}
    </>
  );
}
