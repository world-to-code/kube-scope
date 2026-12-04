import { useQuery } from "@tanstack/react-query";
import { quarantineQuery } from "../../api/queries";
import { QuarantineStoryPanel } from "./QuarantineStory";

/**
 * 격리된 파드들의 사건 경과를 그 자리에서 펼친다 (장애 근거, 재연). 탐지 → Tetragon 차단 → 알림 → 격리(누가) → 새 파드 → 조사 → 격리 뒤.
 * pods 는 파드 uid 나 이름. 최근 7일 격리 목록에서 찾는다.
 */
export function JailStories({ namespace, pods }: { namespace: string; pods: readonly string[] }) {
  const q = useQuery(quarantineQuery(namespace, null));
  if (q.isPending) return <p className="text-sm text-ink-3">사건 경과를 불러오는 중…</p>;
  if (q.isError) return <p className="text-sm text-ink-3">격리 기록을 불러오지 못했습니다 (보안 화면 권한이 없을 수 있습니다).</p>;
  const items = q.data.items.filter((x) => pods.includes(x.pod.uid) || pods.includes(x.pod.name));
  if (items.length === 0) return <p className="text-sm text-ink-3">최근 7일 격리 기록에서 이 파드를 찾지 못했습니다.</p>;
  return (
    <div className="flex flex-col gap-3">
      {items.map((x) => (
        <section key={x.pod.uid} aria-label={`${x.pod.name} 격리 경과`} className="rounded-lg border border-line bg-surface">
          <QuarantineStoryPanel
            q={x}
            about={
              <div className="min-w-0">
                <p className="truncate text-sm font-bold text-ink">{x.pod.name}</p>
                {x.reason ? <p className="mt-0.5 text-xs text-ink-2">{x.reason}</p> : null}
              </div>
            }
          />
        </section>
      ))}
    </div>
  );
}
