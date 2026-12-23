import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { channelsQuery, meQuery } from "../api/queries";
import { useTheme, type ThemePref } from "../lib/theme";
import { ChatDockButton } from "../features/channels/ChatDock";
import { AccessIcon, BellIcon, BotIcon, GearIcon, HashIcon, InboxIcon, MonitorIcon, MoonIcon, SunIcon, UserIcon } from "./icons";

const THEME_NEXT: Record<ThemePref, ThemePref> = { system: "light", light: "dark", dark: "system" };
const THEME_LABEL: Record<ThemePref, string> = { system: "시스템 설정", light: "밝은 테마", dark: "어두운 테마" };
const ICON_BUTTON =
  "relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface text-ink-2 hover:bg-raised hover:text-ink aria-expanded:bg-raised aria-expanded:text-ink";

/** 단추를 누르면 아래로 펼쳐지는 작은 창. 바깥을 누르거나 Esc, 링크를 누르면 닫힌다. */
function Popover({ label, button, badge, children }: { label: string; button: ReactNode; badge?: ReactNode; children: (close: () => void) => ReactNode }) {
  // 연 곳의 주소를 기억한다: 다른 화면으로 가면 저절로 닫힌다.
  const location = useLocation();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === location.pathname;
  const setOpen = (v: boolean) => setOpenAt(v ? location.pathname : null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && e.target instanceof Node && !box.current.contains(e.target)) setOpenAt(null);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenAt(null);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" aria-label={label} title={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={ICON_BUTTON}>
        {button}
        {badge}
      </button>
      {open ? (
        <div id={id} role="dialog" aria-label={label} className="pop-in absolute top-full right-0 z-40 mt-2 origin-top-right w-[300px] max-w-[calc(100vw-24px)] overflow-hidden rounded-lg border border-line bg-surface shadow-lg">
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}

/** 새 글: 채널과 질문방의 안 읽은 글, 발생 중인 알림을 한곳에서. */
function Inbox() {
  const channels = useQuery(channelsQuery());
  const items = channels.data?.items ?? [];
  const waiting = items.filter((c) => c.unread > 0 || c.firing > 0).sort((a, b) => b.firing - a.firing || b.unread - a.unread);
  const unread = items.reduce((n, c) => n + c.unread, 0);
  const firing = items.some((c) => c.firing > 0);
  const label = unread > 0 ? `새 글 ${unread}개${firing ? ", 발생 중인 알림 있음" : ""}` : "새 글";
  return (
    <Popover
      label={label}
      button={<BellIcon width={17} height={17} />}
      badge={
        unread > 0 ? (
          <span aria-hidden className={`tnum absolute -top-1.5 -right-1.5 min-w-[18px] rounded-full px-1 text-center text-2xs leading-[18px] font-bold text-white ${firing ? "bg-st-error" : "bg-accent"}`}>
            {unread > 99 ? "99+" : unread}
          </span>
        ) : firing ? (
          <span aria-hidden className="absolute top-1 right-1 h-2 w-2 rounded-full bg-st-error ring-2 ring-surface" />
        ) : null
      }
    >
      {() => (
        <>
          <p className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">새 글</p>
          {waiting.length === 0 ? (
            <p className="px-4 py-5 text-sm text-ink-3">{channels.isPending ? "불러오는 중…" : "새 글이 없습니다."}</p>
          ) : (
            <ul className="max-h-[360px] overflow-y-auto py-1">
              {waiting.map((c) => {
                const Icon = c.room ? BotIcon : c.id === "unsorted" ? InboxIcon : HashIcon;
                return (
                  <li key={c.id}>
                    <Link to={`/channels/${encodeURIComponent(c.id)}`} className="flex items-center gap-2.5 px-4 py-2 hover:bg-raised">
                      <Icon width={15} height={15} className="shrink-0 text-ink-3" />
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{c.name}</span>
                      {c.firing > 0 ? <span className="shrink-0 rounded-full bg-st-error-soft px-2 py-px text-xs font-bold text-st-error">{`발생 중 ${c.firing}`}</span> : null}
                      {c.unread > 0 ? <span className="shrink-0 rounded-full bg-accent-soft px-2 py-px text-xs font-bold text-accent">{`새 글 ${c.unread}`}</span> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          <Link to="/channels" className="block border-t border-line px-4 py-2.5 text-sm font-bold text-accent hover:bg-raised">
            모든 채널 보기
          </Link>
        </>
      )}
    </Popover>
  );
}

function Account({ name }: { name: string }) {
  const [failed, setFailed] = useState(false);
  const item = "flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm text-ink hover:bg-raised";
  return (
    <Popover label={`계정: ${name}`} button={<UserIcon width={17} height={17} />}>
      {() => (
        <>
          <p className="border-b border-line px-4 py-2.5">
            <span className="block text-xs text-ink-3">로그인한 사용자</span>
            <span className="block truncate text-sm font-bold text-ink">{name}</span>
          </p>
          <div className="py-1">
            <Link to="/access" className={item}>
              <AccessIcon width={15} height={15} className="shrink-0 text-ink-3" />
              권한
            </Link>
            <Link to="/settings" className={item}>
              <GearIcon width={15} height={15} className="shrink-0 text-ink-3" />
              설정
            </Link>
          </div>
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              api.logout().then(
                () => window.location.assign("/"),
                () => setFailed(true),
              );
            }}
            className={`${item} border-t border-line py-2.5`}
          >
            로그아웃
          </button>
          {failed ? (
            <p role="alert" className="px-4 pb-2.5 text-sm font-semibold text-st-error">
              로그아웃하지 못했습니다.
            </p>
          ) : null}
        </>
      )}
    </Popover>
  );
}

/** 상단 오른쪽 끝의 빠른 단추: 새 글, 테마, 설정, 계정. */
export function TopActions() {
  const { pref, setPref } = useTheme();
  const me = useQuery(meQuery());
  const location = useLocation();
  const ThemeIcon = pref === "system" ? MonitorIcon : pref === "light" ? SunIcon : MoonIcon;
  const user = me.data?.user;
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-l border-line pl-3">
      {user ? <ChatDockButton className={ICON_BUTTON} /> : null}
      {user ? <Inbox /> : null}
      <button
        type="button"
        onClick={() => setPref(THEME_NEXT[pref])}
        aria-label={`테마: ${THEME_LABEL[pref]}. 눌러서 ${THEME_LABEL[THEME_NEXT[pref]]}(으)로 바꾸기`}
        title={`테마: ${THEME_LABEL[pref]}`}
        className={ICON_BUTTON}
      >
        <ThemeIcon width={17} height={17} />
      </button>
      <Link to="/settings" aria-label="설정" title="설정" aria-current={location.pathname === "/settings" ? "page" : undefined} className={`${ICON_BUTTON} aria-[current=page]:border-accent aria-[current=page]:text-accent`}>
        <GearIcon width={17} height={17} />
      </Link>
      {user ? <Account name={user.name} /> : null}
    </div>
  );
}
