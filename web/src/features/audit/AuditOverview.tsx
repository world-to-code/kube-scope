import { Fragment, useState } from "react";
import { Link } from "react-router";
import type {
  AccessDirectory,
  AccessMe,
  AuditSummary,
} from "../../api/types";
import { SummaryCards, type SummaryItem } from "../../components/SummaryCards";
import { actionText } from "../../lib/access";
import { useNow } from "../../lib/clock";
import { formatFull, parseTime } from "../../lib/time";
import { Details } from "../access/AuditLog";
import { Outcome, When, Who } from "./parts";

const TH = "px-3 py-2 text-left text-xs font-bold whitespace-nowrap text-ink-2";
const TD = "px-3 py-2 align-top";

export type KindInfo = { key: string; label: string; type?: string };

const pad = (n: number) => String(n).padStart(2, "0");

/** 시간 칸 막대: 회색이 전체, 붉은 아랫부분이 거부. 칸 이름은 시(1시간 칸)나 월-일(하루 칸) */
function Bars({ s }: { s: AuditSummary }) {
  const now = useNow();
  const from = parseTime(s.from) ?? now;
  const step = s.bucketSeconds * 1000;
  const n = Math.max(1, Math.ceil((now - from) / step));
  const byStart = new Map(s.buckets.map((b) => [parseTime(b.at) ?? 0, b]));
  const cells = Array.from({ length: n }, (_, i) => {
    const at = from + i * step;
    return { at, b: byStart.get(at) ?? { total: 0, denied: 0 } };
  });
  const max = Math.max(1, ...cells.map((c) => c.b.total));
  const label = (ms: number) => {
    const d = new Date(ms);
    return s.bucketSeconds >= 86400 ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : `${pad(d.getHours())}시`;
  };
  const every = Math.max(1, Math.ceil(cells.length / 8));
  return (
    <figure aria-label="시간별 기록" className="flex flex-col gap-1.5">
      <div className="flex h-28 items-end gap-[3px]">
        {cells.map(({ at, b }) => (
          <div
            key={at}
            title={`${formatFull(at).slice(0, 16)} · 기록 ${b.total}${b.denied ? ` · 거부 ${b.denied}` : ""}`}
            className={`flex h-full min-w-0 flex-1 flex-col-reverse ${b.total === 0 ? "border-b-2 border-line" : ""}`}
          >
            {b.denied > 0 ? <span className="shrink-0 bg-st-error" style={{ height: `${(b.denied / max) * 100}%` }} /> : null}
            {b.total - b.denied > 0 ? (
              <span className="shrink-0 rounded-t-sm bg-ink-3/45" style={{ height: `${((b.total - b.denied) / max) * 100}%` }} />
            ) : null}
          </div>
        ))}
      </div>
      <div className="flex gap-[3px] text-[11px] text-ink-3">
        {cells.map(({ at }, i) => (
          <span key={at} className="tnum min-w-0 flex-1 overflow-visible whitespace-nowrap">
            {i % every === 0 ? label(at) : ""}
          </span>
        ))}
      </div>
      <figcaption className="flex gap-3 text-xs text-ink-2">
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-ink-3/45" />기록</span>
        <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-st-error" />거부</span>
      </figcaption>
    </figure>
  );
}

function Panel({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col rounded-lg border border-line bg-surface">
      <header className="flex flex-wrap items-baseline gap-x-2 border-b border-line px-4 py-2.5">
        <h2 className="font-bold">{title}</h2>
        {hint ? <span className="text-xs text-ink-3">{hint}</span> : null}
      </header>
      {children}
    </section>
  );
}

/** 감사 기록의 첫 화면: 기간 안의 수, 시간별 막대, 종류별·사람별 수, 눈여겨볼 기록. */
export function AuditOverview({
  s,
  kinds,
  me,
  directory,
  periodLabel,
}: {
  s: AuditSummary;
  kinds: readonly KindInfo[];
  me: AccessMe;
  directory: AccessDirectory;
  periodLabel: string;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const count = (type: string) => s.types.find((t) => t.key === type);
  const access = count("access");
  const terminal = count("terminal");
  const cards: SummaryItem[] = [
    { label: "기록", value: String(s.total), detail: `${periodLabel} · ${s.people}명` },
    {
      label: "거부",
      value: String(s.denied),
      detail: s.total > 0 ? `기록의 ${Math.round((s.denied / s.total) * 100)}%` : "없음",
      tone: s.denied > 0 ? "degraded" : undefined,
    },
    {
      label: "권한 변경",
      value: String(access?.total ?? 0),
      detail: access?.denied ? `거부 ${access.denied}` : "권한·사용자·그룹·규칙",
      to: { search: "?kind=access" },
    },
    {
      label: "터미널",
      value: String(terminal?.total ?? 0),
      detail: "열고 닫음, 친 명령, 보낸 요청",
      to: { search: "?kind=terminal" },
    },
  ];
  const typed = kinds.filter((k) => k.type);
  const maxType = Math.max(1, ...typed.map((k) => count(k.type ?? "")?.total ?? 0));

  return (
    <div className="flex flex-col gap-4">
      <SummaryCards label="감사 기록 요약" items={cards} />

      <Panel title="시간별" hint={s.bucketSeconds >= 86400 ? "하루 칸" : "1시간 칸"}>
        <div className="px-4 py-3">
          {s.total === 0 ? <p className="text-sm text-ink-2">이 기간에 남은 기록이 없습니다.</p> : <Bars s={s} />}
        </div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="종류별" hint="누르면 그 종류의 표로 갑니다">
          <ul className="flex flex-col py-1">
            {typed.map((k) => {
              const c = count(k.type ?? "");
              const total = c?.total ?? 0;
              return (
                <li key={k.key}>
                  <Link
                    to={{ search: `?kind=${k.key}` }}
                    className="grid grid-cols-[110px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-1.5 text-sm hover:bg-raised"
                  >
                    <span className="font-semibold text-ink">{k.label}</span>
                    <span className="h-1.5 overflow-hidden rounded-full bg-raised">
                      <span className="block h-full rounded-full bg-ink-3/60" style={{ width: `${(total / maxType) * 100}%` }} />
                    </span>
                    <span className="tnum text-right whitespace-nowrap">
                      {total}
                      {c?.denied ? <span className="ml-1.5 text-xs text-st-error">{`거부 ${c.denied}`}</span> : null}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Panel>

        <Panel title="많이 남긴 사람" hint="챗봇이 질문으로 부른 것은 빼고 셉니다">
          {s.actors.length === 0 ? (
            <p className="px-4 py-3 text-sm text-ink-2">없음</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-raised">
                <tr>
                  <th scope="col" className={TH}>사람</th>
                  <th scope="col" className={`${TH} text-right`}>기록</th>
                  <th scope="col" className={`${TH} text-right`}>거부</th>
                  <th scope="col" className={TH}>마지막</th>
                </tr>
              </thead>
              <tbody>
                {s.actors.map((a) => {
                  const last = parseTime(a.last);
                  return (
                    <tr key={a.id} className="border-t border-line first:border-t-0 hover:bg-raised">
                      <td className={TD}>
                        <Link to={{ search: `?kind=all&actor=${encodeURIComponent(a.id)}` }} className="font-semibold text-ink hover:underline">
                          {a.name || a.id}
                        </Link>
                        {a.login && a.login !== a.name ? <span className="ml-1.5 text-xs text-ink-3">{a.login}</span> : null}
                      </td>
                      <td className={`${TD} tnum text-right`}>{a.total}</td>
                      <td className={`${TD} tnum text-right ${a.denied ? "font-semibold text-st-error" : "text-ink-3"}`}>{a.denied}</td>
                      <td className={`${TD} tnum whitespace-nowrap text-ink-2`}>{last === null ? "" : formatFull(last).slice(5, 16)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Panel>
      </div>

      <Panel title="눈여겨볼 기록" hint="거부된 것, 권한·최고 관리자·노드 셸·지우기·보안 관제 규칙을 바꾼 것 (최근 12건)">
        {s.notable.length === 0 ? (
          <p className="px-4 py-3 text-sm text-ink-2">이 기간에는 없습니다.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="phone-stack w-full min-w-[720px] text-sm">
              <thead className="border-b border-line bg-raised">
                <tr>
                  <th scope="col" className={`${TH} w-8`}><span className="sr-only">펼치기</span></th>
                  <th scope="col" className={TH}>시각</th>
                  <th scope="col" className={TH}>사람</th>
                  <th scope="col" className={TH}>한 일</th>
                  <th scope="col" className={TH}>대상</th>
                  <th scope="col" className={TH}>결과</th>
                </tr>
              </thead>
              <tbody>
                {s.notable.map((e) => {
                  const shown = open === e.seq;
                  const toggle = () => setOpen(shown ? null : e.seq);
                  return (
                    <Fragment key={e.seq}>
                      <tr className="cursor-pointer border-t border-line first:border-t-0 hover:bg-raised" onClick={toggle}>
                        <td className={`${TD} stack-toggle`}>
                          <button
                            type="button"
                            aria-expanded={shown}
                            aria-label={shown ? "자세히 닫기" : "자세히 보기"}
                            onClick={(ev) => (ev.stopPropagation(), toggle())}
                            className="text-ink-2"
                          >
                            <span aria-hidden className={`inline-block transition-transform ${shown ? "rotate-90" : ""}`}>›</span>
                          </button>
                        </td>
                        <td className={TD}><When at={e.at} /></td>
                        <td className={TD}><Who e={e} /></td>
                        <td className={`${TD} stack-main`}>{actionText(e.action, me.catalog)}</td>
                        <td data-label="대상" className={`${TD} break-all`}>{e.target || "—"}</td>
                        <td className={TD}><Outcome e={e} /></td>
                      </tr>
                      {shown ? (
                        <tr>
                          <td colSpan={6} className="p-0">
                            <Details e={e} me={me} directory={directory} onNarrow={() => {}} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
