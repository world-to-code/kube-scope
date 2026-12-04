import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import type { ResourceRef } from "../../api/types";
import { KindGlyph } from "../../components/KindGlyph";
import { kindLabel } from "../../lib/kinds";
import { carrySearch, useUrlState } from "../../lib/params";
import { canReplay, readVia, replaySearch } from "../../lib/replay";
import { groupOfKind, isClusterScoped } from "../../lib/resourceTable";
import { toIso } from "../../lib/time";

const ITEM = "flex h-9 w-full items-center rounded-md px-2.5 text-left text-sm font-semibold whitespace-nowrap text-ink hover:bg-raised focus-visible:bg-raised";

/** 그래프의 리소스에서 할 수 있는 일. 우클릭이나 키보드의 메뉴 키(Shift+F10)로 연다. */
export function NodeMenu({
  node,
  x,
  y,
  focused,
  onDetail,
  onFocus,
  onClose,
}: {
  node: ResourceRef;
  x: number;
  y: number;
  /** 이미 이 리소스와 연결된 것만 보는 중인가 */
  focused: boolean;
  onDetail: (uid: string) => void;
  onFocus: (uid: string) => void;
  onClose: () => void;
}) {
  const [url] = useUrlState();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 화면 밖으로 나가지 않게 당긴다.
    setPos({ left: Math.max(8, Math.min(x, window.innerWidth - el.offsetWidth - 8)), top: Math.max(8, Math.min(y, window.innerHeight - el.offsetHeight - 8)) });
  }, [x, y]);

  useEffect(() => {
    const before = document.activeElement;
    ref.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Element && !ref.current?.contains(e.target)) onClose();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", onClose);
    const el = ref.current;
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", onClose);
      // 메뉴 안에서 닫았을 때만 원래 자리로 돌려보낸다. 다른 곳을 눌렀으면 그곳에 둔다.
      if (before instanceof HTMLElement && (document.activeElement === document.body || el?.contains(document.activeElement))) before.focus({ preventScroll: true });
    };
  }, [onClose]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    const list = items();
    const at = list.findIndex((el) => el === document.activeElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    list[(next + list.length) % list.length]?.focus();
  };
  const run = (action: (uid: string) => void) => () => {
    action(node.uid);
    onClose();
  };
  const copy = () => {
    const done = navigator.clipboard?.writeText(node.name);
    if (!done) {
      setCopied("failed");
      return;
    }
    done.then(onClose, () => setCopied("failed"));
  };

  const group = groupOfKind(node.kind);
  const item = { role: "menuitem", tabIndex: -1, className: ITEM } as const;
  return createPortal(
    <div ref={ref} role="menu" aria-label={`${kindLabel(node.kind)} ${node.name}`} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()} style={pos} className="rise-in fixed z-50 w-max max-w-[min(320px,calc(100vw-16px))] rounded-lg border border-line-strong bg-surface p-1.5 shadow-[var(--shadow-pop)]">
      <p className="flex items-center gap-2 border-b border-line px-2.5 pt-1 pb-2 text-sm" role="presentation">
        <KindGlyph kind={node.kind} />
        <span className="min-w-0 truncate font-bold text-ink">{node.name}</span>
      </p>
      <div className="pt-1" role="presentation">
        <button type="button" {...item} onClick={run(onDetail)}>
          상세 정보
        </button>
        {focused ? null : (
          <button type="button" {...item} onClick={run(onFocus)}>
            연결된 것만 보기
          </button>
        )}
        {canReplay(node.kind) ? (
          <Link {...item} onClick={onClose} to={{ pathname: `/replay/${encodeURIComponent(node.uid)}`, search: replaySearch({ namespace: url.namespace, from: url.atMs === null ? null : toIso(url.atMs - 3_600_000), to: url.at, via: readVia(url.tab) }) }}>
            재연 보기
          </Link>
        ) : null}
        {group ? (
          <Link {...item} onClick={onClose} to={{ pathname: `/resources/${group.key}`, search: carrySearch(url, { namespace: isClusterScoped(node.kind) || url.namespace === null ? url.namespace : node.namespace, kinds: [node.kind], uid: node.uid }) }}>
            {kindLabel(node.kind)} 표에서 보기
          </Link>
        ) : null}
        <button type="button" {...item} onClick={copy}>
          {copied === "failed" ? "복사하지 못했습니다" : "이름 복사"}
        </button>
      </div>
    </div>,
    document.body,
  );
}
