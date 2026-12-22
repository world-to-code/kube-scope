import { useMemo } from "react";
import { useSearchParams } from "react-router";
import type { SecurityResponse } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { EmptyState } from "../../components/States";
import { useUrlState } from "../../lib/params";
import { blockedBy, FINDING_FIX, findingText, namespaceStandards, psaText, ROLE_TEXT, standardVerdict, type NamespaceStandard, type PodGroup, type PodStandard } from "../../lib/security";
import { TargetLink } from "./parts";

const LEVELS: { key: PodStandard; hint: string }[] = [
  { key: "baseline", hint: "알려진 권한 상승을 막는 기준" },
  { key: "restricted", hint: "root 실행까지 막는 엄격한 기준" },
];
const FEW = 3;

function Workload({ group: g, level }: { group: PodGroup; level: PodStandard }) {
  const found = blockedBy(g.sample, level);
  const role = g.sample.role ? ROLE_TEXT[g.sample.role] : null;
  return (
    <li className="grid gap-x-4 gap-y-2 border-t border-line px-4 py-3 first:border-t-0 md:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)]">
      <span className="flex min-w-0 flex-col gap-1">
        <TargetLink target={g.target} count={g.count} />
        {role ? (
          <span title={role[1]} className="w-fit rounded bg-sunken px-1.5 py-0.5 text-xs font-semibold text-ink-2">
            {role[0]} · 권한이 필요한 구성 요소
          </span>
        ) : null}
      </span>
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
                {role ? (
                  <span className="text-xs leading-5 text-ink-3">필요한 권한. 바꾸면 동작하지 않습니다</span>
                ) : (
                  <code className="min-w-0 font-mono text-xs leading-5 break-words text-ink-2">{FINDING_FIX[f.code]}</code>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}

const TONE = { bad: "font-bold text-st-error", note: "font-semibold text-st-degraded", ok: "font-bold text-st-healthy", muted: "font-semibold text-ink-3" } as const;

function Verdict({ s }: { s: NamespaceStandard }) {
  const v = standardVerdict(s);
  return <span className={TONE[v.tone]}>{v.text}</span>;
}

/** 구성 요소가 기준에 걸리는 네임스페이스에서 할 일: 설정을 고치지 않고 예외로 지정한다. */
function ComponentNote({ s, level }: { s: NamespaceStandard; level: PodStandard }) {
  if (s.components === 0) return null;
  const exempt = s.psa?.enforce === "privileged";
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-line bg-surface px-4 py-3 text-sm text-ink-2">
      <p>
        <b className="text-ink">구성 요소 {s.components}개</b>는 노드의 디스크, 네트워크, 프로세스를 다뤄야 해서 이 권한이 원래 필요합니다. 설정을 고치면 동작하지 않으므로 고칠 대상이 아닙니다.
      </p>
      {s.apps > 0 ? (
        <p>
          같은 네임스페이스에 앱 {s.apps}개가 함께 있습니다. {level} 기준을 걸면 구성 요소도 거절되므로, 구성 요소를 따로 네임스페이스로 옮기거나 이 네임스페이스는 예외로 두고 앱을 고칩니다.
        </p>
      ) : exempt ? (
        <p>이 네임스페이스는 이미 privileged 로 예외 지정되어 있습니다. 할 일이 없습니다.</p>
      ) : (
        <>
          <p>예외라는 것을 라벨로 분명히 남겨 두기를 권합니다. 다른 앱이 이 네임스페이스에 들어와 권한을 얻는 것을 감사 기록과 경고로 알 수 있습니다.</p>
          <code className="block overflow-x-auto rounded bg-sunken px-3 py-2 font-mono text-xs whitespace-pre text-ink">
            {`kubectl label namespace ${s.namespace} \
  pod-security.kubernetes.io/enforce=privileged \
  pod-security.kubernetes.io/audit=baseline`}
          </code>
        </>
      )}
    </div>
  );
}

function NamespaceRow({ s, level, open }: { s: NamespaceStandard; level: PodStandard; open: boolean }) {
  return (
    <li className="border-b border-line">
      <details open={open} className="group">
        <summary className="grid min-h-[48px] cursor-pointer list-none grid-cols-[14px_minmax(0,1fr)_170px] items-center gap-3 px-5 py-2 text-sm hover:bg-raised focus-visible:outline-offset-[-2px] md:grid-cols-[14px_minmax(0,1fr)_220px_minmax(0,2fr)] [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon width={14} height={14} className="text-ink-3 group-open:rotate-90" />
          <span className="truncate font-bold text-ink">{s.namespace}</span>
          <Verdict s={s} />
          <span className="col-start-2 col-end-4 min-w-0 text-xs text-ink-2 md:col-auto">
            {s.psa ? <span className="mr-2 text-ink-3">{psaText(s.psa)} ·</span> : null}
            {s.reasons
              .slice(0, FEW)
              .map((r) => `${findingText(r.code)[0]} ${r.count}`)
              .join(" · ")}
            {s.reasons.length > FEW ? ` 외 ${s.reasons.length - FEW}가지` : ""}
          </span>
        </summary>
        <div className="flex flex-col gap-3 bg-raised px-5 py-4 md:pl-12">
          <ComponentNote s={s} level={level} />
          {s.blocked.length + s.unknown.length === 0 ? <p className="text-sm text-ink-2">확인한 항목에 걸리는 워크로드가 없습니다.</p> : (
            <ul aria-label={`${s.namespace} 워크로드`} className="rounded-md border border-line bg-surface">
              {[...s.blocked, ...s.unknown].map((g) => (
                <Workload key={g.key} group={g} level={level} />
              ))}
            </ul>
          )}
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
  const spaces = useMemo(() => namespaceStandards(data.pods, level, data.namespaces), [data.pods, level, data.namespaces]);
  // 고른 네임스페이스는 통과했어도 줄로 보인다
  const passed = spaces.filter((s) => s.blocked.length + s.unknown.length === 0 && s.namespace !== url.namespace);
  const rest = spaces.filter((s) => !passed.includes(s));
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
        <p title="AppArmor, SELinux, sysctl, procMount, 볼륨 종류는 보지 않습니다" className="min-w-0 flex-1 basis-72 text-sm text-ink-2">
          {LEVELS.find((l) => l.key === level)?.hint}. 쿠버네티스의 Pod 보안 기준(Pod Security Standards)을 네임스페이스 라벨로 걸면, API 서버가 기준 밖의 새 Pod 를 거절합니다. 여기서는 걸었을 때 거절될 것을 미리 봅니다. KubeScope 가 기준을 걸지는 않습니다.
        </p>
      </div>
      {!data.collected.podSettings ? <p className="border-b border-line px-5 py-3 text-sm text-ink-2">이 시점에는 파드 권한 설정이 아직 수집되지 않았습니다.</p> : null}
      <ul aria-label="네임스페이스별 결과">
        {rest.map((s) => (
          <NamespaceRow key={s.namespace} s={s} level={level} open={url.namespace === s.namespace} />
        ))}
        {rest.length === 0 ? <li className="px-5 py-4 text-sm font-semibold text-st-healthy">모든 네임스페이스가 통과합니다</li> : null}
      </ul>
      {passed.length > 0 && rest.length > 0 ? (
        <section aria-label="모두 통과한 네임스페이스" className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4 text-sm">
          <h3 className="font-bold text-st-healthy">{`모두 통과 ${passed.length}`}</h3>
          <p className="min-w-0 text-ink-2">{passed.map((s) => s.namespace).join(", ")}</p>
        </section>
      ) : null}
    </>
  );
}
