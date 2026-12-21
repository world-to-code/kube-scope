import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { fixPullQuery } from "../../api/queries";
import type { Fix, FixReport } from "../../api/types";
import { ChevronRightIcon } from "../../components/icons";
import { InlineText } from "../../components/InlineText";
import { formatFull, formatRelative, parseTime } from "../../lib/time";
import { outcomeOf, sourceLabel, uniqueChecks, windowText, type Tone } from "./fixFlow";

const DOT: Record<Tone, string> = {
  ok: "bg-st-healthy",
  bad: "bg-st-error",
  run: "bg-st-degraded animate-pulse",
  wait: "bg-line",
};
const WORD: Record<Tone, string> = { ok: "통과", bad: "실패", run: "도는 중", wait: "기다림" };

function Mark({ tone, label }: { tone: Tone; label?: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-ink-2">
      <span aria-hidden className={`size-2 rounded-full ${DOT[tone]}`} />
      {label ?? WORD[tone]}
    </span>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[4rem_1fr] sm:gap-4">
      <dt className="pt-0.5 text-sm font-semibold text-ink-3">{label}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </div>
  );
}

/** 결과 한 줄: 나아졌는지, 기다리는 중인지. 반영 전이면 null. */
function resultLine(fix: Fix): { tone: Tone; text: string; detail?: string } | null {
  const v = fix.report?.verify;
  const o = outcomeOf(fix, parseTime);
  if (!o) return null;
  if (o.verdict === "pending") return { tone: "run", text: "반영 뒤 나아졌는지 지켜보는 중" };
  const after = v?.after || o.line;
  const before = v?.before || fix.retro?.before;
  const detail = before && after ? `수정 전 ${before} → 반영 뒤 ${after}` : after;
  return o.verdict === "ok"
    ? { tone: "ok", text: "나아졌습니다", detail }
    : { tone: "bad", text: "나아지지 않았습니다", detail };
}

/** 한눈에: 원인, 고친 것, 영향, 결과. 아래 줄은 조사 · 검사 · 반영 확인이 어디까지 왔는지고, 누르면 그 내용으로 간다. */
export function FixSummary({ fix, onOpenChecks }: { fix: Fix; onOpenChecks: () => void }) {
  const result = resultLine(fix);
  return (
    <section aria-label="요약" className="rounded-lg border border-line bg-surface">
      <dl className="flex flex-col gap-3 px-5 py-4">
        {fix.hypothesis || fix.reason ? (
          <Row label="원인">
            {fix.hypothesis ? (
              <p className="text-base leading-relaxed font-semibold">
                <InlineText text={fix.hypothesis} />
              </p>
            ) : null}
            {fix.reason ? (
              <p className="text-sm leading-relaxed text-ink-2">
                <InlineText text={fix.reason} />
              </p>
            ) : null}
          </Row>
        ) : null}
        <Row label="고친 것">
          {fix.changes.length ? (
            <ul className="flex flex-col gap-1">
              {fix.changes.map((c) => (
                <li key={c} className="font-mono text-sm break-all">
                  {c}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-3">아직 정해지지 않았습니다.</p>
          )}
        </Row>
        {fix.impact.length ? (
          <Row label="영향">
            <ul className="flex flex-col gap-0.5 text-sm">
              {fix.impact.map((c) => (
                <li key={c}>
                  <InlineText text={c} />
                </li>
              ))}
            </ul>
          </Row>
        ) : null}
        {result ? (
          <Row label="결과">
            <p className="flex items-center gap-2 font-semibold">
              <Mark tone={result.tone} label="" />
              {result.text}
            </p>
            {result.detail ? <p className="tnum mt-0.5 text-sm text-ink-2">{result.detail}</p> : null}
          </Row>
        ) : null}
      </dl>
      <Progress fix={fix} onOpen={onOpenChecks} />
    </section>
  );
}

/** 조사 · 검사 · 반영 확인을 한 줄로 */
function Progress({ fix, onOpen }: { fix: Fix; onOpen: () => void }) {
  const c = useChecks(fix);
  const facts = fix.report?.evidence.length ?? 0;
  const posts = fix.investigation?.length ?? 0;
  const o = outcomeOf(fix, parseTime);
  const passed = (n: number, bad: number, run: number) => (bad ? `${n}개 중 ${bad}개 실패` : run ? `${n}개 중 ${run}개 도는 중` : `${n}개 통과`);
  const botText = c.bot.length ? `챗봇 ${passed(c.bot.length, c.botBad, c.botRun)}` : "";
  const ciText = c.ci.length ? `CI ${passed(c.ci.length, c.failed, c.running)}` : fix.pr && !c.pull.isPending && !c.p ? "CI 읽지 못함" : "";
  const items: { label: string; tone: Tone; text: string }[] = [
    { label: "조사", tone: facts || posts ? "ok" : "wait", text: facts ? `근거 ${facts}개` : posts ? `보고서 ${posts}개` : "기록 없음" },
    { label: "검사", tone: c.tone, text: [botText, ciText].filter(Boolean).join(" · ") || "아직" },
    {
      label: "반영 확인",
      tone: !o ? "wait" : o.verdict === "pending" ? "run" : o.verdict,
      text: !o ? "반영 전" : o.verdict === "pending" ? "지켜보는 중" : o.verdict === "ok" ? "나아짐" : "나아지지 않음",
    },
  ];
  return (
    <ul aria-label="조사와 검사 요약" className="grid border-t border-line max-sm:divide-y sm:grid-cols-3 sm:divide-x divide-line">
      {items.map((x) => (
        <li key={x.label}>
          <button type="button" onClick={onOpen} className="group flex h-full min-h-10 w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-raised">
            <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[x.tone]}`} />
            <span className="shrink-0 font-semibold text-ink-2">{x.label}</span>{" "}
            <span className={`min-w-0 flex-1 truncate ${x.tone === "bad" ? "font-semibold text-st-error" : "text-ink"}`}>{x.text}</span>
            <ChevronRightIcon width={13} height={13} className="shrink-0 text-ink-3 group-hover:text-ink" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function Step({ n, title, tone, children }: { n: number; title: string; tone: Tone; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface px-4 py-3">
      <header className="flex items-center gap-2">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-raised text-xs font-bold text-ink-2">{n}</span>
        <h3 className="min-w-0 flex-1 text-sm font-bold text-ink">{title}</h3>
        <Mark tone={tone} label={tone === "ok" ? "끝남" : tone === "bad" ? "문제" : tone === "run" ? "진행 중" : "아직"} />
      </header>
      {children}
    </section>
  );
}

/** ① 수정안을 만들기 전에 본 근거 */
function Before({ report, count, onOpenReport }: { report?: FixReport; count: number; onOpenReport: () => void }) {
  const facts = report?.evidence ?? [];
  return (
    <Step n={1} title="반영 전 조사" tone={facts.length || count ? "ok" : "wait"}>
      {facts.length ? (
        <ul className="flex flex-col gap-2">
          {facts.map((e, i) => (
            <li key={i} className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1.5 text-xs text-ink-3">
                <span className="rounded bg-raised px-1.5 py-px font-semibold text-ink-2" title={e.source}>
                  {sourceLabel(e.source)}
                </span>
                {e.at ? <span className="tnum">{e.at}</span> : null}
              </span>
              <span className="text-sm leading-snug text-ink">
                <InlineText text={e.summary} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-3">근거 요약이 없는 수정안입니다. 아래 조사 보고서를 보세요.</p>
      )}
      {report?.frames.length ? (
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-semibold text-ink-3">코드 위치</span>
          {report.frames.map((f) => (
            <code key={f} className="font-mono text-xs break-all text-ink-2">
              {f}
            </code>
          ))}
        </div>
      ) : null}
      {count ? (
        <button type="button" onClick={onOpenReport} className="self-start text-sm font-semibold text-accent hover:underline">
          조사 보고서 {count}개 보기
        </button>
      ) : null}
    </Step>
  );
}

const BOT_TONE: Record<string, Tone> = { pass: "ok", fail: "bad", running: "run", wait: "wait" };

/** 옛 수정안: 기록의 메모로 챗봇 검사를 짐작한다 */
function botChecksFromHistory(fix: Fix): FixReport["checks"] {
  return fix.history
    .filter((s) => s.to === "ready" && s.note)
    .slice(-1)
    .map((s) => ({ name: "챗봇 검사", detail: s.note ?? "", result: "pass" }));
}

const REVIEW_WORD: Record<string, string> = { APPROVED: "승인", CHANGES_REQUESTED: "수정 요청", COMMENTED: "의견", DISMISSED: "철회" };

/** 챗봇 검사와 PR 의 CI 를 센다 (요약 줄과 검사 칸이 같이 쓴다) */
function useChecks(fix: Fix) {
  const pull = useQuery({ ...fixPullQuery(fix.id), enabled: Boolean(fix.pr) });
  const bot = fix.report?.checks.length ? fix.report.checks : botChecksFromHistory(fix);
  const p = pull.data?.pull ?? null;
  const ci = p ? uniqueChecks(p.checks) : [];
  const failed = ci.filter((c) => c.tone === "bad").length;
  const running = ci.filter((c) => c.tone === "run").length;
  const botBad = bot.filter((c) => c.result === "fail").length;
  const botRun = bot.filter((c) => c.result === "running").length;
  const tone: Tone = botBad || failed ? "bad" : botRun || running ? "run" : bot.length || ci.length ? "ok" : "wait";
  return { pull, bot, p, ci, failed, running, botBad, botRun, tone };
}

/** ② PR 전 챗봇 검사와 PR 의 CI · 리뷰 */
function Checks({ fix }: { fix: Fix }) {
  const [open, setOpen] = useState(false);
  const { pull, bot, p, ci, failed, running, tone } = useChecks(fix);
  const shown = open ? ci : ci.filter((c) => c.tone !== "ok").slice(0, 8);
  return (
    <Step n={2} title="검사" tone={tone}>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold text-ink-3">PR 전 챗봇 검사</span>
        {bot.length ? (
          <ul className="flex flex-col gap-1.5">
            {bot.map((c) => (
              <li key={c.name} className="flex items-start gap-2">
                <Mark tone={BOT_TONE[c.result] ?? "wait"} label="" />
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm font-semibold text-ink">{c.name}</span>
                  {c.detail ? <span className="text-xs text-ink-2">{c.detail}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink-3">아직 돌리지 않았습니다.</p>
        )}
        {fix.attempts > 1 ? <p className="text-xs text-ink-3">{`검사에서 걸려 ${fix.attempts - 1}번 다시 썼습니다.`}</p> : null}
      </div>
      <div className="flex flex-col gap-1.5 border-t border-line pt-3">
        <span className="text-xs font-semibold text-ink-3">PR {fix.pr ? `#${fix.pr}` : ""} · 저장소 CI 와 리뷰</span>
        {!fix.pr ? (
          <p className="text-sm text-ink-3">PR 을 올리면 저장소 CI 와 리뷰가 여기 보입니다.</p>
        ) : pull.isPending ? (
          <p className="text-sm text-ink-3">GitHub 에서 읽는 중…</p>
        ) : !p ? (
          <p className="text-sm text-ink-3">
            {pull.data?.reason === "not_linked"
              ? "GitHub App 을 연결하지 않아 CI 와 리뷰를 읽지 못합니다."
              : pull.data?.reason === "unreadable"
                ? "연결한 GitHub App 이 이 저장소를 읽지 못합니다."
                : "GitHub 에서 PR 을 읽지 못했습니다."}
          </p>
        ) : (
          <>
            <p className="text-sm text-ink">
              {p.noChecks ? (
                <span className="text-ink-3">앱에 검사 읽기 권한이 없어 CI 를 읽지 못했습니다.</span>
              ) : ci.length === 0 ? (
                <span className="text-ink-3">돌아간 CI 가 없습니다.</span>
              ) : (
                <>
                  <b>{failed ? `CI ${ci.length}개 중 ${failed}개 실패` : running ? `CI ${ci.length}개 중 ${running}개 도는 중` : `CI ${ci.length}개 모두 통과`}</b>
                </>
              )}
            </p>
            {shown.length ? (
              <ul className="flex flex-col gap-1">
                {shown.map((c) => (
                  <li key={c.name} className="flex items-center gap-2 text-sm">
                    <Mark tone={c.tone} label={c.label} />
                    {c.url ? (
                      <a href={c.url} target="_blank" rel="noreferrer" className="truncate text-ink hover:underline">
                        {c.name}
                      </a>
                    ) : (
                      <span className="truncate text-ink">{c.name}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
            {ci.length > shown.length || open ? (
              <button type="button" onClick={() => setOpen(!open)} className="self-start text-xs font-semibold text-accent hover:underline">
                {open ? "접기" : `검사 ${ci.length}개 모두 보기`}
              </button>
            ) : null}
            <p className="text-sm text-ink-2">
              {p.reviews.length
                ? p.reviews.map((r) => `${r.author} ${REVIEW_WORD[r.state] ?? r.state}`).join(" · ")
                : p.state === "merged"
                  ? "리뷰 없이"
                  : "아직 리뷰가 없습니다"}
              {p.state === "merged" ? ` · ${p.mergedBy ? `${p.mergedBy} 님이 ` : ""}병합` : p.state === "closed" ? " · 병합하지 않고 닫힘" : ""}
            </p>
          </>
        )}
      </div>
    </Step>
  );
}

const OP_WORD: Record<string, string> = { "<": "보다 작아야", "<=": "이하여야", ">": "보다 커야", ">=": "이상이어야" };

/** ③ 반영 뒤 판정: 무엇을 기준으로, 언제, 어떤 값이 나왔나 */
function After({ fix, now }: { fix: Fix; now: number }) {
  const v = fix.report?.verify;
  const o = outcomeOf(fix, parseTime);
  const tone: Tone = !o ? "wait" : o.verdict === "pending" ? "run" : o.verdict === "ok" ? "ok" : "bad";
  const from = parseTime(v?.from) ?? (o?.verdict === "pending" ? o.since : null);
  const due = from != null && v ? from + v.waitMinutes * 60_000 : null;
  const after = v?.after || (o && o.verdict !== "pending" ? o.line : undefined);
  const before = v?.before || fix.retro?.before;
  return (
    <Step n={3} title="반영 뒤 확인" tone={tone}>
      {v ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-ink-3">판정 기준</span>
          <p className="text-sm text-ink">
            지표가 {windowText(v.window)} 동안 줄곧 <b className="tnum">{v.threshold}</b> {OP_WORD[v.op] ?? v.op} 나아진 것으로 봅니다.
          </p>
          <details className="group text-sm">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-semibold text-accent hover:underline">
              지표 식
              <ChevronRightIcon width={13} height={13} className="group-open:rotate-90" />
            </summary>
            <code className="mt-1 block rounded bg-raised px-2 py-1.5 font-mono text-xs break-all text-ink-2">{v.query}</code>
          </details>
        </div>
      ) : (
        <p className="text-sm text-ink-3">판정 기준이 함께 오지 않은 수정안입니다.</p>
      )}
      {o || before ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-ink-3">수정 전</dt>
          <dd className="tnum text-ink">{before || "—"}</dd>
          <dt className="text-ink-3">반영 뒤</dt>
          <dd className="tnum text-ink">{after || (o?.verdict === "pending" ? "지켜보는 중" : "—")}</dd>
        </dl>
      ) : null}
      {!o ? (
        <p className="text-sm text-ink-3">
          {v ? `반영이 끝나면 ${v.waitMinutes}분 지켜본 뒤 판정합니다.` : "반영이 끝나면 지켜본 뒤 판정합니다."}
        </p>
      ) : o.verdict === "pending" ? (
        <p className="text-sm text-ink-2">
          {due != null
            ? due > now
              ? `${formatRelative(from ?? now, now)}부터 지켜보는 중 · 약 ${Math.max(1, Math.ceil((due - now) / 60_000))}분 뒤 판정`
              : "판정할 때가 되어 곧 결과가 나옵니다."
            : "지켜보는 중입니다."}
          {v ? <span className="text-ink-3">{` (창 ${windowText(v.window)} + 질의 안 범위만큼 기다려 반영 전 값이 섞이지 않게 합니다)`}</span> : null}
        </p>
      ) : (
        <p className={`text-sm font-semibold ${o.verdict === "ok" ? "text-st-healthy" : "text-st-degraded"}`} title={o.at ? formatFull(o.at) : undefined}>
          {o.verdict === "ok" ? "기준을 지켜 나아졌습니다" : "기준을 지키지 못했습니다"}
          {o.at ? <span className="font-normal text-ink-3">{` · ${formatRelative(o.at, now)} 판정`}</span> : null}
        </p>
      )}
    </Step>
  );
}

/** 문제 → 검사 → 반영 확인 세 걸음과, 펼치는 조사 보고서 */
export function FixSteps({ fix, now, investigation }: { fix: Fix; now: number; investigation: ReactNode }) {
  const [report, setReport] = useState(false);
  const count = fix.investigation?.length ?? 0;
  return (
    <div className="flex flex-col gap-3">
      <div className="stagger grid gap-3 xl:grid-cols-3">
        <Before report={fix.report} count={count} onOpenReport={() => setReport(true)} />
        <Checks fix={fix} />
        <After fix={fix} now={now} />
      </div>
      {count ? (
        <details
          open={report}
          onToggle={(e) => setReport((e.target as HTMLDetailsElement).open)}
          className="group rounded-lg border border-line bg-surface"
        >
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-4 py-2.5 text-sm font-semibold text-ink-2 hover:text-ink">
            <ChevronRightIcon width={14} height={14} className="group-open:rotate-90" />
            조사 보고서 ({count})
          </summary>
          <div className="border-t border-line p-4">{investigation}</div>
        </details>
      ) : null}
    </div>
  );
}
