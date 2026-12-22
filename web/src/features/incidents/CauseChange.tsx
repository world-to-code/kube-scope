import type { IncidentFinding } from "../../api/types";
import { TimeText } from "../../components/TimeText";
import { commandOf, commitOf, findingText, k8sUserText, relativeToStart } from "../../lib/incidents";

const str = (v: unknown) => (typeof v === "string" ? v : "");

const LINK = "text-accent hover:underline";

/** 장애 머리 아래의 "원인이 된 변경": 무엇이, 누가, 무엇으로 바꿨나. */
export function CauseChange({ f, start }: { f: IncidentFinding; start: string }) {
  const d = f.data;
  const kind = f.code === "deploy" ? "커밋 배포" : f.code === "kubescope" ? "KubeScope 에서 변경" : f.code === "k8saudit" ? "직접 수정 · 감사 로그" : f.code === "manual" ? "직접 수정" : "변경";
  return (
    <section aria-label="원인이 된 변경" className="mt-1 flex flex-col gap-1.5 rounded-lg border border-line bg-raised px-4 py-3 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-xs font-bold text-ink-3">원인이 된 변경</span>
        <span className="rounded bg-sunken px-1.5 py-0.5 text-xs font-semibold text-ink-2">{kind}</span>
        {f.at ? <TimeText iso={f.at} relative={false} dated className="[&>span]:text-xs [&>span]:font-normal [&>span]:text-ink-3" /> : null}
        <span className="text-xs text-ink-3">{relativeToStart(f.at, start)}</span>
      </p>
      <Body f={f} start={start} />
      {f.code === "deploy" && !commitOf(f) ? <p className="text-xs text-ink-3">저장소 연결(GitHub App)이 이 저장소를 읽을 수 있으면 커밋 제목, 작성자, PR 이 함께 나옵니다.</p> : null}
      {f.code === "manual" ? <p className="text-xs text-ink-3">Git 을 거치지 않은 긴급 수정입니다. 누가 어떤 내용으로 했는지는 API 서버 감사 로그를 연결하면 이 자리에 나옵니다 (안내: API 서버 감사 로그).</p> : null}
      {d.username && f.code === "deploy" ? <p className="text-xs text-ink-2">{str(d.username)} 가 Argo CD 에서 수동으로 동기화했습니다.</p> : null}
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
