import { useState } from "react";
import { Link } from "react-router";
import type { NetworkPolicyInfo } from "../../api/types";
import { ArrowRightIcon, NetworkIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { carrySearch, useUrlState } from "../../lib/params";
import { isOpenSide, type FlowSide, type PolicyFlow, type PolicyMember, type Way } from "../../lib/policyMap";

const ROW = 48;
const GAP = 6;
const WIRE = 72;
const MEMBER = 32;
const FEW = 8;

type Tone = "allow" | "part" | "deny" | "free";
interface Row {
  key: string;
  tone: Tone;
  title: string;
  note: string;
  ports: string;
  flow: PolicyFlow | null;
}
const COLOR: Record<Tone, string> = { allow: "text-st-healthy", part: "text-st-healthy", deny: "text-st-error", free: "text-ink-3" };

const END: Record<"free" | "exempt" | "unknown" | "skip", { title: string; note: string }> = {
  free: { title: "제한 없음", note: "이 방향에 걸린 정책이 없음" },
  exempt: { title: "정책 대상 아님", note: "노드 네트워크를 쓰는 파드" },
  unknown: { title: "판단할 수 없음", note: "정책이나 파드 설정을 모름" },
  skip: { title: "제한하지 않음", note: "이 정책이 다루지 않는 방향" },
};

function rowsOf(s: FlowSide, many: boolean): Row[] {
  if (s.state !== "closed") return [{ key: s.state, tone: "free", ports: "", flow: null, ...END[s.state] }];
  const rows: Row[] = s.flows.map((f) => ({ key: f.key, tone: f.deny ? "deny" : f.ports ? "part" : "allow", title: f.title, note: [f.deny ? "차단" : "", f.detail, many ? f.policies.join(", ") : ""].filter(Boolean).join(" · "), ports: f.ports || "모든 포트", flow: f }));
  if (s.unread.length > 0) return [...rows, { key: "unread", tone: "free", title: "나머지는 알 수 없음", note: `${s.unread.join(", ")}의 내용을 읽지 못함`, ports: "", flow: null }];
  if (!isOpenSide(s)) rows.push({ key: "rest", tone: "deny", title: rows.some((r) => r.tone !== "deny") ? "그 밖은 모두 막힘" : "모두 막힘", note: "", ports: "", flow: null });
  return rows;
}

const span = (n: number) => n * (ROW + GAP) - GAP;

function Wires({ rows, height, way }: { rows: readonly Row[]; height: number; way: Way }) {
  const top = (height - span(rows.length)) / 2;
  const mid = height / 2;
  return (
    <svg width={WIRE} height={height} className="hidden shrink-0 lg:block" aria-hidden="true">
      {rows.map((r, i) => {
        const y = top + i * (ROW + GAP) + ROW / 2;
        const [y1, y2] = way === "in" ? [y, mid] : [mid, y];
        const cross = way === "in" ? 10 : WIRE - 10;
        return (
          <g key={r.key} className={COLOR[r.tone]} opacity={r.tone === "deny" ? 0.6 : 1} stroke="currentColor" fill="none" strokeWidth="1.75">
            <path d={`M0,${y1} C${WIRE / 2},${y1} ${WIRE / 2},${y2} ${WIRE},${y2}`} strokeDasharray={r.tone === "deny" ? "2 5" : undefined} />
            {r.tone === "deny" ? <path d={`M${cross - 4},${y - 4} l8,8 m0,-8 l-8,8`} /> : way === "out" ? <path d={`M${WIRE - 7},${y2 - 4} L${WIRE - 1},${y2} L${WIRE - 7},${y2 + 4}`} /> : null}
          </g>
        );
      })}
    </svg>
  );
}

function Column({ rows, way, onPick }: { rows: readonly Row[]; way: Way; onPick?: ((f: PolicyFlow) => void) | undefined }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5">
      <ul aria-label={way === "in" ? "들어오는 통신" : "나가는 통신"} className="flex flex-col" style={{ gap: GAP }}>
        {rows.map((r) => {
          const box = `flex h-12 w-full min-w-0 items-center gap-2.5 rounded-lg border px-3 text-left ${r.tone === "deny" ? "border-dashed border-line-strong" : r.flow ? "border-line-strong bg-surface" : "border-line bg-raised"}`;
          const body = (
            <>
              {r.flow?.kind === "address" ? <NetworkIcon width={15} height={15} className="shrink-0 text-ink-3" /> : null}
              <span className="flex min-w-0 flex-1 flex-col">
                <span title={r.title} className={`truncate text-sm font-bold ${r.tone === "deny" ? "text-st-error" : r.flow ? "text-ink" : "text-ink-2"}`}>
                  {r.title}
                </span>
                {r.note ? (
                  <span title={r.note} className="truncate text-xs text-ink-3">
                    {r.note}
                  </span>
                ) : null}
              </span>
              {r.ports ? (
                <span title={r.ports} className={`tnum max-w-[45%] shrink-0 truncate text-sm ${r.tone === "part" ? "font-bold text-ink" : "text-ink-3"}`}>
                  {r.ports}
                </span>
              ) : null}
            </>
          );
          const flow = r.flow;
          return (
            <li key={r.key}>
              {flow && onPick && (flow.kind === "same" || flow.kind === "space") ? (
                <button type="button" onClick={() => onPick(flow)} className={`${box} hover:border-accent`}>
                  {body}
                </button>
              ) : (
                <span className={box}>{body}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 가운데에 정책이 걸린 워크로드, 왼쪽에 들어올 수 있는 곳, 오른쪽에 나갈 수 있는 곳. 정책에 적힌 그대로다. */
export function FlowMap({ incoming, outgoing, members, many = false, onMember, onPick }: { incoming: FlowSide; outgoing: FlowSide; members: readonly PolicyMember[]; /** 정책이 여럿이라 줄마다 정책 이름을 적는다 */ many?: boolean; onMember?: (uid: string) => void; onPick?: (f: PolicyFlow, way: Way) => void }) {
  const [all, setAll] = useState(false);
  const left = rowsOf(incoming, many);
  const right = rowsOf(outgoing, many);
  const shown = all || members.length <= FEW + 1 ? members : members.slice(0, FEW);
  const center = Math.max(1, shown.length + (shown.length < members.length ? 1 : 0)) * MEMBER + 18;
  const height = Math.max(span(left.length), span(right.length), center);
  const head = "text-xs font-bold text-ink-2";
  return (
    <div className="flex flex-col gap-2">
      <div className="hidden lg:flex">
        <span className={`${head} flex-1`}>들어오는 통신</span>
        <span className={`${head} w-[384px] text-center`}>워크로드</span>
        <span className={`${head} flex-1`}>나가는 통신</span>
      </div>
      <div className="flex flex-col gap-2 lg:flex-row lg:gap-0">
        <span className={`${head} lg:hidden`}>들어오는 통신</span>
        <Column rows={left} way="in" onPick={onPick ? (f) => onPick(f, "in") : undefined} />
        <Wires rows={left} height={height} way="in" />
        <div className="flex shrink-0 flex-col justify-center lg:w-60">
          <ul aria-label="워크로드" className="flex flex-col rounded-xl border-2 border-ink bg-surface px-2 py-[7px]">
            {members.length === 0 ? <li className="flex h-8 items-center justify-center text-sm text-ink-3">고르는 파드 없음</li> : null}
            {shown.map((m) => {
              const inner = (
                <>
                  <KindBadge kind={m.target.kind} />
                  <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink">{m.target.name}</span>
                  {m.pods < m.total ? <span className="tnum shrink-0 text-xs font-semibold text-st-degraded">{`파드 ${m.pods}/${m.total}`}</span> : null}
                </>
              );
              return (
                <li key={m.target.uid} title={m.target.name}>
                  {onMember ? (
                    <button type="button" onClick={() => onMember(m.target.uid)} className="flex h-8 w-full min-w-0 items-center gap-2 rounded px-1 text-left hover:bg-raised">
                      {inner}
                    </button>
                  ) : (
                    <span className="flex h-8 min-w-0 items-center gap-2 px-1">{inner}</span>
                  )}
                </li>
              );
            })}
            {shown.length < members.length ? (
              <li>
                <button type="button" onClick={() => setAll(true)} className="h-8 w-full rounded text-sm font-semibold text-accent hover:bg-raised">
                  {`${members.length - shown.length}개 더 보기`}
                </button>
              </li>
            ) : null}
          </ul>
        </div>
        <span className={`${head} mt-2 lg:hidden`}>나가는 통신</span>
        <Wires rows={right} height={height} way="out" />
        <Column rows={right} way="out" onPick={onPick ? (f) => onPick(f, "out") : undefined} />
      </div>
    </div>
  );
}

/** 걸린 정책의 이름. 누르면 그 정책의 내용으로 간다. */
export function PolicyNames({ policies }: { policies: readonly NetworkPolicyInfo[] }) {
  const [url] = useUrlState();
  if (policies.length === 0) return <span className="text-sm text-ink-3">걸린 정책 없음</span>;
  return (
    <ul aria-label="걸린 정책" className="flex min-w-0 flex-wrap gap-1.5">
      {policies.map((p) => {
        const sp = new URLSearchParams(carrySearch(url));
        sp.set("view", "policies");
        sp.set("policy", p.uid);
        return (
          <li key={p.uid}>
            <Link to={{ pathname: "/security", search: `?${sp.toString()}` }} title={`${p.kind} ${p.name}`} className="inline-flex h-7 items-center gap-1 rounded-full border border-line-strong px-2.5 text-xs font-semibold text-ink hover:border-accent hover:text-accent">
              {p.name}
              <ArrowRightIcon width={11} height={11} className="text-ink-3" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
