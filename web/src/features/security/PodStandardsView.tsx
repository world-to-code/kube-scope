import { useMemo } from "react";
import { useSearchParams } from "react-router";
import type { SecurityResponse } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { ChevronRightIcon } from "../../components/icons";
import { EmptyState } from "../../components/States";
import { useUrlState } from "../../lib/params";
import { blockedBy, FINDING_FIX, findingText, namespaceStandards, type NamespaceStandard, type PodGroup, type PodStandard } from "../../lib/security";
import { TargetLink } from "./parts";

const LEVELS: { key: PodStandard; hint: string }[] = [
  { key: "baseline", hint: "알려진 권한 상승을 막는 기준" },
  { key: "restricted", hint: "root 실행까지 막는 엄격한 기준" },
];
const FEW = 3;

function Workload({ group: g, level }: { group: PodGroup; level: PodStandard }) {
  const found = blockedBy(g.sample, level);
  return (
    <li className="grid gap-x-4 gap-y-2 border-t border-line px-4 py-3 first:border-t-0 md:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)]">
      <TargetLink target={g.target} count={g.count} />
      {found.length === 0 ? (
        <p className="text-sm text-ink-3">{g.sample.settings ? "컨테이너가 많아 일부만 확인했습니다" : "권한 설정이 수집되지 않았습니다"}</p>
      ) : (
        <ul className="flex flex-col gap-1.5 text-sm">
          {found.map((f) => {
            const [title, hint] = findingText(f.code);
            return (
              <li key={f.code} title={hint} className="grid gap-x-4 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
                <span className="min-w-0 break-words">
                  <span className="font-semibold text-ink">{title}</span>
                  {f.containers.length > 0 ? <span className="ml-1.5 text-xs text-ink-3">{f.containers.join(", ")}</span> : null}
                </span>
                <code className="min-w-0 font-mono text-xs leading-5 break-words text-ink-2">{FINDING_FIX[f.code]}</code>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

function Verdict({ s }: { s: NamespaceStandard }) {
  const blocked = new Set(s.blocked.map((g) => g.target.uid)).size;
  if (blocked > 0)
    return (
      <span className="font-bold text-st-error">
        {blocked}/{s.workloads}개 거절
      </span>
    );
  if (s.unknown.length > 0) return <span className="font-semibold text-ink-2">일부 확인 못 함</span>;
  return <span className="font-bold text-st-healthy">모두 통과</span>;
}

function NamespaceRow({ s, level, open }: { s: NamespaceStandard; level: PodStandard; open: boolean }) {
  const command = `kubectl label --dry-run=server --overwrite ns ${s.namespace} pod-security.kubernetes.io/enforce=${level}`;
  return (
    <li className="border-b border-line">
      <details open={open} className="group">
        <summary className="grid min-h-[48px] cursor-pointer list-none grid-cols-[14px_minmax(0,1fr)_110px] items-center gap-3 px-5 py-2 text-sm hover:bg-raised focus-visible:outline-offset-[-2px] md:grid-cols-[14px_minmax(0,1fr)_130px_minmax(0,2fr)] [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon width={14} height={14} className="text-ink-3 group-open:rotate-90" />
          <span className="truncate font-bold text-ink">{s.namespace}</span>
          <Verdict s={s} />
          <span className="col-start-2 col-end-4 min-w-0 text-xs text-ink-2 md:col-auto">
            {s.reasons
              .slice(0, FEW)
              .map((r) => `${findingText(r.code)[0]} ${r.count}`)
              .join(" · ")}
            {s.reasons.length > FEW ? ` 외 ${s.reasons.length - FEW}가지` : ""}
          </span>
        </summary>
        <div className="flex flex-col gap-3 bg-raised px-5 py-4 md:pl-12">
          {s.blocked.length + s.unknown.length > 0 ? (
            <ul aria-label={`${s.namespace} 워크로드`} className="rounded-md border border-line bg-surface">
              {[...s.blocked, ...s.unknown].map((g) => (
                <Workload key={g.key} group={g} level={level} />
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-2">
            <span>적용하지 않고 API 서버에 물어보기</span>
            <code className="min-w-0 rounded bg-surface px-2 py-1 font-mono break-all text-ink">{command}</code>
            <CopyTextButton text={command} label="복사" />
          </div>
        </div>
      </details>
    </li>
  );
}

/** 파드 보안 기준을 네임스페이스에 걸면 거절될 워크로드. 걸기 전에 무엇을 고쳐야 하는지 본다. */
export function PodStandardsView({ data }: { data: SecurityResponse }) {
  const [url] = useUrlState();
  const [sp, setSp] = useSearchParams();
  const level: PodStandard = sp.get("level") === "restricted" ? "restricted" : "baseline";
  const spaces = useMemo(() => namespaceStandards(data.pods, level), [data.pods, level]);
  if (data.pods.length === 0) return <EmptyState title="실행 중인 파드가 없습니다" />;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line px-5 py-3">
        <div role="group" aria-label="파드 보안 기준" className="inline-flex overflow-hidden rounded-md border border-line-strong">
          {LEVELS.map((l) => (
            <button
              key={l.key}
              type="button"
              title={l.hint}
              aria-pressed={l.key === level}
              onClick={() =>
                setSp(
                  (prev) => {
                    const next = new URLSearchParams(prev);
                    if (l.key === "baseline") next.delete("level");
                    else next.set("level", l.key);
                    return next;
                  },
                  { replace: true },
                )
              }
              className={`h-8 border-l border-line-strong px-3 text-sm font-semibold first:border-l-0 ${l.key === level ? "bg-ink text-surface" : "bg-surface text-ink-2 hover:bg-raised"}`}
            >
              {l.key}
            </button>
          ))}
        </div>
        <p className="min-w-0 flex-1 basis-72 text-sm text-ink-2">이 기준을 네임스페이스에 걸면 새 파드가 거절될 워크로드입니다. AppArmor, SELinux, sysctl, procMount, 볼륨 종류는 보지 않습니다.</p>
      </div>
      {!data.collected.podSettings ? <p className="border-b border-line px-5 py-3 text-sm text-ink-2">이 시점에는 파드 권한 설정이 아직 수집되지 않았습니다.</p> : null}
      <ul aria-label="네임스페이스별 결과">
        {spaces.map((s) => (
          <NamespaceRow key={s.namespace} s={s} level={level} open={url.namespace === s.namespace} />
        ))}
      </ul>
    </>
  );
}
