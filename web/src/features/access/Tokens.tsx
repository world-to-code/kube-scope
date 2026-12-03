import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { apiTokensQuery } from "../../api/queries";
import type { ApiToken } from "../../api/types";
import { CopyTextButton } from "../../components/CopyTextButton";
import { useChange } from "../../lib/useChange";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { BUTTON, Confirm, FIELD, Failure, PRIMARY } from "./parts";

const DAYS = [30, 90, 180, 365] as const;

/**
 * 사용자의 API 토큰. AI 에이전트 같은 프로그램이 MCP(/mcp)로 이 사용자의 권한만큼 읽는다.
 * 만들기는 본인이나 최고 관리자만 (토큰은 그 사람의 권한을 그대로 쓴다), 지우기는 사용 중지 권한이 있는 관리자도.
 */
export function Tokens({ user, name, canCreate, canRevoke, now }: { user: string; name: string; canCreate: boolean; canRevoke: boolean; now: number }) {
  const list = useQuery(apiTokensQuery(user));
  const change = useChange();
  const [label, setLabel] = useState("");
  const [days, setDays] = useState<number>(90);
  const [made, setMade] = useState<{ token: string; info: ApiToken } | null>(null);
  const items = list.data?.items ?? [];
  return (
    <section className="rounded-lg border border-line bg-surface" aria-labelledby="tokens-title">
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-2">
        <h3 id="tokens-title" className="text-base font-bold text-ink">{`API 토큰 ${items.length}개`}</h3>
      </div>
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-sm text-ink-2">
          AI 에이전트 같은 프로그램이 MCP 주소(<code className="font-mono text-xs">/mcp</code>)로 KubeScope 를 읽을 때 씁니다. {name}의 권한만큼만 읽고, 바꾸지는 못합니다. 부를 때마다 감사 기록에 남습니다.
        </p>
        {canCreate ? (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              change.mutate(async () => {
                setMade(await api.createApiToken(user, label.trim(), days));
                setLabel("");
              });
            }}
          >
            <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-sm text-ink-2">
              쓰는 곳
              <input value={label} maxLength={64} onChange={(e) => setLabel(e.target.value)} placeholder="예: kube-chatops 에이전트" className={FIELD} />
            </label>
            <label className="flex flex-col gap-1 text-sm text-ink-2">
              유효 기간
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} className={FIELD}>
                {DAYS.map((d) => (
                  <option key={d} value={d}>{`${d}일`}</option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={!label.trim() || change.isPending} className={PRIMARY}>
              토큰 만들기
            </button>
          </form>
        ) : null}
        <Failure error={change.error ?? list.error} />
        {made ? (
          <div role="status" className="flex flex-col gap-3 rounded-md border border-st-degraded bg-st-degraded-soft p-4">
            <p className="text-sm font-bold text-ink">{`"${made.info.name}" 토큰입니다. 이 화면을 떠나면 다시 볼 수 없습니다. 비밀 저장소(Vault 등)에 넣어 두세요.`}</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 rounded bg-surface px-2 py-1.5 font-mono text-sm break-all text-ink">{made.token}</code>
              <CopyTextButton text={made.token} label="토큰 복사" />
            </div>
            <p className="text-sm text-ink-2">
              프로그램은 요청 머리글에 <code className="font-mono text-xs">Authorization: Bearer 토큰</code> 을 넣어 MCP 주소로 보냅니다.
            </p>
            <div>
              <button type="button" className={BUTTON} onClick={() => setMade(null)}>
                토큰을 옮겨 두었습니다
              </button>
            </div>
          </div>
        ) : null}
        {items.length === 0 && list.isSuccess ? <p className="text-sm text-ink-3">만든 토큰이 없습니다.</p> : null}
        {items.length > 0 ? (
          <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
            {items.map((t) => {
              const expires = parseTime(t.expiresAt);
              const used = t.lastUsedAt ? parseTime(t.lastUsedAt) : null;
              const expired = expires !== null && expires <= now;
              return (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 font-semibold break-all text-ink">
                      {t.name}
                      {expired ? <span className="rounded-full bg-st-unknown-soft px-2 py-px text-xs font-bold text-st-unknown">만료됨</span> : null}
                    </p>
                    <p className="text-sm text-ink-3">
                      {`${expired ? "만료" : "만료 예정"} ${expires === null ? t.expiresAt : formatFull(expires)} · ${used === null ? "아직 쓰지 않음" : `마지막 사용 ${formatRelative(used, now)}`}`}
                    </p>
                  </div>
                  {canRevoke ? (
                    <Confirm label="지우기" name={`토큰 ${t.name}`} warning="이 토큰을 쓰는 프로그램은 바로 읽지 못하게 됩니다." run={() => api.accessChange("DELETE", `/tokens/${encodeURIComponent(t.id)}`)} />
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
