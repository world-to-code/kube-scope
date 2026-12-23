import type { ReactNode } from "react";
import type { SIEMSeverity } from "../../api/types";
import { SEVERITY_TEXT, SEVERITY_TONE } from "./labels";

export function Pill({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span
      className={`inline-block rounded-full px-2 py-px text-xs font-bold whitespace-nowrap ${tone}`}
    >
      {children}
    </span>
  );
}

export function SeverityBadge({ s }: { s: SIEMSeverity }) {
  return (
    <Pill tone={SEVERITY_TONE[s] ?? SEVERITY_TONE.info}>
      {SEVERITY_TEXT[s] ?? s}
    </Pill>
  );
}

