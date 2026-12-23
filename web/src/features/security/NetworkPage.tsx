import { useSearchParams } from "react-router";
import { PoliciesView } from "./PoliciesView";
import { ReachView } from "./ReachView";

/** 통신 화면의 탭. part 는 한 화면 안의 갈래다. */
const TABS = [
  { view: "reach", part: "", label: "통신 관계" },
  { view: "policies", part: "", label: "정책" },
  { view: "reach", part: "test", label: "시험" },
] as const;
type Tab = (typeof TABS)[number];
/** 정책 탭 안의 갈래: 목록 · 변경 기록 · 적용 전 미리 보기 */
const POLICY_PARTS = [
  { part: "", label: "목록" },
  { part: "changes", label: "변경 기록" },
  { part: "preview", label: "적용 전 미리 보기" },
] as const;

export default function NetworkPage() {
  const [sp, setSp] = useSearchParams();
  const asked = sp.get("view") ?? "reach";
  const part = sp.get("part") ?? "";
  // 정책의 갈래(변경 기록·미리 보기)는 정책 탭이다
  const tab: Tab = TABS.find((t) => t.view === asked && t.part === part) ?? TABS.find((t) => t.view === asked) ?? TABS[0];
  const policyPart = POLICY_PARTS.find((p) => p.part === part) ?? POLICY_PARTS[0];

  const open = (t: { view: string; part: string }) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      // 두 곳을 골라 둔 것과 정책 고르기는 그 탭에서만 뜻이 있다
      for (const k of ["part", "from", "to", "peer", "port", "proto", "policy", "pod"]) next.delete(k);
      next.set("view", t.view);
      if (t.part) next.set("part", t.part);
      return next;
    });

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="shrink-0 border-b border-line px-5">
        <div role="group" aria-label="통신 보기" className="flex gap-x-5 overflow-x-auto">
          {TABS.map((t) => (
            <button key={t.label} type="button" aria-pressed={t === tab} onClick={() => open(t)} className={`h-10 shrink-0 border-b-2 text-sm font-semibold ${t === tab ? "border-ink text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      {tab.view === "policies" ? (
        <div role="group" aria-label="정책 보기" className="flex shrink-0 items-center gap-1 border-b border-line px-5 py-2">
          {POLICY_PARTS.map((p) => (
            <button
              key={p.label}
              type="button"
              aria-pressed={p === policyPart}
              onClick={() => open({ view: "policies", part: p.part })}
              className={`h-8 rounded-md px-3 text-sm font-semibold ${p === policyPart ? "bg-raised text-ink" : "text-ink-2 hover:bg-raised hover:text-ink"}`}
            >
              {p.label}
            </button>
          ))}
        </div>
      ) : null}
      <div className="min-h-0 flex-1">{tab.view === "reach" ? <ReachView /> : <PoliciesView />}</div>
    </div>
  );
}
