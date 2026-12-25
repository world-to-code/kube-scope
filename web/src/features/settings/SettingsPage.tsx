import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { meQuery, metaQuery } from "../../api/queries";
import { PasswordForm } from "../auth/LocalAuth";
import { Toggle } from "../../components/States";
import { loadDismissed } from "../../lib/dismissed";
import { DEFAULT_REFRESH, REFRESH_OPTIONS, isRefreshKey, setRefresh, useRefreshSetting } from "../../lib/refresh";
import { OLD_REPLICA_SETS } from "../../lib/oldReplicaSets";
import { clearStored, storedKeys, useStoredFlag } from "../../lib/storage";
import { useTheme, type ThemePref } from "../../lib/theme";
import { formatFull, parseTime } from "../../lib/time";

const THEMES: ReadonlyArray<{ key: ThemePref; label: string }> = [
  { key: "system", label: "시스템 설정 따르기" },
  { key: "light", label: "밝게" },
  { key: "dark", label: "어둡게" },
];

interface ResetItem {
  id: string;
  title: string;
  hint: string;
  prefixes: readonly string[];
}

const RESETS: readonly ResetItem[] = [
  { id: "replay", title: "재연 화면 배치", hint: "옮기거나 크기를 바꾼 패널, 요약과 범례를 펼친 상태", prefixes: ["kubescope.replay."] },
  { id: "panels", title: "패널 너비와 메뉴", hint: "목록과 상세 패널의 너비, 왼쪽 메뉴를 접은 상태, 대화 창", prefixes: ["kubescope.panel.", "kubescope.rail.", "kubescope.dock."] },
  { id: "folds", title: "접고 펼친 상태", hint: "리소스 목록의 종류별 묶음, 상세 패널의 묶음과 숨긴 항목, 로그를 원문으로 보는지", prefixes: ["kubescope.list.", "kubescope.detail.", "kubescope.logs."] },
  { id: "timebar", title: "시점 이동 막대", hint: "막대와 목록을 펼친 상태, 생성·삭제 표시", prefixes: ["kubescope.timebar.", "kubescope.moments."] },
  { id: "dismissed", title: "숨긴 알림", hint: "개요의 '지나간 경고' 에서 숨긴 항목을 다시 보이게 합니다. 기록 자체는 지워진 적이 없습니다", prefixes: ["kubescope.overview.dismissed."] },
];

/** 왼쪽 목록의 항목. 카드 제목과 같은 순서 */
const SECTIONS = [
  { id: "account", title: "계정" },
  { id: "screen", title: "화면" },
  { id: "layout", title: "저장된 배치" },
  { id: "connection", title: "연결 정보" },
] as const;
const sectionId = (title: string) => SECTIONS.find((x) => x.title === title)?.id;

function Card({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section id={sectionId(title) ? `settings-${sectionId(title)}` : undefined} className="scroll-mt-4 rounded-lg border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
        <h2 className="text-lg font-bold text-ink">{title}</h2>
        {action}
      </div>
      <div className="divide-y divide-line">{children}</div>
    </section>
  );
}

/** 설정 한 줄. 고르는 것은 늘 오른쪽 끝에 맞추고, changed 면 그 앞에 "바꿈 · 날짜" 와 되돌리기 */
function Row({ title, hint, children, changed, onReset }: { title: string; hint?: string; children?: ReactNode; changed?: boolean; onReset?: () => void }) {
  const at = changed ? changedAt(title) : null;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3.5">
      <div className="min-w-[220px] flex-1">
        <p className="text-base font-semibold text-ink">{title}</p>
        {hint ? <p className="mt-0.5 text-sm text-ink-3">{hint}</p> : null}
      </div>
      {onReset && changed ? (
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-xs font-semibold text-ink-2">{at ? `바꿈 · ${at}` : "바꿈"}</span>
          <button type="button" onClick={onReset} aria-label={`${title} 되돌리기`} className={BUTTON}>
            되돌리기
          </button>
        </div>
      ) : null}
      {children ? <div className="shrink-0">{children}</div> : onReset && !changed ? <span className="shrink-0 text-sm text-ink-3">바꾼 것 없음</span> : null}
    </div>
  );
}

/** 이 화면에서 바꾼 날을 기억한다 (다른 화면에서 바꾼 배치·접힘은 날짜를 모른다). "모두 되돌리기" 가 함께 지운다 */
const AT_PREFIX = "kubescope.settings.at.";
function markChanged(title: string) {
  try {
    const d = new Date();
    localStorage.setItem(AT_PREFIX + title, `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
  } catch {
    // 무시
  }
}
function changedAt(title: string): string | null {
  try {
    return localStorage.getItem(AT_PREFIX + title);
  } catch {
    return null;
  }
}
function forget(title: string) {
  try {
    localStorage.removeItem(AT_PREFIX + title);
  } catch {
    // 무시
  }
}

const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:cursor-default disabled:opacity-50";

function resetCount(item: ResetItem): number {
  return item.id === "dismissed" ? Object.keys(loadDismissed()).length : storedKeys(item.prefixes).length;
}

function Account() {
  const me = useQuery(meQuery());
  const [failed, setFailed] = useState(false);
  const [password, setPassword] = useState<"" | "open" | "done">("");
  const user = me.data?.user;
  if (!user) return null;
  const expires = parseTime(user.expiresAt);
  const logout = async () => {
    setFailed(false);
    try {
      await api.logout();
      // 화면에 남아 있는 데이터까지 비우려고 페이지를 새로 연다.
      window.location.assign(import.meta.env.BASE_URL);
    } catch {
      setFailed(true);
    }
  };
  return (
    <Card title="계정">
      <Row title={user.name} hint={expires === null ? undefined : `${formatFull(expires)}까지 로그인이 유지됩니다.`}>
        <button type="button" onClick={() => void logout()} className={BUTTON}>
          로그아웃
        </button>
      </Row>
      {failed ? (
        <p role="alert" className="px-5 py-3 text-sm font-semibold text-st-error">
          로그아웃하지 못했습니다. 아직 로그인된 상태입니다.
        </p>
      ) : null}
      {me.data?.method !== "local" ? null : password === "open" ? (
        <PasswordForm login={user.name} onDone={() => setPassword("done")} onCancel={() => setPassword("")} />
      ) : (
        <Row title="비밀번호" hint={password === "done" ? "비밀번호를 바꿨습니다. 다른 브라우저에서는 모두 로그아웃됐습니다." : undefined}>
          <button type="button" onClick={() => setPassword("open")} className={BUTTON}>
            비밀번호 바꾸기
          </button>
        </Row>
      )}
    </Card>
  );
}

/** 이 사이트 자체의 설정. 계정 말고는 모두 이 브라우저에만 저장하고 클러스터는 건드리지 않는다. */
export default function SettingsPage() {
  const { pref, setPref } = useTheme();
  const refresh = useRefreshSetting();
  const [byNode, setByNode] = useStoredFlag("kubescope.graph.byNode", true);
  const [showOld, setShowOld] = useStoredFlag(OLD_REPLICA_SETS, false);
  const [allMoments, setAllMoments] = useStoredFlag("kubescope.moments.all", false);
  const meta = useQuery(metaQuery(null));
  const [confirming, setConfirming] = useState(false);
  // 왼쪽 목록: 화면에 있는 칸만, 지금 보는 칸은 표시한다
  const scroller = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<string[]>(SECTIONS.map((x) => x.id));
  const [active, setActive] = useState("");
  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const find = () => SECTIONS.map((x) => document.getElementById(`settings-${x.id}`)).filter((e): e is HTMLElement => e !== null);
    const pick = () => {
      const els = find();
      setShown(els.map((e) => e.id.replace("settings-", "")));
      const top = root.getBoundingClientRect().top;
      // 위에서 1/3 안에 머리가 들어온 마지막 칸. 맨 아래까지 내렸으면 마지막 칸
      const atEnd = root.scrollTop + root.clientHeight >= root.scrollHeight - 4;
      const passed = els.filter((e) => e.getBoundingClientRect().top - top <= root.clientHeight / 3);
      const cur = atEnd ? els.at(-1) : (passed.at(-1) ?? els[0]);
      setActive(cur ? cur.id.replace("settings-", "") : "");
    };
    pick();
    root.addEventListener("scroll", pick, { passive: true });
    // 계정 칸은 불러온 뒤에 생긴다: 내용의 높이가 바뀌면 다시 본다
    const grow = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(pick);
    if (root.firstElementChild) grow?.observe(root.firstElementChild);
    return () => {
      root.removeEventListener("scroll", pick);
      grow?.disconnect();
    };
  }, []);
  const [message, setMessage] = useState("");
  const newest = parseTime(meta.data?.newest);

  const reset = (item: ResetItem) => {
    clearStored(item.prefixes);
    setMessage(`${item.title}: 기본값으로 되돌렸습니다.`);
  };
  // 바꾸면 날을 적고, 되돌리면 지운다
  const change = <T,>(title: string, set: (v: T) => void) => (v: T) => {
    set(v);
    markChanged(title);
  };
  const undo = (title: string, run: () => void) => () => {
    run();
    forget(title);
    setMessage(`${title}: 기본값으로 되돌렸습니다.`);
  };
  const resetAll = () => {
    clearStored(["kubescope."]);
    setPref("system");
    setRefresh(DEFAULT_REFRESH);
    setConfirming(false);
    setMessage("모든 설정을 기본값으로 되돌렸습니다.");
  };

  return (
    <div ref={scroller} className="h-full overflow-y-auto">
      <div className="grid max-w-[1100px] gap-6 p-6 lg:grid-cols-[180px_minmax(0,1fr)]">
        {/* 왼쪽 목록: 계정 · 화면 · 저장된 배치 · 연결 정보 */}
        <nav aria-label="설정 목록" className="hidden lg:block">
          <ul className="sticky top-0 flex flex-col gap-0.5">
            {SECTIONS.filter((x) => shown.includes(x.id)).map((x) => (
              <li key={x.id}>
                <a
                  href={`#settings-${x.id}`}
                  aria-current={active === x.id ? "location" : undefined}
                  className={`flex h-9 items-center rounded-md px-3 text-sm font-semibold ${active === x.id ? "bg-raised text-ink" : "text-ink-2 hover:bg-raised hover:text-ink"}`}
                >
                  {x.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      <div className="flex min-w-0 flex-col gap-5">
        <p className="text-sm text-ink-2">계정 말고 여기서 바꾼 것은 이 브라우저에만 저장됩니다. 클러스터나 다른 사람의 화면에는 영향이 없습니다.</p>

        <Account />
        <Card
          title="화면"
          action={
            confirming ? (
              <span className="flex items-center gap-2">
                <span className="text-sm text-ink-2">테마와 자동 갱신까지 처음 상태로</span>
                <button type="button" onClick={resetAll} className={`${BUTTON} hover:border-st-error hover:text-st-error`}>
                  모두 되돌리기
                </button>
                <button type="button" onClick={() => setConfirming(false)} className={BUTTON}>
                  취소
                </button>
              </span>
            ) : (
              <button type="button" onClick={() => setConfirming(true)} className={BUTTON}>
                모두 기본값으로…
              </button>
            )
          }
        >
          <Row title="테마" changed={pref !== "system"} onReset={undo("테마", () => setPref("system"))}>
            <div role="radiogroup" aria-label="테마" className="flex overflow-hidden rounded-md border border-line-strong">
              {THEMES.map((t) => (
                <label key={t.key} className="cursor-pointer border-r border-line-strong last:border-r-0">
                  <input type="radio" name="theme" className="peer sr-only" checked={pref === t.key} onChange={() => change("테마", setPref)(t.key)} />
                  <span className="inline-flex h-9 items-center px-3 text-sm font-semibold text-ink-2 peer-checked:bg-ink peer-checked:text-surface peer-focus-visible:outline-2 peer-focus-visible:outline-offset-[-3px] peer-focus-visible:outline-accent hover:bg-raised">
                    {t.label}
                  </span>
                </label>
              ))}
            </div>
          </Row>
          <Row title="자동 갱신" hint="지금(LIVE)을 볼 때 새로 불러오는 주기입니다. 과거 시점은 바뀌지 않습니다." changed={refresh !== DEFAULT_REFRESH} onReset={undo("자동 갱신", () => setRefresh(DEFAULT_REFRESH))}>
            <select
              value={refresh}
              aria-label="자동 갱신 주기"
              onChange={(e) => {
                if (isRefreshKey(e.target.value)) change("자동 갱신", setRefresh)(e.target.value);
              }}
              className="h-9 min-w-[120px] rounded-md border border-line-strong bg-surface px-2.5 text-sm font-semibold text-ink hover:border-ink-3"
            >
              {REFRESH_OPTIONS.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.ms === null ? o.label : `${o.label}마다`}
                </option>
              ))}
            </select>
          </Row>
          <Row title="그래프에서 네임스페이스와 Node 를 상자로 그리기" hint="끄면 리소스 사이의 관계만으로 배치합니다." changed={!byNode} onReset={undo("그래프에서 네임스페이스와 Node 를 상자로 그리기", () => setByNode(true))}>
            <Toggle checked={byNode} onChange={change("그래프에서 네임스페이스와 Node 를 상자로 그리기", setByNode)}>
              <span className="sr-only">상자로 그리기</span>
            </Toggle>
          </Row>
          <Row title="이전 버전의 ReplicaSet 보기" hint="지난 배포가 남긴, Pod 이 없는 ReplicaSet 입니다. 그래프, 목록, 표, 상세에 함께 적용됩니다. 문제가 있으면 꺼도 보입니다." changed={showOld} onReset={undo("이전 버전의 ReplicaSet 보기", () => setShowOld(false))}>
            <Toggle checked={showOld} onChange={change("이전 버전의 ReplicaSet 보기", setShowOld)}>
              <span className="sr-only">이전 버전도 보기</span>
            </Toggle>
          </Row>
          <Row title="과거 시점 목록에 생성과 삭제도 넣기" hint="끄면 경고, 나빠짐, 회복만 보여 줍니다." changed={allMoments} onReset={undo("과거 시점 목록에 생성과 삭제도 넣기", () => setAllMoments(false))}>
            <Toggle checked={allMoments} onChange={change("과거 시점 목록에 생성과 삭제도 넣기", setAllMoments)}>
              <span className="sr-only">생성·삭제도 보기</span>
            </Toggle>
          </Row>
        </Card>

        <Card title="저장된 배치">
          {RESETS.map((item) => {
            const n = resetCount(item);
            return <Row key={item.id} title={item.id === "dismissed" && n > 0 ? `${item.title} ${n}개` : item.title} hint={item.hint} changed={n > 0} onReset={() => reset(item)} />;
          })}
        </Card>

        <p role="status" className="min-h-5 text-sm font-semibold text-st-healthy">
          {message}
        </p>

        <Card title="연결 정보">
          <Row title="클러스터">
            <span className="text-sm font-semibold text-ink">{meta.data?.clusterId ?? (meta.isError ? "백엔드에 연결하지 못했습니다" : "불러오는 중")}</span>
          </Row>
          <Row title="마지막으로 변화를 받은 시각">
            <span className="tnum text-sm text-ink">{newest === null ? "—" : formatFull(newest)}</span>
          </Row>
          <Row title="수집하는 종류" hint={meta.data?.kinds.join(", ")}>
            <span className="tnum text-sm text-ink">{meta.data ? `${meta.data.kinds.length}종` : "—"}</span>
          </Row>
        </Card>
      </div>
      </div>
    </div>
  );
}
