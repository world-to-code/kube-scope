import { useQuery } from "@tanstack/react-query";
import { integrationsQuery } from "../../api/queries";
import type { Integration } from "../../api/types";
import { ErrorState, SkeletonRows } from "../../components/States";

const STATE: Record<Integration["state"], { label: string; tone: string }> = {
  on: { label: "켜짐", tone: "bg-st-healthy-soft text-st-healthy" },
  available: { label: "설치됨 · 꺼짐", tone: "bg-st-degraded-soft text-st-degraded" },
  off: { label: "꺼짐", tone: "bg-raised text-ink-3" },
};

/**
 * 선택 연동: KubeScope 는 쿠버네티스 API 만으로 돌고, 클러스터에 있는 도구는 설치할 때(Helm 값 integrations) 골라 켠다.
 * 여기서는 무엇이 켜졌는지, 설치돼 있지만 꺼진 것은 무엇인지, 켜면 무엇이 더 보이는지 본다. 바꾸는 것은 설치 값이다.
 */
export function Integrations() {
  const q = useQuery(integrationsQuery());
  if (q.isPending) return <SkeletonRows rows={5} height={64} />;
  if (!q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const items = [...q.data.items].sort((a, b) => order(a) - order(b));
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="늘 되는 것" className="rounded-lg border border-line bg-surface p-4">
        <h2 className="mb-1 text-sm font-bold text-ink">도구 없이 늘 되는 것</h2>
        <p className="mb-2 text-sm text-ink-2">쿠버네티스 API 만으로 보입니다.</p>
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-ink">
          {q.data.builtin.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      </section>
      <section aria-label="선택 연동" className="flex flex-col gap-2">
        <h2 className="text-sm font-bold text-ink">선택 연동</h2>
        <p className="text-sm text-ink-2">클러스터에 있는 도구를 설치 값(Helm 의 integrations)으로 골라 켭니다. ‘설치됨 · 꺼짐’ 은 클러스터에서 그 도구의 CRD 를 봤지만 KubeScope 에서 켜지 않은 것입니다.</p>
        <ul aria-label="연동 목록" className="flex flex-col gap-2">
          {items.map((i) => {
            const st = STATE[i.state] ?? STATE.off;
            return (
              <li key={i.id} className="rounded-lg border border-line bg-surface px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-ink">{i.name}</span>
                  <span className={`rounded px-1.5 py-px text-xs font-bold ${st.tone}`}>{st.label}</span>
                  {i.detail ? <span className="font-mono text-xs text-ink-3">{i.detail}</span> : null}
                </div>
                <p className="mt-1 text-sm text-ink-2">{i.adds}</p>
                {i.state !== "on" ? (
                  <p className="mt-1 text-xs text-ink-3">
                    켜는 값: <code className="rounded bg-raised px-1 font-mono break-all text-ink-2">{i.setup}</code>
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

const order = (i: Integration) => ({ on: 0, available: 1, off: 2 })[i.state] ?? 3;
