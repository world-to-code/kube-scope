import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "../../api/client";
import { githubQuery } from "../../api/queries";
import { formatFull, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { BUTTON, Confirm, FIELD, Failure, PRIMARY } from "./parts";

const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,33}$/;
const ORG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

/** GitHub 에서 돌아왔을 때의 결과 (backend 의 callback 이 주소에 붙인다). */
const RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "GitHub App 을 만들어 연결했습니다. 이제 저장소에 설치하세요." },
  expired: { ok: false, text: "시작한 지 1시간이 지났거나 이미 처리한 요청입니다. 다시 시작하세요." },
  refused: { ok: false, text: "GitHub 가 요청을 받지 않았습니다. 다시 시작하세요." },
  forbidden: { ok: false, text: "최고 관리자만 연결할 수 있습니다." },
  unavailable: { ok: false, text: "GitHub 연결을 쓸 수 없는 상태입니다. 아래 안내를 확인하세요." },
  failed: { ok: false, text: "앱은 만들어졌지만 저장하지 못했습니다. GitHub 에서 그 앱을 지우고 다시 시작하세요." },
};

/** 화면 밖(GitHub)으로 매니페스트를 들고 간다. GitHub 는 폼 제출만 받는다. */
function submitManifest(action: string, manifest: string) {
  const form = document.createElement("form");
  form.method = "post";
  form.action = action;
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "manifest";
  input.value = manifest;
  form.append(input);
  document.body.append(form);
  form.submit();
}

/** 최고 관리자: GitHub App 을 만들어 잇는다. 토큰을 붙여 넣지 않는다. 키는 backend 가 암호화해 두고 화면에는 오지 않는다. */
const PERMISSION_LABEL: Record<string, string> = { issues: "이슈 읽기(Issues)", pull_requests: "PR 읽기(Pull requests)", contents: "코드 읽기(Contents)", metadata: "Metadata" };

export function GitHubLink({ submit = submitManifest }: { submit?: (action: string, manifest: string) => void }) {
  const q = useQuery(githubQuery());
  const change = useChange();
  const [params, setParams] = useSearchParams();
  const [name, setName] = useState("KubeScope");
  const [org, setOrg] = useState("");
  const result = RESULT[params.get("result") ?? ""];
  const data = q.data;
  const valid = APP_NAME.test(name) && (org === "" || ORG.test(org));
  const dismiss = () =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("result");
        return next;
      },
      { replace: true },
    );
  const repos = data?.installations.flatMap((i) => (i.suspended ? [] : i.repos)) ?? [];

  return (
    <div className="flex flex-col gap-5">
      {result ? (
        <div role="status" className={`flex flex-wrap items-center gap-3 rounded-md border px-4 py-3 text-sm ${result.ok ? "border-st-healthy bg-st-healthy-soft" : "border-st-error bg-st-error-soft"}`}>
          <p className="min-w-0 flex-1 font-semibold text-ink">{result.text}</p>
          <button type="button" className={BUTTON} onClick={dismiss}>
            닫기
          </button>
        </div>
      ) : null}

      <section aria-label="GitHub 연결" className="rounded-lg border border-line bg-surface">
        <header className="border-b border-line px-5 py-3">
          <h3 className="text-base font-bold text-ink">GitHub 연결</h3>
          <p className="mt-0.5 text-sm text-ink-3">
            GitHub App 으로 잇습니다. 토큰을 붙여 넣지 않고, 앱을 설치한 저장소만 읽습니다 (커밋과 PR 읽기). 앱의 개인 키는 암호화해 저장하며 이 화면으로 나오지 않습니다.
          </p>
        </header>
        <Failure error={q.error} />
        {data && !data.available ? (
          <p role="alert" className="px-5 py-4 text-sm text-ink-2">
            {data.reason}
          </p>
        ) : null}

        {data?.app ? (
          <div className="flex flex-col gap-4 px-5 py-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1">
                <p className="font-bold break-all text-ink">
                  <a href={data.app.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                    {data.app.name}
                  </a>
                  <span className="ml-2 text-xs font-semibold text-ink-3">{`${data.app.owner} 소유 · 앱 ID ${data.app.id}`}</span>
                </p>
                <p className="text-sm text-ink-3">{`${data.app.createdBy} 연결 ${formatFull(parseTime(data.app.createdAt) ?? 0).slice(0, 10)}`}</p>
              </div>
              <a href={data.app.installUrl} target="_blank" rel="noreferrer" className={PRIMARY}>
                {data.installations.length > 0 ? "저장소 더 고르기" : "저장소에 설치"}
              </a>
              <Confirm
                label="연결 끊기"
                name={data.app.name}
                warning="저장한 개인 키를 지웁니다. GitHub 에 있는 앱은 남으니 필요 없으면 GitHub 의 앱 설정에서 지우세요."
                run={() => api.accessChange("DELETE", "/github")}
              />
            </div>
            {data.problem ? (
              <p role="alert" className="rounded-md border border-st-error bg-st-error-soft px-3 py-2 text-sm text-ink">
                {data.problem}
              </p>
            ) : data.installations.length === 0 ? (
              <p className="text-sm text-ink-2">아직 설치한 곳이 없습니다. “저장소에 설치” 로 볼 저장소를 고르세요. 고른 뒤 이 화면을 새로 고치면 나타납니다.</p>
            ) : (
              <ul aria-label="설치된 곳" className="divide-y divide-line rounded-md border border-line">
                {data.installations.map((i) => (
                  <li key={i.id} className="flex flex-col gap-1 px-4 py-3">
                    <p className="text-sm font-bold text-ink">
                      {i.account}
                      <span className="ml-2 text-xs font-semibold text-ink-3">
                        {i.suspended ? "멈춤" : i.selection === "all" ? "모든 저장소" : `고른 저장소 ${i.repos.length}개`}
                      </span>
                      <a href={i.url} target="_blank" rel="noreferrer" className="ml-2 text-xs font-semibold text-accent underline underline-offset-2">
                        GitHub 에서 바꾸기
                      </a>
                    </p>
                    {i.repos.length > 0 ? <p className="font-mono text-xs break-all text-ink-2">{i.repos.join(", ")}</p> : null}
                  </li>
                ))}
              </ul>
            )}
            {repos.length > 0 ? (
              <p className="text-sm text-ink-3">{`읽을 수 있는 저장소 ${repos.length}개. 권한: ${Object.entries(data.installations.find((i) => !i.suspended)?.permissions ?? data.permissions).map(([k, v]) => `${k} ${v}`).join(", ")}`}</p>
            ) : null}
            {data.missing && data.missing.length > 0 ? (
              <p data-testid="github-missing" className="rounded-md border border-line bg-raised px-3 py-2 text-sm text-ink-2">
                {`이 앱에는 ${data.missing.map((m) => PERMISSION_LABEL[m] ?? m).join(", ")} 권한이 없어 그 정보는 붙지 않습니다. `}
                {data.app.permissionsUrl ? (
                  <a href={data.app.permissionsUrl} target="_blank" rel="noreferrer" className="font-semibold text-accent underline underline-offset-2">
                    GitHub 의 앱 권한 화면
                  </a>
                ) : (
                  "GitHub 의 앱 권한 화면"
                )}
                {" 에서 읽기(Read-only)로 더하고 저장한 뒤, 설치한 계정에서 권한 요청을 받아들이면 됩니다."}
              </p>
            ) : null}
            <div>
              <button type="button" className={BUTTON} onClick={() => void q.refetch()} disabled={q.isFetching}>
                {q.isFetching ? "확인 중…" : "설치 다시 확인"}
              </button>
            </div>
          </div>
        ) : null}

        {data?.available && !data.app ? (
          <form
            className="flex flex-col gap-3 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!valid) return;
              change.mutate(async () => {
                const start = await api.githubManifest(name, org);
                submit(start.action, start.manifest);
              });
            }}
          >
            <ol className="list-decimal pl-5 text-sm text-ink-2">
              <li>아래 단추를 누르면 GitHub 로 넘어갑니다. 앱 이름만 확인하면 권한이 정해진 비공개 앱이 만들어집니다.</li>
              <li>이 화면으로 돌아오면 “저장소에 설치” 로 볼 저장소를 고릅니다.</li>
            </ol>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-sm text-ink-2">
                앱 이름 (GitHub 전체에서 겹치면 GitHub 화면에서 고칠 수 있습니다)
                <input value={name} onChange={(e) => setName(e.target.value)} className={FIELD} aria-invalid={!APP_NAME.test(name)} />
              </label>
              <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-sm text-ink-2">
                조직 (비우면 내 계정의 앱)
                <input value={org} onChange={(e) => setOrg(e.target.value.trim())} placeholder="예: my-org" className={FIELD} aria-invalid={org !== "" && !ORG.test(org)} />
              </label>
              <button type="submit" disabled={!valid || change.isPending} className={PRIMARY}>
                GitHub App 만들어 연결
              </button>
            </div>
            <Failure error={change.error} />
          </form>
        ) : null}
      </section>
    </div>
  );
}
