import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ApiError, api } from "../../api/client";
import { accessDirectoryQuery, channelsQuery } from "../../api/queries";
import type { Channel, ChannelMatcher, ChannelRoute } from "../../api/types";
import { CenterDialog, DialogActions } from "../../components/CenterDialog";
import { BotIcon, ShieldIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { useChange } from "../../lib/useChange";
import { alertScopeText, channelRights } from "../../lib/access";
import { EditorSheet } from "../access/EditorSheet";
import { pill } from "../access/form";
import { BUTTON, DANGER, FIELD, Failure, PRIMARY, Row, SheetFooter } from "../access/parts";

import { ChannelChat } from "./ChannelChat";
import { ChannelSettings } from "./ChannelSettings";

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
  if (channel) return <ChannelView key={channel.id} channel={channel} />;
  return (
    <div className="h-full overflow-y-auto">
      <div className="flex flex-col gap-4 p-4 sm:p-6">
        {id ? <EmptyState title="찾을 수 없는 채널입니다" hint="지워졌거나 볼 권한이 없습니다." action={<Link to="/channels" className={BUTTON}>채널 목록</Link>} /> : <ChannelList channels={list.data.items} />}
      </div>
    </div>
  );
}

function ChannelList({ channels: all }: { channels: Channel[] }) {
  const directory = useQuery({ ...accessDirectoryQuery(), retry: false });
  const units = (directory.data?.units ?? []).filter((u) => u.can.includes("channel.manage"));
  const channels = all.filter((c) => !c.room);
  const rooms = all.filter((c) => c.room);
  const [creating, setCreating] = useState(false);
  // 조건을 볼 수 있는 채널이 하나도 없으면 그 칸을 두지 않는다
  const routed = channels.some((c) => c.routes !== null);
  const grid = routed ? LIST_GRID : LIST_GRID_PLAIN;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 text-sm text-ink-2">Alertmanager 와 챗봇의 알림이 모이는 곳입니다. 관리자가 채널마다 어떤 알림을 받을지 라벨 조건으로 정합니다.</p>
        {units.length > 0 ? (
          <button type="button" onClick={() => setCreating(true)} className={PRIMARY}>
            채널 만들기
          </button>
        ) : null}
      </div>
      {channels.length === 0 ? (
        <EmptyState title="볼 수 있는 채널이 없습니다" hint={units.length > 0 ? "아래에서 채널을 만드세요." : "채널을 볼 권한(채널 보기)을 관리자에게 요청하세요."} />
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          <div aria-hidden className={`${grid} hidden border-b border-line bg-raised px-5 py-2 text-xs font-semibold text-ink-3 md:grid`}>
            <span>채널</span>
            {routed ? <span>받는 것</span> : null}
            <span>발생 중</span>
            <span>새 글</span>
          </div>
          <ul className="flex flex-col divide-y divide-line">
            {channels.map((c) => (
              <li key={c.id}>
                <Link to={`/channels/${encodeURIComponent(c.id)}`} className={`${grid} grid items-center gap-y-1.5 px-5 py-3 hover:bg-raised`}>
                  <span className="min-w-0">
                    <span className="block font-bold break-all text-ink">{c.name}</span>
                    {c.description ? <span className="block text-sm text-ink-3">{c.description}</span> : null}
                  </span>
                  {routed ? <RouteChips routes={c.routes} /> : null}
                  <span className="text-sm">{c.firing > 0 ? <span className="tnum rounded-full bg-st-error-soft px-2 py-px font-bold text-st-error">{`발생 중 ${c.firing}`}</span> : <span className="text-ink-3 max-md:hidden">—</span>}</span>
                  <span className="text-sm">{c.unread > 0 ? <span className="tnum rounded-full bg-accent-soft px-2 py-px font-bold text-accent">{`새 글 ${c.unread}`}</span> : <span className="text-ink-3 max-md:hidden">새 글 없음</span>}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {rooms.length > 0 ? (
        <section aria-labelledby="rooms-title" className="flex flex-col gap-2">
          <div>
            <h2 id="rooms-title" className="text-base font-bold text-ink">
              내 질문방
            </h2>
            <p className="text-sm text-ink-2">리소스를 보다가 챗봇에게 물으면 그 리소스의 그래프마다 저절로 생깁니다. 나만 보고, 챗봇은 내 권한으로 그 네임스페이스 안에서만 조회합니다.</p>
          </div>
          <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface">
            {rooms.map((c) => (
              <li key={c.id}>
                <Link to={`/channels/${encodeURIComponent(c.id)}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-raised">
                  <span className="flex min-w-0 items-center gap-2">
                    <BotIcon width={16} height={16} className="shrink-0 text-accent" />
                    <span className="font-bold break-all text-ink">{c.name}</span>
                    <span className="text-sm text-ink-3">{c.room?.namespace}</span>
                  </span>
                  {c.unread > 0 ? <span className="rounded-full bg-accent-soft px-2 py-px text-sm font-bold text-accent">{`새 글 ${c.unread}`}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {units.length > 0 && creating ? (
        <EditorSheet title="채널 만들기" size="md" onClose={() => setCreating(false)}>
          <CreateChannel units={units} onClose={() => setCreating(false)} />
        </EditorSheet>
      ) : null}
    </>
  );
}

/** 질문방의 머리: 무엇에 대한 방인지, 챗봇이 어디까지 보는지, 지우기. */
function RoomHeader({ channel }: { channel: Channel }) {
  const room = channel.room;
  const change = useChange();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  if (!room) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
      <div className="min-w-0">
        <p className="text-xs text-ink-3">
          <Link to="/channels" className="hover:underline">
            채널
          </Link>
          {" · 나만 보는 질문방"}
        </p>
        <h1 className="flex items-center gap-2 text-lg leading-tight font-bold break-all text-ink">
          <BotIcon width={18} height={18} className="shrink-0 text-accent" />
          {channel.name}
        </h1>
        <p className="mt-1.5 inline-flex flex-wrap items-center gap-x-1.5 rounded-md bg-raised px-2.5 py-1 text-sm text-ink-2">
          <ShieldIcon width={14} height={14} className="shrink-0 text-ink-3" />
          <strong className="text-ink">나만 봅니다</strong>
          {` · 챗봇은 내 권한으로 ${room.namespace} 네임스페이스 안에서만 조회합니다 · `}
          <Link to={`/explore?namespace=${encodeURIComponent(room.namespace)}&uid=${encodeURIComponent(room.uid)}`} className="font-bold text-accent hover:underline">
            {`${room.kind} ${room.namespace}/${room.name} 보기`}
          </Link>
        </p>
      </div>
      <button
        type="button"
        disabled={change.isPending}
        onClick={() => setAsking(true)}
        className="h-8 rounded-md border border-line-strong px-3 text-sm text-ink-2 hover:border-st-error hover:text-st-error"
      >
        질문방 지우기
      </button>
      {asking ? (
        <CenterDialog label="질문방 지우기" title={`질문방 ${channel.name} 지우기`} onClose={() => setAsking(false)}>
          <p className="text-sm text-ink-2">이 방의 질문과 답을 모두 지웁니다. 되돌릴 수 없고, 감사 기록은 남습니다.</p>
          <Failure error={change.error} />
          <DialogActions>
            <button
              type="button"
              disabled={change.isPending}
              onClick={() =>
                change.mutate(async () => {
                  await api.deleteChannel(channel.id);
                  await client.invalidateQueries({ queryKey: ["channels"] });
                  void navigate("/channels");
                })
              }
              className={DANGER}
            >
              {change.isPending ? "지우는 중" : "지우기"}
            </button>
            <button type="button" onClick={() => setAsking(false)} className={BUTTON}>
              취소
            </button>
          </DialogActions>
        </CenterDialog>
      ) : null}
      <Failure error={change.error} />
    </div>
  );
}

const LIST_GRID = "grid-cols-1 gap-x-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_96px_96px]";
const LIST_GRID_PLAIN = "grid-cols-1 gap-x-4 md:grid-cols-[minmax(0,1fr)_96px_96px]";
const SOURCE_SHORT: Record<string, string> = { any: "모든 알림", alertmanager: "Alertmanager", chatops: "챗봇", siem: "보안 관제" };

/** 채널이 받는 것: 조건마다 칩. 관리할 수 없으면 조건을 받지 못해 비워 둔다. 조건이 없으면 글이 들어올 길이 없다. */
function RouteChips({ routes }: { routes: Channel["routes"] }) {
  if (routes === null) return <span className="text-xs text-ink-3">볼 수 없음</span>;
  if (routes.length === 0)
    return <span className="inline-flex w-fit rounded-full bg-st-degraded-soft px-2 py-px text-xs font-bold text-st-degraded">글이 들어올 길이 없음</span>;
  return (
    <span className="flex min-w-0 flex-wrap gap-1">
      {routes.map((r, i) => (
        <span key={i} className="inline-flex max-w-full items-center gap-1 truncate rounded-full border border-line px-2 py-px text-xs text-ink-2">
          <span className="font-semibold text-ink">{SOURCE_SHORT[r.source] ?? r.source}</span>
          {r.matchers.map((m) => `${m.label}${m.op}${m.value}`).join(", ")}
        </span>
      ))}
    </span>
  );
}

function CreateChannel({ units, onClose }: { units: { id: string; name: string }[]; onClose: () => void }) {
  const [unit, setUnit] = useState(units[0]?.id ?? "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [source, setSource] = useState<ChannelRoute["source"]>("any");
  const [label, setLabel] = useState("namespace");
  const [op, setOp] = useState<ChannelMatcher["op"]>("=");
  const [value, setValue] = useState("");
  const change = useChange();
  const client = useQueryClient();
  const navigate = useNavigate();
  return (
    <form
      aria-label="채널 만들기"
      className="flex min-h-full flex-col px-4 pt-2 sm:px-6"
      onSubmit={(e) => {
        e.preventDefault();
        change.mutate(async () => {
          const made = await api.createChannel({ unit, name: name.trim(), description: description.trim() });
          // 첫 조건까지 받았으면 바로 저장한다 (조건이 없는 연결은 서버가 받지 않는다)
          if (label.trim() && value.trim())
            await api.updateChannel(made.id, { name: name.trim(), description: description.trim(), routes: [{ source, matchers: [{ label: label.trim(), op, value: value.trim() }] }] });
          await client.invalidateQueries({ queryKey: ["channels"] });
          void navigate(`/channels/${encodeURIComponent(made.id)}?tab=settings&view=hooks`);
        });
      }}
    >
      <Row title="이름과 설명" hint="채널 목록과 왼쪽 메뉴에 이 이름으로 보입니다.">
        <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
          이름
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="예: demo 알림" className={FIELD} autoFocus />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-ink-2">
          설명 (선택)
          <input value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} placeholder="예: shop 팀의 배포와 장애 알림" className={FIELD} />
        </label>
      </Row>
      <Row title="관리 영역" hint="이 영역에서 채널 권한을 받은 사람이 채널을 보고 고칩니다.">
        <label className="flex max-w-xs flex-col gap-1 text-xs font-semibold text-ink-2">
          <span className="sr-only">관리 영역</span>
          <select aria-label="관리 영역" value={unit} onChange={(e) => setUnit(e.target.value)} className={FIELD}>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
      </Row>
      <Row title="받을 것" hint="첫 조건 하나만 여기서 정하고, 나머지는 만든 뒤 설정에서 더합니다.">
        <div role="radiogroup" aria-label="받을 것" className="flex flex-wrap gap-1.5">
          {(
            [
              ["any", "모든 알림"],
              ["alertmanager", "Alertmanager 만"],
              ["chatops", "챗봇 글만"],
              ["siem", "보안 관제만"],
            ] as const
          ).map(([k, text]) => (
            <button key={k} type="button" role="radio" aria-checked={source === k} onClick={() => setSource(k)} className={pill(source === k)}>
              {text}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-[minmax(0,9rem)_4.5rem_minmax(0,1fr)] items-center gap-2" aria-label="첫 조건">
          <input aria-label="라벨" value={label} maxLength={100} onChange={(e) => setLabel(e.target.value)} className={`${FIELD} font-mono`} />
          <select aria-label="비교" value={op} onChange={(e) => setOp(e.target.value as ChannelMatcher["op"])} className={`${FIELD} font-mono`}>
            {(["=", "!=", "=~", "!~"] as const).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
          <input aria-label="값" value={value} maxLength={200} onChange={(e) => setValue(e.target.value)} placeholder="예: shop" className={`${FIELD} font-mono`} />
        </div>
        <p className="text-xs text-ink-3">{value.trim() ? `${label.trim() || "라벨"} ${op} ${value.trim()} 인 알림을 받습니다.` : "값을 비우면 조건 없이 만들고, 설정에서 정합니다."}</p>
      </Row>
      <SheetFooter note={change.error ? <Failure error={change.error} /> : <span className="text-xs text-ink-3">만든 뒤 받는 토큰 자리로 갑니다.</span>}>
        <button type="button" onClick={onClose} className={BUTTON}>
          취소
        </button>
        <button type="submit" disabled={!name.trim() || !unit || change.isPending} className={PRIMARY}>
          만들기
        </button>
      </SheetFooter>
    </form>
  );
}

function ChannelView({ channel }: { channel: Channel }) {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "settings" && channelRights(channel).any ? "settings" : "log";
  return (
    <div className="flex h-full flex-col">
      <header className="shrink-0 border-b border-line bg-surface">
        {channel.room ? <RoomHeader channel={channel} /> : (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-baseline gap-x-3 text-lg leading-tight font-bold break-all text-ink">
              {channel.name}
              {channel.description ? <span className="text-sm font-normal text-ink-2">{channel.description}</span> : null}
            </h1>
            {channel.alerts && channel.alerts.length > 0 ? (
              <p className="mt-0.5 text-xs text-ink-3">{`받은 권한에 맞는 알림만 보입니다: ${channel.alerts.map(alertScopeText).join(" / ")}`}</p>
            ) : null}
          </div>
          {channelRights(channel).any ? (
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
        )}
      </header>
      {tab === "settings" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-4 p-4 sm:p-6">
            <ChannelSettings channel={channel} />
          </div>
        </div>
      ) : (
        <ChannelChat key={channel.id} channel={channel} target={Number(params.get("message")) || 0} />
      )}
    </div>
  );
}
