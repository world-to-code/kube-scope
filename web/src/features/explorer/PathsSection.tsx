import { useQuery } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { pathsQuery } from "../../api/queries";
import type { PathEntry, PathsResponse, ResourceRef } from "../../api/types";
import { KindBadge } from "../../components/KindBadge";
import { useUrlState } from "../../lib/params";

/** 이어진 것이 하나라도 있으면 보인다. 경로 규칙도 대상 규칙도 지표도 없는 Service 는 이 구역을 숨긴다. */
function hasPaths(d: PathsResponse | undefined): boolean {
  return !!d && (d.entries.length > 0 || d.rules.length > 0 || d.watchers.length > 0);
}

function Ref({ target, onSelect }: { target: ResourceRef; onSelect: (r: ResourceRef) => void }) {
  return (
    <button type="button" onClick={() => onSelect(target)} title={`${target.kind} ${target.name} 상세 보기`} className="inline-flex min-w-0 items-center gap-1.5 text-left hover:underline">
      <KindBadge kind={target.kind} />
      <span className="truncate font-semibold text-accent">{target.name}</span>
    </button>
  );
}

/** 한 단계: 왼쪽에 이름, 오른쪽에 내용. 단계 사이는 왼쪽의 세로줄로 잇는다. */
function Stage({ label, last = false, children }: { label: string; last?: boolean; children: ReactNode }) {
  return (
    <li className="relative grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 pb-3 last:pb-0">
      {!last ? <span aria-hidden="true" className="absolute top-5 bottom-0 left-[0.3125rem] w-px bg-line" /> : null}
      <span className="flex items-start gap-2 text-xs text-ink-3">
        <span aria-hidden="true" className="mt-1 size-2.5 shrink-0 rounded-full border-2 border-accent bg-surface" />
        {label}
      </span>
      <div className="flex min-w-0 flex-col gap-1">{children}</div>
    </li>
  );
}

function EntryRow({ e, pods, service, onSelect }: { e: PathEntry; pods: number; service: ResourceRef; onSelect: (r: ResourceRef) => void }) {
  const notes = [e.match.length > 0 ? `조건 ${e.match.join(", ")}` : "", e.timeout ? `제한 시간 ${e.timeout}` : "", e.retries ? `재시도 ${e.retries}` : ""].filter(Boolean);
  const split = e.splits.length > 1 || e.splits.some((s) => s.subset);
  return (
    <li className="rounded-md border border-line px-3 py-2.5">
      <ol className="flex flex-col">
        <Stage label="입구">
          {e.via.length > 0 ? e.via.map((v) => <Ref key={v.uid} target={v} onSelect={onSelect} />) : <span className="text-ink-2">클러스터 안 (메시의 다른 서비스)</span>}
        </Stage>
        <Stage label="경로 규칙">
          <Ref target={e.route} onSelect={onSelect} />
          {e.hosts.length > 0 ? <span className="break-all text-ink-2">{e.hosts.join(", ")}</span> : null}
          {notes.length > 0 ? <span className="text-ink-2">{notes.join(" · ")}</span> : null}
        </Stage>
        <Stage label={split ? "나눔" : "보냄"}>
          <ul className="flex flex-col gap-1">
            {e.splits.map((s, i) => (
              <li key={i} className="flex items-center gap-2">
                {s.weight !== undefined ? (
                  <span className="relative h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-line" aria-hidden="true">
                    <span className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${Math.max(0, Math.min(100, s.weight))}%` }} />
                  </span>
                ) : null}
                <span className="text-ink">
                  {s.subset ? <span className="font-semibold">{s.subset}</span> : "모든 Pod"}
                  {s.weight !== undefined ? ` ${s.weight}%` : ""}
                  {s.pods !== undefined ? <span className="text-ink-2"> · Pod {s.pods}</span> : null}
                  {s.pods === 0 && (s.weight ?? 0) > 0 ? <span className="font-semibold text-st-degraded"> · 받을 Pod 없음</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </Stage>
        <Stage label="Service" last>
          <span className="text-ink">
            <span className="font-semibold">{service.name}</span>
            <span className="text-ink-2"> · 돌고 있는 Pod {pods}</span>
          </span>
        </Stage>
      </ol>
    </li>
  );
}

/**
 * Service 로 요청이 어떻게 오는지: 입구 → 경로 규칙(호스트, 조건, 제한 시간, 재시도) → 나눔(판, 가중치, 판별 Pod 수).
 * 그 아래에 대상 규칙(연결 암호화, 이상 감지, 판)과 지표를 모으는 것.
 */
export function PathsSection({ uid, onSelect, frame }: { uid: string; onSelect: (r: ResourceRef) => void; frame: (body: ReactElement) => ReactElement }) {
  const [url] = useUrlState();
  const { data } = useQuery(pathsQuery(uid, url.at));
  if (!data || !hasPaths(data)) return null;
  return frame(
    <div className="flex flex-col gap-4 text-sm">
      {data.entries.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {data.entries.map((e) => (
            <EntryRow key={e.route.uid} e={e} pods={data.pods} service={data.service} onSelect={onSelect} />
          ))}
        </ul>
      ) : (
        <p className="text-ink-2">이 Service 를 가리키는 경로 규칙이 없습니다. 같은 클러스터의 Pod 가 Service 이름으로 바로 보냅니다.</p>
      )}
      {data.rules.map((r) => (
        <div key={r.ref.uid} className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-ink">대상 규칙</span>
            <Ref target={r.ref} onSelect={onSelect} />
          </div>
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
            {r.tls ? (
              <>
                <dt className="text-ink-3">연결 암호화</dt>
                <dd className="text-ink">{r.tls === "ISTIO_MUTUAL" ? "메시 상호 TLS (ISTIO_MUTUAL)" : r.tls}</dd>
              </>
            ) : null}
            {r.outlier ? (
              <>
                <dt className="text-ink-3">이상 감지</dt>
                <dd className="text-ink">{r.outlier}</dd>
              </>
            ) : null}
            {r.subsets.map((s) => (
              <div key={s.name} className="contents">
                <dt className="text-ink-3">판 {s.name}</dt>
                <dd className="text-ink">
                  {Object.entries(s.labels)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(", ") || "라벨 없음"}
                  <span className="text-ink-2"> · Pod {s.pods}</span>
                  {s.pods === 0 ? <span className="font-semibold text-st-degraded"> · 이 판을 받을 Pod 가 없습니다</span> : null}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {data.watchers.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold text-ink">지표를 모으는 것</span>
          {data.watchers.map((w) => (
            <Ref key={w.uid} target={w} onSelect={onSelect} />
          ))}
        </div>
      ) : null}
      <p className="text-xs text-ink-3">경로 규칙과 대상 규칙의 설정으로 그린 길입니다. 실제로 오간 요청은 통신 확인이나 메시의 지표에서 봅니다.</p>
    </div>,
  );
}
