/**
 * 두 글의 바뀐 줄만 "- 옛 줄" / "+ 새 줄" 로 (가장 긴 공통 줄 기준). 정책 YAML 처럼 짧은 글용: 줄이 400을 넘으면 null.
 */
export function changedLines(before: string, after: string): string[] | null {
  const a = before.replace(/\s+$/, "").split("\n");
  const b = after.replace(/\s+$/, "").split("\n");
  if (a.length > 400 || b.length > 400) return null;
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  // at(i, j) = a[i..], b[j..] 의 가장 긴 공통 줄 수
  const lcs = new Int32Array((n + 1) * w);
  const at = (i: number, j: number) => lcs[i * w + j] ?? 0;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) lcs[i * w + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < m && (i >= n || at(i, j + 1) > at(i + 1, j))) out.push(`+ ${b[j++] ?? ""}`);
    else out.push(`- ${a[i++] ?? ""}`);
  }
  return out;
}
