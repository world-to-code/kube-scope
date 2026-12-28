import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { accessMeQuery, channelsQuery, meQuery } from "../api/queries";
import { useTheme, type ThemePref } from "../lib/theme";
import { RefreshSelect } from "./RefreshControl";
import { ChatDockButton } from "../features/channels/ChatDock";
import { AccessIcon, BellIcon, BotIcon, GearIcon, HashIcon, InboxIcon, MonitorIcon, MoonIcon, SunIcon } from "./icons";

const THEMES: readonly { key: ThemePref; label: string; Icon: typeof SunIcon }[] = [
  { key: "light", label: "밝게", Icon: SunIcon },
  { key: "dark", label: "어둡게", Icon: MoonIcon },
  { key: "system", label: "시스템", Icon: MonitorIcon },
];
const ICON_BUTTON =
  "relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-line-strong bg-surface text-ink-2 hover:bg-raised hover:text-ink aria-expanded:bg-raised aria-expanded:text-ink";

/** 단추를 누르면 아래로 펼쳐지는 작은 창. 바깥을 누르거나 Esc, 링크를 누르면 닫힌다. */
function Popover({ label, button, badge, round = false, children }: { label: string; button: ReactNode; badge?: ReactNode; round?: boolean; children: (close: () => void) => ReactNode }) {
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
      <button type="button" aria-label={label} title={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={round ? "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full hover:bg-raised aria-expanded:bg-raised" : ICON_BUTTON}>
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

function ThemeChoice() {
  const { pref, setPref } = useTheme();
  return (
    <div role="radiogroup" aria-label="테마" className="grid grid-cols-3 overflow-hidden rounded-md border border-line-strong">
      {THEMES.map((t) => (
        <button key={t.key} type="button" role="radio" aria-checked={pref === t.key} onClick={() => setPref(t.key)} className="inline-flex h-8 items-center justify-center gap-1 border-r border-line-strong text-xs font-semibold text-ink-2 last:border-r-0 hover:bg-raised aria-checked:bg-primary aria-checked:text-primary-ink">
          <t.Icon width={13} height={13} aria-hidden />
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** 계정 메뉴: 내 권한, 설정, 테마, 자동 갱신, 로그아웃 */
function Account({ name }: { name: string }) {
  const [failed, setFailed] = useState(false);
  const access = useQuery({ ...accessMeQuery(), retry: false });
  const role = access.data?.root ? "최고 관리자" : access.data ? "사용자" : "";
  const item = "flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm text-ink hover:bg-raised";
  const initial = [...name.trim()][0] ?? "?";
  return (
    <Popover
      label={`계정: ${name}`}
      button={
        <span aria-hidden className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-accent text-sm font-bold text-surface">
          {initial}
        </span>
      }
      round
    >
      {() => (
        <>
          <div className="flex items-center gap-3 border-b border-line px-4 py-3">
            <span aria-hidden className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-base font-bold text-surface">
              {initial}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-bold text-ink">{name}</span>
              {role ? <span className="block text-xs text-ink-3">{role}</span> : null}
            </span>
          </div>
          <div className="py-1">
            <Link to="/access?view=mine" className={item}>
              <AccessIcon width={15} height={15} className="shrink-0 text-ink-3" />
              내 권한
            </Link>
            <Link to="/settings" className={item}>
              <GearIcon width={15} height={15} className="shrink-0 text-ink-3" />
              설정
            </Link>
          </div>
          <div className="flex flex-col gap-2 border-t border-line px-4 py-3">
            <span className="text-xs font-semibold text-ink-3">테마</span>
            <ThemeChoice />
            <label className="mt-1 flex items-center justify-between gap-3 text-sm text-ink-2">
              자동 갱신
              <RefreshSelect />
            </label>
          </div>
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              api.logout().then(
                () => window.location.assign(import.meta.env.BASE_URL),
                () => setFailed(true),
              );
            }}
            className={`${item} border-t border-line py-2.5 font-semibold text-st-error`}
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

/** 나에게 온 것: 대화, 새 글, 계정. 로그인 전에는 설정으로 가는 단추만 (테마·자동 갱신은 설정 화면에) */
export function TopActions() {
  const me = useQuery(meQuery());
  const location = useLocation();
  const user = me.data?.user;
  return (
    <div className="flex shrink-0 items-center gap-1.5 border-l border-line pl-3">
      {user ? <ChatDockButton className={ICON_BUTTON} /> : null}
      {user ? <Inbox /> : null}
      {user ? (
        <Account name={user.name} />
      ) : (
        <Link to="/settings" aria-label="설정" title="설정" aria-current={location.pathname === "/settings" ? "page" : undefined} className={`${ICON_BUTTON} aria-[current=page]:border-accent aria-[current=page]:text-accent`}>
          <GearIcon width={17} height={17} />
        </Link>
      )}
    </div>
  );
}
