/** 금액. KRW 는 원 단위, USD 는 10달러 아래만 센트까지. 단가는 자리 수를 정해 부르고, 끝의 0 은 뺀다 (₩19.2, $0.0316). */
export function money(
  v: number,
  currency: "USD" | "KRW",
  digits?: number,
): string {
  const frac = digits ?? (currency === "KRW" ? 0 : Math.abs(v) < 10 ? 2 : 0);
  return new Intl.NumberFormat("ko-KR", {
    style: "currency",
    currency,
    minimumFractionDigits: digits === undefined ? frac : 0,
    maximumFractionDigits: frac,
  }).format(v);
}

export function percent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}
