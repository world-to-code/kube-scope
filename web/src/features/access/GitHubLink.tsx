import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "../../api/client";
import { githubQuery } from "../../api/queries";
import type { GitHubApp } from "../../api/types";
import { SkeletonRows } from "../../components/States";
import { formatFull, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { BUTTON, Confirm, FIELD, Failure, PRIMARY } from "./parts";

const APP_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,33}$/;
const ORG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

/** GitHub 에서 돌아왔을 때의 결과 (backend 의 callback 이 주소에 붙인다). */
const RESULT: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "GitHub App 을 만들어 연결했습니다. 이제 그 앱을 저장소에 설치하세요." },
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

const PERMISSION_LABEL: Record<string, string> = { issues: "이슈 읽기(Issues)", pull_requests: "PR 읽기·쓰기(Pull requests: Read and write)", contents: "코드 읽기(Contents)", metadata: "Metadata", checks: "검사 읽기(Checks)" };

/** 연결한 앱 하나: 설치된 곳, 읽을 수 있는 저장소, 빠진 권한, 끊기. */
function AppCard({ app, wanted }: { app: GitHubApp; wanted: Record<string, string> }) {
  const repos = app.installations.flatMap((i) => (i.suspended ? [] : i.repos));
  return (
    <li aria-label={app.name} className="flex flex-col gap-4 px-5 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1">
          <p className="font-bold break-all text-ink">
            <a href={app.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
              {app.name}
            </a>
            <span className="ml-2 text-xs font-semibold text-ink-3">{`${app.owner} 소유 · 앱 ID ${app.id}`}</span>
          </p>
          <p className="text-sm text-ink-3">{`${app.createdBy} 연결 ${formatFull(parseTime(app.createdAt) ?? 0).slice(0, 10)}`}</p>
        </div>
        <a href={app.installUrl} target="_blank" rel="noreferrer" className={PRIMARY}>
          {app.installations.length > 0 ? "저장소 더 고르기" : "저장소에 설치"}
        </a>
        <Confirm
          label="연결 끊기"
          name={app.name}
          warning="저장한 개인 키를 지웁니다. GitHub 에 있는 앱은 남으니 필요 없으면 GitHub 의 앱 설정에서 지우세요."
          run={() => api.accessChange("DELETE", `/github/${app.id}`)}
        />
      </div>
      {app.problem ? (
        <p role="alert" className="rounded-md border border-st-error bg-st-error-soft px-3 py-2 text-sm text-ink">
          {app.problem}
        </p>
      ) : app.installations.length === 0 && app.checking ? (
        <p role="status" className="text-sm text-ink-3">GitHub 에서 설치한 곳을 확인하는 중입니다.</p>
      ) : app.installations.length === 0 ? (
        <p className="text-sm text-ink-2">아직 설치한 곳이 없습니다. “저장소에 설치” 로 볼 저장소를 고르세요. 고른 뒤 “설치 다시 확인” 을 누르면 나타납니다.</p>
      ) : (
        <ul aria-label={`${app.name} 이 설치된 곳`} className="divide-y divide-line rounded-md border border-line">
          {app.installations.map((i) => (
            <li key={i.id} className="flex flex-col gap-1 px-4 py-3">
              <p className="text-sm font-bold text-ink">
                {i.account}
                <span className="ml-2 text-xs font-semibold text-ink-3">{i.suspended ? "멈춤" : i.selection === "all" ? "모든 저장소" : `고른 저장소 ${i.repos.length}개`}</span>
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
        <p className="text-sm text-ink-3">{`읽을 수 있는 저장소 ${repos.length}개. 권한: ${Object.entries(app.installations.find((i) => !i.suspended)?.permissions ?? wanted).map(([k, v]) => `${k} ${v}`).join(", ")}`}</p>
      ) : null}
      {app.missing.length > 0 ? (
        <p data-testid="github-missing" className="rounded-md border border-line bg-raised px-3 py-2 text-sm text-ink-2">
          {`이 앱에는 ${app.missing.map((m) => PERMISSION_LABEL[m] ?? m).join(", ")} 권한이 없어 그 정보는 붙지 않습니다. `}
          {app.permissionsUrl ? (
            <a href={app.permissionsUrl} target="_blank" rel="noreferrer" className="font-semibold text-accent underline underline-offset-2">
              GitHub 의 앱 권한 화면
            </a>
          ) : (
            "GitHub 의 앱 권한 화면"
          )}
          {" 에서 그 수준으로 더하고 저장한 뒤, 설치한 계정에서 권한 요청을 받아들이면 됩니다. PR 쓰기는 사람이 자기 GitHub 계정으로 리뷰를 달 때만 쓰고, KubeScope 가 앱 이름으로 쓰지는 않습니다."}
        </p>
      ) : null}
      <UserLinkSetup app={app} />
    </li>
  );
}

/**
 * 사람마다 GitHub 계정을 잇게 하는 설정. 앱의 Callback URL 과 client secret 이 있어야 한다.
 * 화면에서 만든 앱은 둘 다 갖고 오지만, 그 전에 만든 앱은 관리자가 GitHub 에서 더해 준다.
 */
function UserLinkSetup({ app }: { app: GitHubApp }) {
  const [secret, setSecret] = useState("");
  const change = useChange();
  const callback = `${window.location.origin}/api/v1/access/me/github/callback`;
  const settings = app.permissionsUrl?.replace(/\/permissions$/, "");
  if (app.userLink) {
    return (
      <div className="flex flex-col gap-1 text-sm text-ink-3">
        <p>사람마다 GitHub 계정을 이어 수정안 화면에서 PR 에 리뷰를 달 수 있습니다 (내 권한 → GitHub 계정).</p>
        <p>
          {"잇기가 GitHub 에서 redirect_uri 오류로 멈추면 "}
          {settings ? (
            <a href={settings} target="_blank" rel="noreferrer" className="font-semibold text-accent underline underline-offset-2">
              GitHub 의 앱 설정
            </a>
          ) : (
            "GitHub 의 앱 설정"
          )}
          {" 의 Callback URL 이 "}
          <code className="font-mono text-xs break-all text-ink">{callback}</code>
          {" 인지 확인하세요."}
        </p>
      </div>
    );
  }
  return (
    <div data-testid="github-user-link" className="flex flex-col gap-2 rounded-md border border-line bg-raised px-3 py-3 text-sm text-ink-2">
      <p className="font-semibold text-ink">사람마다 GitHub 계정 잇기가 꺼져 있습니다</p>
      <ol className="list-decimal pl-5">
        <li>
          {settings ? (
            <a href={settings} target="_blank" rel="noreferrer" className="font-semibold text-accent underline underline-offset-2">
              GitHub 의 앱 설정
            </a>
          ) : (
            "GitHub 의 앱 설정"
          )}
          {" 의 Callback URL 에 "}
          <code className="font-mono text-xs break-all text-ink">{callback}</code>
          {" 를 더합니다."}
        </li>
        <li>같은 화면의 Client secrets 에서 Generate a new client secret 을 눌러 나온 값을 아래에 넣습니다.</li>
      </ol>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate(() => api.accessChange("PUT", `/github/${app.id}/client`, { secret: secret.trim() }), { onSuccess: () => setSecret("") });
        }}
      >
        <input
          type="password"
          autoComplete="off"
          aria-label={`${app.name} client secret`}
          placeholder="client secret"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          className={`${FIELD} max-w-sm font-mono`}
        />
        <button type="submit" className={PRIMARY} disabled={change.isPending || secret.trim().length < 20}>
          저장
        </button>
      </form>
      <Failure error={change.error} />
    </div>
  );
}

/**
 * 최고 관리자: GitHub App 을 만들어 잇는다. 토큰을 붙여 넣지 않는다. 키는 backend 가 암호화해 두고 화면에는 오지 않는다.
 * 앱은 여럿 둘 수 있다: 개인 계정의 앱은 조직 저장소에 설치할 수 없어, 조직마다 그 조직의 앱을 만든다.
 */
export function GitHubLink({ submit = submitManifest }: { submit?: (action: string, manifest: string) => void }) {
  const q = useQuery(githubQuery());
  const client = useQueryClient();
  const recheck = useMutation({ mutationFn: () => api.github(undefined, true), onSuccess: (d) => client.setQueryData(githubQuery().queryKey, d) });
  const change = useChange();
  const [params, setParams] = useSearchParams();
  const [name, setName] = useState("KubeScope");
  const [org, setOrg] = useState("");
  const [adding, setAdding] = useState(false);
  // 조직에 만들려 했는데 GitHub 가 다른 계정에 만들었다: 연결하지 않았고, 어디에 생겼는지 알려 지우게 한다.
  const wrong = params.get("result") === "wrongowner" ? { wanted: params.get("wanted") ?? "", owner: params.get("owner") ?? "", app: params.get("app") ?? "" } : null;
  const result = RESULT[params.get("result") ?? ""];
  const data = q.data;
  const apps = data?.apps ?? [];
  const valid = APP_NAME.test(name) && (org === "" || ORG.test(org));
  const dismiss = () =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const k of ["result", "wanted", "owner", "app"]) next.delete(k);
        return next;
      },
      { replace: true },
    );
  const showForm = data?.available && (apps.length === 0 || adding);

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

      {wrong ? (
        <div role="alert" className="flex flex-wrap items-start gap-3 rounded-md border border-st-error bg-st-error-soft px-4 py-3 text-sm text-ink">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{`조직 ${wrong.wanted} 가 아니라 ${wrong.owner} 계정에 앱이 만들어져, 연결하지 않았습니다.`}</p>
            <p className="mt-1 text-ink-2">
              {`GitHub 는 그 조직의 앱을 만들 권한이 없으면 오류 없이 내 계정에 만듭니다. ${wrong.wanted} 의 소유자이거나 GitHub App 관리자여야 합니다. 방금 생긴 앱은 쓰이지 않으니 `}
              <a href={`https://github.com/settings/apps/${encodeURIComponent(wrong.app)}/advanced`} target="_blank" rel="noreferrer" className="font-semibold text-accent underline underline-offset-2">
                GitHub 에서 지우세요
              </a>
              .
            </p>
          </div>
          <button type="button" className={BUTTON} onClick={dismiss}>
            닫기
          </button>
        </div>
      ) : null}

      <section aria-label="GitHub 연결" className="rounded-lg border border-line bg-surface">
        <header className="border-b border-line px-5 py-3">
          <h3 className="text-base font-bold text-ink">GitHub 연결</h3>
          <p className="mt-0.5 text-sm text-ink-3">
            GitHub App 으로 잇습니다. 토큰을 붙여 넣지 않고, 앱을 설치한 저장소만 읽습니다 (커밋, PR, 이슈 읽기). 앱의 개인 키는 암호화해 저장하며 이 화면으로 나오지 않습니다.
          </p>
        </header>
        <Failure error={q.error ?? recheck.error} />
        {q.isPending ? (
          <div className="px-5 py-4">
            <SkeletonRows rows={2} height={56} />
          </div>
        ) : null}
        {data && !data.available ? (
          <p role="alert" className="px-5 py-4 text-sm text-ink-2">
            {data.reason}
          </p>
        ) : null}

        {apps.length > 0 ? (
          <>
            <ul aria-label="연결한 앱" className="divide-y divide-line">
              {apps.map((app) => (
                <AppCard key={app.id} app={app} wanted={data?.permissions ?? {}} />
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
              <button type="button" className={BUTTON} onClick={() => recheck.mutate()} disabled={recheck.isPending}>
                {recheck.isPending ? "확인 중…" : "설치 다시 확인"}
              </button>
              {data?.available && !adding ? (
                <button type="button" className={BUTTON} onClick={() => setAdding(true)}>
                  다른 계정·조직의 앱 더 연결
                </button>
              ) : null}
              <p className="min-w-0 flex-1 text-xs text-ink-3">앱은 만든 계정(또는 조직)의 저장소에만 설치할 수 있습니다. 다른 조직의 저장소를 보려면 그 조직의 앱을 하나 더 만듭니다.</p>
            </div>
          </>
        ) : null}

        {showForm ? (
          <form
            className={`flex flex-col gap-3 px-5 py-4 ${apps.length > 0 ? "border-t border-line" : ""}`}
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
              {apps.length > 0 ? (
                <button type="button" className={BUTTON} onClick={() => setAdding(false)}>
                  취소
                </button>
              ) : null}
            </div>
            {org !== "" && ORG.test(org) ? (
              <p data-testid="org-check" className="text-sm text-ink-2">
                {`GitHub 화면의 단추가 “Create GitHub App for ${org}” 인지 확인하고 누르세요. 다른 이름(내 계정)이 적혀 있으면 그 조직에 앱을 만들 권한이 없는 것이니 만들지 마세요.`}
              </p>
            ) : null}
            <Failure error={change.error} />
          </form>
        ) : null}
      </section>
    </div>
  );
}
