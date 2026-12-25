import { lazy, Suspense, useState } from "react";
import type { TerminalScreenProps } from "../../components/TerminalScreen";
import { endText, mustClear } from "../../lib/terminal";
import { useUnsaved } from "../../lib/unsaved";

function LoadFailed() {
  return <p className="p-3 text-sm text-white">터미널 화면을 받지 못했습니다. 페이지를 새로고침하세요.</p>;
}

const TerminalScreen = lazy<React.ComponentType<TerminalScreenProps>>(() => import("../../components/TerminalScreen").catch(() => ({ default: LoadFailed })));

const BUTTON = "inline-flex h-9 shrink-0 items-center rounded-md px-3 text-sm font-bold";

/** 컨테이너의 셸. 누르기 전에는 연결하지 않는다. */
export function TerminalView({ pod, containers }: { pod: { namespace: string; name: string; uid: string }; containers: readonly string[] }) {
  const [container, setContainer] = useState(containers[0] ?? "");
  // run 은 열 때마다 다르다. end 가 있으면 끝난 것이고, 화면은 남겨 둔다.
  const [session, setSession] = useState<{ run: number; ready: boolean; end: string | null } | null>(null);
  const active = session !== null && session.end === null;
  useUnsaved(active, "열려 있는 터미널이 닫힙니다.");

  const update = (run: number, change: { ready?: boolean; end?: string }) => setSession((s) => (s?.run === run ? { ...s, ...change } : s));
  const run = session?.run ?? 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-0 items-center gap-2 text-sm text-ink-2">
          컨테이너
          <select value={container} disabled={active} onChange={(e) => { setContainer(e.target.value); setSession(null); }} className="h-9 max-w-full min-w-0 rounded-md border border-line-strong bg-surface px-2 text-sm text-ink disabled:opacity-60">
            {containers.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        {active ? (
          <button type="button" onClick={() => setSession(null)} className={`${BUTTON} border border-line-strong bg-surface text-ink hover:bg-raised`}>
            터미널 닫기
          </button>
        ) : (
          <button type="button" onClick={() => setSession({ run: run + 1, ready: false, end: null })} className={`${BUTTON} bg-primary text-primary-ink`}>
            {session ? "다시 열기" : "터미널 열기"}
          </button>
        )}
        <p role="status" className="min-w-0 text-sm text-ink-2">
          {session === null ? "" : session.end !== null ? endText(session.end) : session.ready ? "연결됨 · 입력한 명령을 기록하는 중" : "연결하는 중"}
        </p>
      </div>
      {session === null ? (
        <div className="grid max-w-4xl gap-3 md:grid-cols-2">
          <section aria-label="열면 할 수 있는 것" className="rounded-lg border border-line bg-surface p-4">
            <h3 className="text-sm font-bold text-ink">열면 할 수 있는 것</h3>
            <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-4 text-sm leading-relaxed text-ink-2">
              <li>이 컨테이너가 할 수 있는 모든 일. 컨테이너의 Secret, 환경 변수, ServiceAccount 권한을 쓸 수 있습니다.</li>
              <li>호스트에 접근하는 Pod라면 노드까지 바꿀 수 있습니다.</li>
              <li>터미널을 닫아도 실행한 프로그램은 컨테이너에 남을 수 있습니다.</li>
            </ul>
          </section>
          <section aria-label="남는 것과 지킬 것" className="rounded-lg border border-line bg-surface p-4">
            <h3 className="text-sm font-bold text-ink">남는 것과 지킬 것</h3>
            <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-4 text-sm leading-relaxed text-ink-2">
              <li>누가 언제 어느 컨테이너에 접속했는지와 Enter로 보낸 명령이 줄 단위로 감사 기록에 남습니다. 출력은 저장하지 않습니다.</li>
              <li>감사 기록을 볼 수 있는 관리자가 보므로 비밀번호나 비밀 값은 직접 입력하지 마세요.</li>
              <li>기록하지 못하면 그 명령은 보내지 않고 닫습니다. 15분 동안 입력이 없거나 1시간이 지나도 닫힙니다.</li>
            </ul>
          </section>
        </div>
      ) : session.end !== null && mustClear(session.end) ? null : (
        <div className="min-h-64 flex-1 overflow-hidden rounded-md bg-[#12151c] p-2">
          <Suspense fallback={null}>
            <TerminalScreen key={run} target={{ namespace: pod.namespace, name: pod.name, uid: pod.uid, container }} onReady={() => update(run, { ready: true })} onEnd={(end) => update(run, { end })} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
