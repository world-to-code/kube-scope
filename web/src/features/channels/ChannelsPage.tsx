import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ApiError, api } from "../../api/client";
import { accessDirectoryQuery, channelsQuery } from "../../api/queries";
import type { Channel } from "../../api/types";
import { BotIcon } from "../../components/icons";
import { EmptyState, ErrorState, SkeletonRows } from "../../components/States";
import { useChange } from "../../lib/useChange";
import { BUTTON, FIELD, Failure, PRIMARY } from "../access/parts";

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
      <div className="mx-auto flex max-w-[1100px] flex-col gap-5 p-4 sm:p-6">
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
      {units.length > 0 ? <CreateChannel units={units} /> : null}
    </>
  );
}

/** 질문방의 머리: 무엇에 대한 방인지, 챗봇이 어디까지 보는지, 지우기. */
function RoomHeader({ channel }: { channel: Channel }) {
  const room = channel.room;
  const change = useChange();
  const client = useQueryClient();
  const navigate = useNavigate();
  if (!room) return null;
  return (
    <div className="mx-auto flex max-w-[880px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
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
        <p className="text-sm text-ink-2">
          {`챗봇은 내 권한으로 ${room.namespace} 네임스페이스 안에서만 조회합니다. `}
          <Link to={`/explore?namespace=${encodeURIComponent(room.namespace)}&uid=${encodeURIComponent(room.uid)}`} className="font-bold text-accent hover:underline">
            {`${room.kind} ${room.namespace}/${room.name} 보기`}
          </Link>
        </p>
      </div>
      <button
        type="button"
        disabled={change.isPending}
        onClick={() => {
          if (!window.confirm(`질문방 '${channel.name}' 의 질문과 답을 모두 지웁니다. 감사 기록은 남습니다.`)) return;
          change.mutate(async () => {
            await api.deleteChannel(channel.id);
            await client.invalidateQueries({ queryKey: ["channels"] });
            void navigate("/channels");
          });
        }}
        className="h-8 rounded-md border border-line-strong px-3 text-sm text-ink-2 hover:border-st-error hover:text-st-error"
      >
        질문방 지우기
      </button>
      <Failure error={change.error} />
    </div>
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
    <div className="flex h-full flex-col">
      <header className="shrink-0 border-b border-line bg-surface">
        {channel.room ? <RoomHeader channel={channel} /> : (
        <div className="mx-auto flex max-w-[880px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <p className="text-xs text-ink-3">
              <Link to="/channels" className="hover:underline">
                채널
              </Link>
            </p>
            <h1 className="text-lg leading-tight font-bold break-all text-ink">{channel.name}</h1>
            {channel.description ? <p className="text-sm text-ink-2">{channel.description}</p> : null}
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
        )}
      </header>
      {tab === "settings" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-[1100px] flex-col gap-5 p-4 sm:p-6">
            <ChannelSettings channel={channel} />
          </div>
        </div>
      ) : (
        <ChannelChat channel={channel} target={Number(params.get("message")) || 0} />
      )}
    </div>
  );
}
