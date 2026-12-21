import { useMemo, useState } from "react";
import type { ReachMap, ReachOutside, ReachPeer, ReachVerdict, ReachWorkload } from "../../api/types";
import { ChevronRightIcon, NetworkIcon } from "../../components/icons";
import { KindBadge } from "../../components/KindBadge";
import { groupPeers, isOpen, outsideText, portText, STROKE, VERDICT_LABEL, type ReachGroup } from "../../lib/reach";

const ROW = 38;
const GAP = 4;
const WIRE = 90;
const DASH: Partial<Record<ReachVerdict, string>> = { deny: "2 5", unknown: "2 5", mixed: "8 4", limited: "8 4" };

type Row =
  | { key: string; kind: "outside"; verdict: ReachVerdict; outside: ReachOutside; open: boolean }
  | { key: string; kind: "address"; verdict: ReachVerdict; address: string; ports: string[] }
  | { key: string; kind: "group"; verdict: ReachVerdict; group: ReachGroup; open: boolean }
  | { key: string; kind: "peer"; verdict: ReachVerdict; peer: ReachPeer };

function rowsOf(peers: readonly ReachPeer[], outside: ReachOutside | null, own: string, opened: ReadonlySet<string>, blocked: boolean, flat: boolean): Row[] {
  const rows: Row[] = [];
  if (outside && (blocked || outside.verdict !== "deny")) {
    const open = opened.has("*") && outside.items.length > 0;
    rows.push({ key: "*", kind: "outside", verdict: outside.verdict, outside, open });
    if (open) for (const i of outside.items) rows.push({ key: `*${i.address}${i.ports.join()}`, kind: "address", verdict: i.ports.length > 0 ? "limited" : "allow", address: i.address, ports: i.ports });
  }
  for (const g of groupPeers(peers, own)) {
    const list = blocked ? g.peers : g.peers.filter((p) => p.verdict !== "deny");
    if (list.length === 0) continue;
    const open = !flat && opened.has(g.namespace);
    rows.push({ key: `ns:${g.namespace}`, kind: "group", verdict: g.verdict ?? (g.open > 0 ? "mixed" : "unknown"), group: g, open });
    if (open) for (const p of list) rows.push({ key: p.target.uid, kind: "peer", verdict: p.verdict, peer: p });
  }
  return rows;
}

/** 한쪽 줄에서 가운데로 이어지는 선. 펼친 묶음의 머리에는 선을 긋지 않는다. */
function Wires({ rows, center, height, side }: { rows: readonly Row[]; center: number; height: number; side: "in" | "out" }) {
  return (
    <svg width={WIRE} height={height} className="shrink-0" aria-hidden="true">
      {rows.map((r, i) => {
        if ((r.kind === "group" || r.kind === "outside") && r.open) return null;
        const y = i * (ROW + GAP) + ROW / 2;
        const verdict = r.verdict;
        const [x1, y1, x2, y2] = side === "in" ? [0, y, WIRE, center] : [0, center, WIRE, y];
        const tip = side === "in" ? WIRE : WIRE - 1;
        return (
          <g key={r.key} className={STROKE[verdict]} opacity={verdict === "deny" ? 0.4 : 1}>
            <path d={`M${x1},${y1} C${WIRE / 2},${y1} ${WIRE / 2},${y2} ${x2},${y2}`} fill="none" stroke="currentColor" strokeWidth={verdict === "allow" ? 1.75 : 1.5} strokeDasharray={DASH[verdict]} />
            {side === "out" && verdict !== "deny" ? <path d={`M${tip - 6},${y2 - 4} L${tip},${y2} L${tip - 6},${y2 + 4}`} fill="none" stroke="currentColor" strokeWidth="1.5" /> : null}
            {verdict === "deny" ? <path d={side === "in" ? `M4,${y - 4} l8,8 m0,-8 l-8,8` : `M${WIRE - 12},${y - 4} l8,8 m0,-8 l-8,8`} stroke="currentColor" strokeWidth="1.75" /> : null}
          </g>
        );
      })}
    </svg>
  );
}

/** 네임스페이스 한 줄의 답: 워크로드가 모두 같으면 그 답, 아니면 몇 개가 통하는지 */
const groupText = (g: ReachGroup) => (g.verdict === "limited" ? "일부 포트만" : g.verdict ? VERDICT_LABEL[g.verdict] : g.open === 0 ? VERDICT_LABEL.unknown : `${g.peers.length}개 중 ${g.open}개`);

const BOX = "flex w-full min-w-0 items-center gap-2 rounded-md border px-2.5 text-left text-sm";

function Side({ rows, title, flat, onToggle, onPick, picked }: { rows: readonly Row[]; title: string; /** 네임스페이스만 늘어놓는다 */ flat: boolean; onToggle: (key: string) => void; onPick: (uid: string) => void; picked: string }) {
  return (
    <ul aria-label={title} className="flex min-w-0 flex-1 flex-col" style={{ gap: GAP }}>
      {rows.map((r) => (
        <li key={r.key} style={{ height: ROW }} className={`flex ${r.kind === "peer" || r.kind === "address" ? "pl-4" : ""}`}>
          {r.kind === "outside" ? (
            <button type="button" disabled={r.outside.items.length === 0} aria-expanded={r.outside.items.length > 0 ? r.open : undefined} onClick={() => onToggle("*")} className={`${BOX} border-line-strong bg-surface font-bold text-ink enabled:hover:bg-raised`}>
              <NetworkIcon width={15} height={15} className="shrink-0 text-ink-3" />
              <span className="truncate">클러스터 밖</span>
              <span className={`ml-auto shrink-0 text-xs ${STROKE[r.verdict]}`}>{outsideText(r.outside)}</span>
            </button>
          ) : r.kind === "address" ? (
            <span className={`${BOX} border-line bg-surface text-ink-2`}>
              <span className="truncate font-mono text-xs" title={r.address}>
                {r.address === "*" ? "모든 주소" : r.address}
              </span>
              <span className="tnum ml-auto shrink-0 text-xs text-ink-3">{portText(r.ports)}</span>
            </span>
          ) : r.kind === "group" && flat ? (
            <button type="button" aria-pressed={picked === r.key} onClick={() => onPick(r.key)} className={`${BOX} ${picked === r.key ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-line-strong hover:bg-raised"}`}>
              <span className={`truncate font-bold ${r.group.open === 0 ? "text-ink-2" : "text-ink"}`}>{r.group.namespace || "클러스터 공통"}</span>
              <span className={`tnum ml-auto shrink-0 text-xs font-semibold ${STROKE[r.verdict]}`}>{groupText(r.group)}</span>
            </button>
          ) : r.kind === "group" ? (
            <button type="button" aria-expanded={r.open} onClick={() => onToggle(r.group.namespace)} className={`${BOX} border-transparent bg-raised font-bold text-ink hover:border-line-strong`}>
              <ChevronRightIcon width={13} height={13} className={`shrink-0 text-ink-3 ${r.open ? "rotate-90" : ""}`} />
              <span className="truncate">{r.group.namespace || "클러스터 공통"}</span>
              <span className={`tnum ml-auto shrink-0 text-xs ${r.group.open === 0 ? STROKE[r.verdict] : "text-ink-2"}`}>
                {r.group.verdict && !isOpen(r.group.verdict) ? `${VERDICT_LABEL[r.group.verdict]} ${r.group.peers.length}` : `${r.group.peers.length}개 중 ${r.group.open}개 통함`}
              </span>
            </button>
          ) : (
            <button
              type="button"
              aria-pressed={picked === r.peer.target.uid}
              title={`${r.peer.target.name}: 자세히`}
              onClick={() => onPick(r.peer.target.uid)}
              className={`${BOX} ${picked === r.peer.target.uid ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-line-strong hover:bg-raised"}`}
            >
              <KindBadge kind={r.peer.target.kind} />
              <span className={`truncate ${r.verdict === "deny" ? "text-ink-2" : "font-semibold text-ink"}`}>{r.peer.target.name}</span>
              <span className={`tnum ml-auto max-w-[45%] shrink-0 truncate text-xs ${STROKE[r.verdict]}`}>{r.verdict === "limited" ? portText(r.peer.ports, r.peer.except) : VERDICT_LABEL[r.verdict]}</span>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** 고른 네임스페이스나 워크로드를 가운데 두고, 왼쪽에 보내올 수 있는 곳, 오른쪽에 보낼 수 있는 곳을 잇는다. */
export function ReachGraph({ data, subject, blocked, peer, picked, onPick }: { data: ReachMap; subject: ReachWorkload; blocked: boolean; peer: string; picked: { from: string; to: string }; onPick: (from: string, to: string) => void }) {
  const own = subject.target.namespace;
  const flat = subject.target.kind === "Namespace";
  const [opened, setOpened] = useState<{ in: ReadonlySet<string>; out: ReadonlySet<string> }>({ in: new Set([peer]), out: new Set([peer]) });
  const inRows = useMemo(() => rowsOf(data.in, data.outsideIn, own, opened.in, blocked, flat), [data, own, opened.in, blocked, flat]);
  const outRows = useMemo(() => rowsOf(data.out, data.outsideOut, own, opened.out, blocked, flat), [data, own, opened.out, blocked, flat]);
  const height = Math.max(inRows.length, outRows.length, 4) * (ROW + GAP);
  const center = Math.min(height / 2, 190);
  const toggle = (side: "in" | "out") => (key: string) =>
    setOpened((prev) => {
      const next = new Set(prev[side]);
      if (!next.delete(key)) next.add(key);
      return { ...prev, [side]: next };
    });
  const uid = subject.target.uid;
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[700px]">
        <div className="mb-2 flex text-xs font-bold text-ink-2">
          <span className="flex-1">보내올 수 있는 곳</span>
          <span className="w-[350px]" />
          <span className="flex-1">보낼 수 있는 곳</span>
        </div>
        <div className="flex">
          <Side rows={inRows} title="보내올 수 있는 곳" flat={flat} onToggle={toggle("in")} onPick={(p) => onPick(p, uid)} picked={picked.to === uid ? picked.from : ""} />
          <Wires rows={inRows} center={center} height={height} side="in" />
          <div className="w-[170px] shrink-0" style={{ paddingTop: center - 34 }}>
            <div className="flex h-[68px] flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-ink bg-surface px-3">
              <span className="max-w-full truncate text-sm font-bold text-ink" title={subject.target.name}>
                {subject.target.name}
              </span>
              <span className="flex items-center gap-2 text-xs text-ink-3">
                <KindBadge kind={subject.target.kind} />
                <span className="tnum">파드 {subject.pods}개</span>
              </span>
            </div>
          </div>
          <Wires rows={outRows} center={center} height={height} side="out" />
          <Side rows={outRows} title="보낼 수 있는 곳" flat={flat} onToggle={toggle("out")} onPick={(p) => onPick(uid, p)} picked={picked.from === uid ? picked.to : ""} />
        </div>
      </div>
    </div>
  );
}
