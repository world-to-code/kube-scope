/** 이보다 짧은 이름은 나누지 않는다 */
const LONG = 24;

/** 긴 이름을 줄여도 되는 앞과 늘 보일 끝으로 나눈다: 끝은 마지막 "-" 부터, 그것이 너무 길거나 없으면 마지막 6자. */
export function splitName(name: string): [head: string, tail: string] {
  if (name.length <= LONG) return [name, ""];
  const at = name.lastIndexOf("-");
  const cut = at > 0 && name.length - at <= 12 ? at : name.length - 6;
  return [name.slice(0, cut), name.slice(cut)];
}
