import type { IncidentFinding } from "../../api/types";
import { RolloutIcon } from "../../components/icons";
import { TimeText } from "../../components/TimeText";
import { commandOf, commitOf, findingText, k8sUserText, relativeToStart } from "../../lib/incidents";

const str = (v: unknown) => (typeof v === "string" ? v : "");

const LINK = "text-accent hover:underline";

const kindOf = (f: IncidentFinding) => (f.code === "deploy" ? "커밋 배포" : f.code === "kubescope" ? "KubeScope 에서 변경" : f.code === "k8saudit" ? "직접 수정 · 감사 로그" : f.code === "manual" ? "직접 수정" : "변경");

/** 장애 머리 아래의 "원인이 된 변경": 무엇이, 누가, 무엇으로 바꿨나. */
export function CauseChange({ f, start, now }: { f: IncidentFinding; start: string; now?: number }) {
  const d = f.data;
  return (
    <section aria-label="원인이 된 변경" className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface px-5 py-4 text-sm">
      <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <RolloutIcon width={16} height={16} className="shrink-0 text-st-error" />
        <span className="font-bold text-ink">원인이 된 변경</span>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-raised px-2 py-0.5 text-xs font-bold text-ink-2">
          <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-ink-3" />
          {kindOf(f)}
        </span>
        <span className="tnum ml-auto text-xs text-ink-3">
          {f.at ? <TimeText iso={f.at} relative={false} dated={now === undefined} className="[&>span]:text-xs [&>span]:font-normal [&>span]:text-ink-3" /> : null}
          {f.at ? " · " : ""}
          {relativeToStart(f.at, start)}
        </span>
      </p>
      <Body f={f} start={start} />
      {f.code === "deploy" && !commitOf(f) ? <p className="text-xs text-ink-3">저장소 연결(GitHub App)이 이 저장소를 읽을 수 있으면 커밋 제목, 작성자, PR 이 함께 나옵니다.</p> : null}
      {f.code === "manual" ? <p className="text-xs text-ink-3">Git 을 거치지 않은 긴급 수정입니다. 누가 어떤 내용으로 했는지는 API 서버 감사 로그를 연결하면 이 자리에 나옵니다 (안내: API 서버 감사 로그).</p> : null}
      {d.username && f.code === "deploy" ? <p className="text-xs text-ink-2">{str(d.username)} 가 Argo CD 에서 수동으로 동기화했습니다.</p> : null}
    </section>
  );
}

/** 원인 탭 오른쪽: 원인이 된 변경을 칸마다 (종류, 시각, 커밋, 작성자, PR, 저장소, 바뀐 값) */
export function CauseChangeDetail({ f, start }: { f: IncidentFinding; start: string }) {
  const c = f.code === "deploy" ? commitOf(f) : null;
  const pr = c?.pulls[0];
  const changes = Array.isArray(f.data.changes) ? (f.data.changes as string[]) : [];
  const rows: [string, React.ReactNode][] = [
    ["종류", kindOf(f)],
    ["시각", f.at ? <><TimeText iso={f.at} relative={false} dated className="[&>span]:font-normal" /> · {relativeToStart(f.at, start)}</> : "—"],
    ...(c
      ? ([
          ["커밋", <><a href={c.url} target="_blank" rel="noreferrer" className={LINK}>{c.title}</a> <code className="font-mono text-xs text-ink-3">{c.sha.slice(0, 7)}</code></>],
          ["작성자", c.author],
          ...(pr ? ([["PR", <a href={pr.url} target="_blank" rel="noreferrer" className={`${LINK} font-bold`}>#{pr.number} {pr.title}</a>]] as [string, React.ReactNode][]) : []),
          ["저장소", <code className="font-mono text-xs">{c.repo}</code>],
        ] as [string, React.ReactNode][])
      : ([["내용", <Body f={f} start={start} />]] as [string, React.ReactNode][])),
  ];
  return (
    <section aria-label="변경 자세히" className="rounded-lg border border-line bg-surface px-5 py-4">
      <h3 className="mb-3 text-base font-bold text-ink">원인이 된 변경</h3>
      <dl className="flex flex-col gap-3 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex flex-col gap-0.5">
            <dt className="text-xs text-ink-3">{k}</dt>
            <dd className="break-words text-ink">{v}</dd>
          </div>
        ))}
        {changes.length > 0 ? (
          <div className="flex flex-col gap-1">
            <dt className="text-xs text-ink-3">바뀐 값</dt>
            <dd className="overflow-x-auto rounded-md border border-line font-mono text-xs">
              {changes.map((l) => (
                <div key={l} className="bg-st-healthy-soft px-3 py-0.5 whitespace-pre text-ink">
                  {l}
                </div>
              ))}
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

function Body({ f, start }: { f: IncidentFinding; start: string }) {
  const d = f.data;
  if (f.code === "deploy") {
    const c = commitOf(f);
    if (!c) return <p className="font-semibold text-ink">Argo CD 가 커밋 {str(d.revision).slice(0, 7)} 을 배포{f.resource ? ` (앱 ${f.resource.name})` : ""}</p>;
    const pr = c.pulls[0];
    return (
      <div className="flex flex-col gap-1">
        <p className="font-semibold text-ink">
          <a href={c.url} target="_blank" rel="noreferrer" className={LINK}>
            {c.title}
          </a>
        </p>
        <p className="text-ink-2">
          <b className="text-ink">{c.author}</b> 의 커밋 <code className="font-mono text-xs">{c.sha.slice(0, 7)}</code> · {c.repo}
          {pr ? (
            <>
              {" · "}
              <a href={pr.url} target="_blank" rel="noreferrer" className={LINK}>
                PR #{pr.number}
              </a>{" "}
              {pr.title}
            </>
          ) : null}
        </p>
        {c.source ? (
          <p className="text-xs text-ink-3">
            앱 저장소의{" "}
            <a href={c.source.url} target="_blank" rel="noreferrer" className={LINK}>
              {c.source.sha.slice(0, 7)} {c.source.title}
            </a>{" "}
            ({c.source.author}) 을 가리키는 커밋입니다.
          </p>
        ) : null}
      </div>
    );
  }
  if (f.code === "k8saudit") {
    const changes = Array.isArray(d.changes) ? (d.changes as string[]) : [];
    return (
      <div className="flex flex-col gap-1">
        <p className="font-semibold text-ink">
          {k8sUserText(d)} 이 <code className="font-mono">{str(d.command)}</code> 로 {str(d.resource)}/{str(d.name)} 을 바꿈
        </p>
        {changes.length > 0 ? (
          <ul className="flex flex-col gap-0.5 font-mono text-xs text-ink-2">
            {changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        ) : null}
        <p className="text-xs text-ink-3">{str(d.sourceIP) ? `접속 주소 ${str(d.sourceIP)} · ` : ""}Git 을 거치지 않은 변경입니다. 값은 이미지, 복제본, 자원만 남기고 나머지는 칸 이름만 남깁니다.</p>
      </div>
    );
  }
  if (f.code === "kubescope") {
    return <p className="font-semibold text-ink">{findingText(f, start).title.replace(/^[^:]*: /, "")}</p>;
  }
  if (f.code === "manual") {
    return (
      <p className="font-semibold text-ink">
        <code className="font-mono">{commandOf(str(d.manager))}</code> 로 직접 바꿈
      </p>
    );
  }
  return <p className="font-semibold text-ink">{findingText(f, start).title.replace(/^[^:]*: /, "")}</p>;
}
