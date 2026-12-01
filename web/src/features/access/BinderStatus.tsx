import { useQuery } from "@tanstack/react-query";
import { accessBinderQuery } from "../../api/queries";
import type { BinderStatus as Status } from "../../api/types";
import { getRefresh, pollInterval } from "../../lib/refresh";
import { formatFull, parseTime } from "../../lib/time";

const REMAINS = "그동안 거둔 권한이 클러스터에 남아 있을 수 있습니다. KubeScope에서는 바로 막힙니다.";

function message(v: Status): { title: string; hint: string } | null {
  if (v.triedAt === null) return { title: "권한 관리기의 기록이 아직 없습니다", hint: "관리기가 켜져 있지 않거나 상태를 기록하지 못하고 있습니다." };
  if (v.stopped) return { title: "권한 관리기가 2분 넘게 상태를 남기지 않았습니다", hint: `멈췄거나 DB에 기록하지 못하고 있습니다. ${REMAINS}` };
  if (v.problem === "revoke") return { title: `거둔 권한 ${v.unrevoked}개가 클러스터에 남아 있습니다`, hint: "바인딩을 지우지 못해 다시 시도하고 있습니다. KubeScope에서는 이미 막혔습니다." };
  if (v.problem === "read") return { title: "권한 관리기가 클러스터를 읽지 못합니다", hint: `읽을 수 있을 때까지 아무것도 바꾸지 않습니다. ${REMAINS}` };
  if (v.problem !== "") return { title: "권한 관리기가 DB를 읽거나 쓰지 못합니다", hint: `다시 시도하고 있습니다. ${REMAINS}` };
  if (v.failed > 0) return { title: `클러스터에 적용하지 못한 권한이 ${v.failed}개 있습니다`, hint: "다시 시도하고 있습니다. 최고 관리자에게 자동으로 연결하는 권한도 포함합니다." };
  return null;
}

/** 쿠버네티스 권한을 맞추는 관리기의 상태. 최고 관리자에게만 보인다. */
export function BinderStatus({ live }: { live: boolean }) {
  const q = useQuery({ ...accessBinderQuery(), refetchInterval: () => pollInterval(getRefresh(), null, "fast") });
  const v = q.data;
  if (!v && !q.error) return null;
  if (v && !q.error && v.triedAt === null && !live) return null; // 실시간 기능을 쓰지 않는 곳
  // 다시 읽지 못했으면 전에 받은 상태를 지금 것처럼 보여 주지 않는다.
  const bad = q.error || !v ? { title: "권한 관리기의 상태를 확인하지 못했습니다", hint: "관리기가 멈췄다는 뜻은 아닙니다. 다시 확인하고 있습니다." } : message(v);
  const ok = parseTime(v?.okAt);
  const last = ok === null ? null : <span className="tnum">{`마지막 성공 ${formatFull(ok)}`}</span>;
  return (
    <div role="status" aria-label="권한 관리기">
      {bad ? (
        <div className="rounded-lg border border-st-degraded bg-st-degraded-soft px-5 py-3 text-sm text-ink">
          <p className="font-bold text-st-degraded">{bad.title}</p>
          <p className="mt-0.5">{bad.hint}</p>
          {last ? <p className="mt-0.5 text-ink-2">{last}</p> : null}
        </div>
      ) : (
        <p className="flex flex-wrap gap-x-3 text-sm text-ink-3">
          <span className="font-semibold text-st-healthy">권한 관리기 정상</span>
          <span className="tnum">{`바인딩 ${v?.applied ?? 0}개 적용됨`}</span>
          {last}
        </p>
      )}
    </div>
  );
}
