import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";
import { channelsQuery } from "../../api/queries";
import type { Channel } from "../../api/types";
import { ChatsIcon, CloseIcon, MaximizeIcon } from "../../components/icons";
import { ErrorState, SkeletonRows } from "../../components/States";
import { dockHiddenAt, useChatDock } from "../../lib/chatDock";
import { ChannelChat } from "./ChannelChat";

/** 채널 다음에 내 질문방. 왼쪽 메뉴와 같은 순서. */
const ordered = (items: Channel[]) => [...items.filter((c) => !c.room), ...items.filter((c) => c.room)];

/** 위 막대의 대화 단추. 볼 수 있는 채널이 없거나 채널 화면이면 숨긴다. */
export function ChatDockButton({ className }: { className: string }) {
  const dock = useChatDock();
  const location = useLocation();
  const channels = useQuery(channelsQuery());
  const items = channels.data?.items ?? [];
  if (items.length === 0 || dockHiddenAt(location.pathname)) return null;
  const label = dock.open ? "대화 창 닫기" : "대화 창 열기";
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={dock.open} onClick={() => (dock.open ? dock.close() : dock.show())} className={`${className} aria-pressed:border-accent aria-pressed:text-accent`}>
      <ChatsIcon width={17} height={17} />
    </button>
  );
}

/** 대화 창 본체: 채널 고르기, 전체 화면, 닫기와 채널 화면과 같은 대화. */
export function ChatDock() {
  const dock = useChatDock();
  const channels = useQuery(channelsQuery());
  const items = ordered(channels.data?.items ?? []);
  const channel = items.find((c) => c.id === dock.channel) ?? items[0];
  const icon = "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-raised hover:text-ink";
  return (
    <section aria-label="대화 창" className="flex h-full min-h-0 flex-col bg-bg">
      <header className="flex shrink-0 items-center gap-1.5 border-b border-line bg-surface px-3 py-2">
        <ChatsIcon width={16} height={16} className="shrink-0 text-ink-3" />
        <select
          aria-label="대화할 채널"
          value={channel?.id ?? ""}
          onChange={(e) => dock.pick(e.target.value)}
          disabled={items.length === 0}
          className="h-8 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-2 text-sm font-semibold text-ink hover:border-ink-3"
        >
          {items.map((c) => (
            <option key={c.id} value={c.id}>
              {`${c.room ? "질문방 · " : ""}${c.name}${c.unread > 0 ? ` (새 글 ${c.unread})` : ""}`}
            </option>
          ))}
        </select>
        {channel ? (
          <Link to={`/channels/${encodeURIComponent(channel.id)}`} aria-label="전체 화면으로 보기" title="전체 화면으로 보기" className={icon}>
            <MaximizeIcon width={16} height={16} />
          </Link>
        ) : null}
        <button type="button" onClick={dock.close} aria-label="대화 창 닫기" title="대화 창 닫기" className={icon}>
          <CloseIcon width={16} height={16} />
        </button>
      </header>
      {channel ? (
        <ChannelChat key={channel.id} channel={channel} />
      ) : channels.error ? (
        <div className="p-4">
          <ErrorState error={channels.error} onRetry={() => void channels.refetch()} />
        </div>
      ) : channels.isPending ? (
        <div className="p-4">
          <SkeletonRows rows={5} />
        </div>
      ) : (
        <p className="p-4 text-sm text-ink-3">볼 수 있는 채널이 없습니다.</p>
      )}
    </section>
  );
}
