import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ApiError, api } from "../../api/client";
import { accessDirectoryQuery, channelMessagesQuery, channelsQuery } from "../../api/queries";
import type { Channel, ChannelMessage, ChannelRoute } from "../../api/types";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { useNow } from "../../lib/clock";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { useChange } from "../../lib/useChange";
import { BUTTON, FIELD, Failure, PRIMARY } from "../access/parts";

/** 공용 입력 칸에서 w-full 을 뺀 것. 둘 다 두면 w-full 이 이긴다. */
const sized = (w: string) => FIELD.replace("w-full", w);
import { ChannelSettings } from "./ChannelSettings";
import { Conversations } from "./Conversations";

/** 채널 화면. /channels 는 목록과 만들기, /channels/:id 는 기록과 설정. */
export default function ChannelsPage() {
  const { id } = useParams();
  const list = useQuery(channelsQuery());
  if (list.isPending) return <SkeletonRows rows={6} />;
  if (list.error) {
    if (list.error instanceof ApiError && list.error.status === 404) return <EmptyState title="채널을 쓸 수 없습니다" hint="로그인을 켠 설치에서만 채널이 있습니다." />;
    return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  }
  const channel = id ? list.data.items.find((c) => c.id === id) : undefined;
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1100px] flex-col gap-5 p-4 sm:p-6">
        {id ? channel ? <ChannelView key={channel.id} channel={channel} /> : <EmptyState title="찾을 수 없는 채널입니다" hint="지워졌거나 볼 권한이 없습니다." action={<Link to="/channels" className={BUTTON}>채널 목록</Link>} /> : <ChannelList channels={list.data.items} />}
      </div>
    </div>
  );
}

function ChannelList({ channels }: { channels: Channel[] }) {
  const directory = useQuery({ ...accessDirectoryQuery(), retry: false });
  const units = (directory.data?.units ?? []).filter((u) => u.can.includes("channel.manage"));
  return (
    <>
      <div>
        <h1 className="text-xl font-bold text-ink">채널</h1>
        <p className="mt-1 text-sm text-ink-2">Alertmanager 와 챗봇의 알림이 모이는 곳입니다. 관리자가 채널마다 어떤 알림을 받을지 라벨 조건으로 정합니다.</p>
      </div>
      {channels.length === 0 ? (
        <EmptyState title="볼 수 있는 채널이 없습니다" hint={units.length > 0 ? "아래에서 채널을 만드세요." : "채널을 볼 권한(채널 보기)을 관리자에게 요청하세요."} />
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
          {channels.map((c) => (
            <li key={c.id}>
              <Link to={`/channels/${encodeURIComponent(c.id)}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-raised">
                <span className="min-w-0">
                  <span className="block font-bold break-all text-ink">{c.name}</span>
                  {c.description ? <span className="block text-sm text-ink-3">{c.description}</span> : null}
                </span>
                <span className="flex items-center gap-2 text-sm">
                  {c.firing > 0 ? <span className="rounded-full bg-st-error-soft px-2 py-px font-bold text-st-error">{`발생 중 ${c.firing}`}</span> : null}
                  {c.unread > 0 ? <span className="rounded-full bg-accent-soft px-2 py-px font-bold text-accent">{`새 글 ${c.unread}`}</span> : <span className="text-ink-3">새 글 없음</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {units.length > 0 ? <CreateChannel units={units} /> : null}
    </>
  );
}

function CreateChannel({ units }: { units: { id: string; name: string }[] }) {
  const [unit, setUnit] = useState(units[0]?.id ?? "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const change = useChange();
  const client = useQueryClient();
  const navigate = useNavigate();
  return (
    <section className="rounded-lg border border-line bg-surface">
      <h2 className="border-b border-line px-5 py-3 text-base font-bold text-ink">채널 만들기</h2>
      <form
        className="flex flex-wrap items-end gap-3 px-5 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate(async () => {
            const made = await api.createChannel({ unit, name: name.trim(), description: description.trim() });
            await client.invalidateQueries({ queryKey: ["channels"] });
            void navigate(`/channels/${encodeURIComponent(made.id)}?tab=settings`);
          });
        }}
      >
        <label className="flex flex-col gap-1 text-sm text-ink-2">
          관리 영역 (이 영역의 채널 권한으로 봅니다)
          <select value={unit} onChange={(e) => setUnit(e.target.value)} className={FIELD}>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-sm text-ink-2">
          이름
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="예: demo 알림" className={FIELD} />
        </label>
        <label className="flex min-w-[240px] flex-[2] flex-col gap-1 text-sm text-ink-2">
          설명 (선택)
          <input value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} placeholder="무엇을 받는 채널인지" className={FIELD} />
        </label>
        <button type="submit" disabled={!name.trim() || !unit || change.isPending} className={PRIMARY}>
          만들기
        </button>
      </form>
      <div className="px-5 pb-4">
        <Failure error={change.error} />
      </div>
    </section>
  );
}

function ChannelView({ channel }: { channel: Channel }) {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "settings" && channel.canManage ? "settings" : "log";
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-ink-3">
            <Link to="/channels" className="hover:underline">
              채널
            </Link>
          </p>
          <h1 className="text-xl font-bold break-all text-ink">{channel.name}</h1>
          {channel.description ? <p className="mt-1 text-sm text-ink-2">{channel.description}</p> : null}
        </div>
        {channel.canManage ? (
          <div className="flex rounded-md border border-line-strong p-0.5" role="group" aria-label="채널 보기">
            {(
              [
                ["log", "기록"],
                ["settings", "설정"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={tab === k}
                onClick={() => setParams(k === "log" ? {} : { tab: k }, { replace: true })}
                className={`h-8 rounded px-3 text-sm font-bold ${tab === k ? "bg-ink text-surface" : "text-ink-2 hover:bg-raised"}`}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      {tab === "settings" ? <ChannelSettings channel={channel} /> : <ChannelLog channel={channel} />}
    </>
  );
}

function ChannelLog({ channel }: { channel: Channel }) {
  const now = useNow();
  const client = useQueryClient();
  const firing = useQuery(channelMessagesQuery(channel.id, true));
  const recent = useQuery(channelMessagesQuery(channel.id));
  const [older, setOlder] = useState<ChannelMessage[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const latest = recent.data?.items[0]?.id ?? 0;
  // 기타 알림에서는 알림을 채널로 보낼 수 있다: 관리하는 채널 목록
  const all = useQuery(channelsQuery());
  const targets = channel.id === "unsorted" ? (all.data?.items ?? []).filter((c) => c.canManage && c.id !== "unsorted" && c.routes !== null) : [];

  // 본 것까지 읽음으로 적는다 (앞으로만 간다)
  useEffect(() => {
    if (latest > 0 && channel.unread > 0) {
      void api.channelRead(channel.id, latest).then(() => client.invalidateQueries({ queryKey: ["channels"], exact: true }));
    }
  }, [latest, channel.id, channel.unread, client]);

  const loaded = useMemo(() => {
    const seen = new Set<number>();
    return [...(recent.data?.items ?? []), ...older].filter((m) => !seen.has(m.id) && seen.add(m.id));
  }, [recent.data, older]);
  // 발생 중인 알림은 위에, 질문과 답은 "챗봇에게 묻기" 에 따로 보이므로 기록에서는 뺀다
  const items = loaded.filter((m) => !(m.kind === "alert" && m.status === "firing") && m.kind !== "question" && m.kind !== "answer");
  const cursor = next ?? recent.data?.next ?? 0;

  if (recent.isPending) return <SkeletonRows rows={6} />;
  if (recent.error) return <ErrorState error={recent.error} onRetry={() => void recent.refetch()} />;
  const active = (firing.data?.items ?? []).filter((m) => m.kind === "alert" && m.status === "firing");
  return (
    <>
      <section className="rounded-lg border border-line bg-surface" aria-labelledby="firing-title">
        <h2 id="firing-title" className="border-b border-line px-5 py-3 text-base font-bold text-ink">{`발생 중인 알림 ${active.length}개`}</h2>
        {active.length === 0 ? (
          <p className="px-5 py-4 text-sm text-ink-3">지금 발생 중인 알림이 없습니다.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {active.map((m) => (
              <MessageRow key={m.id} m={m} now={now} targets={targets} />
            ))}
          </ul>
        )}
      </section>
      <Conversations channel={channel} items={loaded} now={now} />
      <section className="rounded-lg border border-line bg-surface" aria-labelledby="log-title">
        <h2 id="log-title" className="border-b border-line px-5 py-3 text-base font-bold text-ink">
          지난 기록
        </h2>
        {items.length === 0 ? (
          <p className="px-5 py-4 text-sm text-ink-3">
            {active.length > 0 ? "해소된 알림이나 챗봇 글이 아직 없습니다." : `아직 들어온 글이 없습니다.${channel.canManage && channel.id !== "unsorted" ? " 설정에서 연결 조건이나 받는 토큰을 정하세요." : ""}`}
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {items.map((m) => (
              <MessageRow key={m.id} m={m} now={now} targets={targets} />
            ))}
          </ul>
        )}
        {cursor > 0 ? (
          <div className="border-t border-line px-5 py-3">
            <button
              type="button"
              disabled={loading}
              className={BUTTON}
              onClick={() => {
                setLoading(true);
                void api
                  .channelMessages(channel.id, cursor, false)
                  .then((page) => {
                    setOlder((v) => [...v, ...page.items]);
                    setNext(page.next);
                  })
                  .finally(() => setLoading(false));
              }}
            >
              더 보기
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}

const KIND_TEXT: Record<string, string> = { alert: "알림", bot: "챗봇", question: "질문", answer: "답" };
const SEVERITY_TEXT: Record<string, string> = { info: "정보", none: "정보", low: "낮음", error: "오류", page: "긴급" };

function badge(m: ChannelMessage): { text: string; cls: string } {
  if (m.kind !== "alert") return { text: KIND_TEXT[m.kind] ?? m.kind, cls: "bg-accent-soft text-accent" };
  if (m.status === "resolved") return { text: "해소됨", cls: "bg-st-healthy-soft text-st-healthy" };
  if (m.severity === "critical") return { text: "심각", cls: "bg-st-error-soft text-st-error" };
  if (m.severity === "warning") return { text: "경고", cls: "bg-st-degraded-soft text-st-degraded" };
  return { text: SEVERITY_TEXT[m.severity ?? ""] ?? (m.severity || "발생 중"), cls: "bg-st-unknown-soft text-st-unknown" };
}

function MessageRow({ m, now, targets }: { m: ChannelMessage; now: number; targets: Channel[] }) {
  const [open, setOpen] = useState(false);
  const b = badge(m);
  const at = parseTime(m.kind === "alert" ? (m.startsAt ?? m.createdAt) : m.createdAt);
  const labels = Object.entries(m.labels ?? {}).sort(([a], [b2]) => a.localeCompare(b2));
  const ns = m.labels?.namespace;
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-left hover:bg-raised">
        <span className={`rounded-full px-2 py-px text-xs font-bold ${b.cls}`}>{b.text}</span>
        <span className="min-w-0 flex-1 font-semibold break-all text-ink">{m.title}</span>
        <span className="tnum text-sm text-ink-3" title={at === null ? "" : formatFull(at)}>
          {at === null ? "" : formatRelative(at, now)}
          {m.kind === "alert" && m.status === "resolved" && m.endsAt ? ` · 해소 ${formatRelative(parseTime(m.endsAt) ?? now, now)}` : ""}
        </span>
      </button>
      {open ? (
        <div className="flex flex-col gap-3 border-t border-line bg-raised px-5 py-3 text-sm">
          {m.body ? <p className="whitespace-pre-wrap text-ink">{m.body}</p> : null}
          {labels.length > 0 ? (
            <dl className="flex flex-wrap gap-1.5" aria-label="라벨">
              {labels.map(([k, v]) => (
                <div key={k} className="rounded border border-line bg-surface px-2 py-0.5 font-mono text-xs">
                  <dt className="inline text-ink-3">{k}=</dt>
                  <dd className="inline break-all text-ink">{v}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {m.links.map((l) => (
              <a key={l.url} href={l.url} target="_blank" rel="noreferrer noopener" className={BUTTON}>
                {l.label || "링크"}
              </a>
            ))}
            {ns ? (
              <Link to={`/resources/workloads?namespace=${encodeURIComponent(ns)}`} className={BUTTON}>
                {`${ns} 워크로드 보기`}
              </Link>
            ) : null}
          </div>
          {m.kind === "alert" ? (
            <p className="text-sm text-ink-2">
              {m.startsAt ? `시작 ${formatFull(parseTime(m.startsAt) ?? now)}` : ""}
              {m.status === "resolved" && m.endsAt ? ` · 해소 ${formatFull(parseTime(m.endsAt) ?? now)}` : m.status === "firing" ? " · 아직 해소되지 않음" : ""}
            </p>
          ) : null}
          {m.kind === "alert" && m.labels?.alertname && targets.length > 0 ? <RouteTo alertname={m.labels.alertname} targets={targets} /> : null}
          <p className="text-xs text-ink-3">{`${m.source === "alertmanager" ? "Alertmanager" : m.source === "chatops" ? "챗봇" : m.source} · 받은 때 ${formatFull(parseTime(m.createdAt) ?? now)}${m.updatedAt !== m.createdAt ? ` · 마지막 갱신 ${formatFull(parseTime(m.updatedAt) ?? now)}` : ""}`}</p>
        </div>
      ) : null}
    </li>
  );
}

/** 기타 알림에서: 이 알림 이름(alertname)을 고른 채널의 연결 조건에 더한다. 이미 받은 글은 옮기지 않는다. */
function RouteTo({ alertname, targets }: { alertname: string; targets: Channel[] }) {
  const [to, setTo] = useState(targets[0]?.id ?? "");
  const [done, setDone] = useState("");
  const change = useChange();
  const client = useQueryClient();
  const target = targets.find((c) => c.id === to);
  const has = (c: Channel) => (c.routes ?? []).some((r) => (r.source === "any" || r.source === "alertmanager") && r.matchers.length === 1 && r.matchers[0]?.label === "alertname" && r.matchers[0].op === "=" && r.matchers[0].value === alertname);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface p-2.5">
      <span className="text-sm text-ink-2">
        앞으로 <code className="font-mono text-xs">alertname={alertname}</code> 알림을
      </span>
      <select aria-label="보낼 채널" value={to} onChange={(e) => setTo(e.target.value)} className={`${sized("w-auto")}`}>
        {targets.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className={BUTTON}
        disabled={!target || has(target) || change.isPending}
        onClick={() => {
          if (!target) return;
          setDone("");
          change.mutate(async () => {
            const routes: ChannelRoute[] = [...(target.routes ?? []), { source: "any", matchers: [{ label: "alertname", op: "=", value: alertname }] }];
            await api.updateChannel(target.id, { name: target.name, description: target.description, routes });
            await client.invalidateQueries({ queryKey: ["channels"] });
            setDone(target.name);
          });
        }}
      >
        {target && has(target) ? "이미 이 채널로 갑니다" : "채널로 보내기"}
      </button>
      {done ? (
        <span role="status" className="text-sm text-st-healthy">{`${done} 채널의 연결 조건에 더했습니다. 새로 오는 알림부터 그 채널로 갑니다.`}</span>
      ) : null}
      <Failure error={change.error} />
    </div>
  );
}
