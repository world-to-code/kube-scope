import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api/client";
import { clustersQuery } from "../../api/queries";
import { CopyTextButton } from "../../components/CopyTextButton";
import { useCluster } from "../../lib/cluster";
import { connection } from "../../lib/clusterGlance";
import { switchCluster } from "../../lib/switchCluster";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { useNow } from "../../lib/clock";
import { BUTTON, Confirm, FIELD, Failure, PRIMARY } from "./parts";

const NAME = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

/** 다른 클러스터에 agent 를 설치하는 명령. 키는 명령줄(셸 기록)에 남지 않게 Secret 으로 따로 넣는다. */
function installCommand(id: string): string {
  return [
    "# 그 클러스터의 kubectl 문맥에서",
    "kubectl create namespace kubescope",
    "read -rs KEY   # 위의 키를 붙여 넣는다",
    'kubectl -n kubescope create secret generic kubescope-agent-key --from-literal=api-key="$KEY"',
    "helm install kubescope-agent oci://ghcr.io/world-to-code/kube-scope/charts/kubescope-agent -n kubescope \\",
    `  --set clusterId=${id} --set backend.address=<수집 주소>:443`,
  ].join("\n");
}

/** 최고 관리자: 다른 클러스터를 등록하고 agent 키를 받는다. 지우면 그 agent 는 더 보낼 수 없다. */
export function Clusters() {
  const q = useQuery(clustersQuery());
  const cluster = useCluster();
  const change = useChange();
  const [name, setName] = useState("");
  const [made, setMade] = useState<{ id: string; key: string } | null>(null);
  const now = useNow();
  const valid = NAME.test(name);
  const items = q.data?.items ?? [];
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="클러스터 목록" className="rounded-lg border border-line bg-surface">
        <header className="border-b border-line px-5 py-3">
          <h3 className="text-base font-bold text-ink">클러스터</h3>
          <p className="mt-0.5 text-sm text-ink-3">
            다른 클러스터에 agent 만 설치하면 이 화면에서 함께 봅니다. 지금은 최고 관리자만 다른 클러스터를 볼 수 있고, 지금 값·바꾸기·터미널은 이 클러스터에서만 됩니다.
          </p>
        </header>
        <Failure error={q.error} />
        <ul className="divide-y divide-line">
          {items.map((c) => {
            const seen = parseTime(c.lastSeen);
            const createdAt = parseTime(c.createdAt);
            const viewing = c.local ? cluster === "" : cluster === c.id;
            const link = connection(c, now);
            const tone = link.live ? "bg-st-healthy" : seen === null ? "border border-ink-3" : "bg-st-degraded";
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 font-bold break-all text-ink">
                    <span role="img" aria-label={link.live ? "연결됨" : seen === null ? "연결 안 됨" : "끊김"} className={`size-2 shrink-0 rounded-full ${tone}`} />
                    {c.id}
                    {c.local ? <span className="text-xs font-semibold text-ink-3">이 KubeScope 가 설치된 클러스터</span> : null}
                  </p>
                  {c.local ? null : (
                    <p className="pl-4 text-sm text-ink-3">
                      {seen === null ? "아직 연결한 적 없음" : <span title={formatFull(seen)} className={link.live ? "" : "font-semibold text-st-degraded"}>{link.live ? `연결됨 · 마지막 수신 ${formatRelative(seen, now)}` : `끊김 · 마지막 수신 ${formatRelative(seen, now)}`}</span>}
                      {createdAt !== null ? ` · ${c.createdBy ?? ""} 등록 ${formatFull(createdAt).slice(0, 10)}` : ""}
                    </p>
                  )}
                </div>
                {viewing ? (
                  <span className="inline-flex h-8 items-center rounded-full bg-accent-soft px-3 text-xs font-bold text-accent">보는 중</span>
                ) : (
                  <button type="button" className={BUTTON} onClick={() => switchCluster(c.local ? "" : c.id)}>
                    보기
                  </button>
                )}
                {c.local ? null : (
                  <Confirm
                    label="지우기"
                    name={c.id}
                    warning="키를 지웁니다. 그 클러스터의 agent 는 1분 안에 끊기고 더 보낼 수 없습니다. 받은 기록은 보존 기간 동안 남습니다."
                    run={async () => {
                      await api.accessChange("DELETE", `/clusters/${encodeURIComponent(c.id)}`);
                      if (made && made.id === c.id) setMade(null);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-label="클러스터 등록" className="rounded-lg border border-line bg-surface px-5 py-4">
        <h3 className="text-base font-bold text-ink">다른 클러스터 등록</h3>
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            change.mutate(async () => {
              setMade(await api.createCluster(name));
              setName("");
            });
          }}
        >
          <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-sm text-ink-2">
            이름 (소문자, 숫자, -. 40자까지. 기록에 남는 이름이라 바꿀 수 없습니다)
            <input value={name} onChange={(e) => setName(e.target.value.trim())} placeholder="예: prod-east" className={FIELD} aria-invalid={name !== "" && !valid} />
          </label>
          <button type="submit" disabled={!valid || change.isPending} className={PRIMARY}>
            등록하고 키 받기
          </button>
        </form>
        <Failure error={change.error} />
        {made ? (
          <div role="status" className="mt-4 flex flex-col gap-3 rounded-md border border-st-degraded bg-st-degraded-soft p-4">
            <p className="text-sm font-bold text-ink">{`${made.id} 의 agent 키입니다. 이 화면을 떠나면 다시 볼 수 없습니다.`}</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 rounded bg-surface px-2 py-1.5 font-mono text-sm break-all text-ink">{made.key}</code>
              <CopyTextButton text={made.key} label="키 복사" />
            </div>
            <p className="text-sm text-ink-2">
              그 클러스터에 agent 를 설치합니다. agent 는 backend 의 수집 주소(gRPC, TLS)에 닿아야 합니다. 차트의 ingest 노출 설정을 README 에서 확인하세요.
            </p>
            <pre className="overflow-x-auto rounded bg-surface p-3 font-mono text-xs text-ink">{installCommand(made.id)}</pre>
            <div className="flex gap-2">
              <CopyTextButton text={installCommand(made.id)} label="명령 복사" />
              <button type="button" className={BUTTON} onClick={() => setMade(null)}>
                키를 옮겨 두었습니다
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
