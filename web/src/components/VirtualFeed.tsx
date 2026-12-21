import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

/** 자동으로 더 부르려면 지난번보다 줄이 이만큼은 늘어야 한다. */
const MIN_GROWTH = 8;
const NONE: ReadonlySet<string> = new Set();

/**
 * 높이가 같은 행의 가상 목록. 끝에 닿으면 다음 쪽을 부른다.
 * 묶여서 접힌 목록은 더 불러도 줄이 거의 늘지 않는다. 그럴 때 기록을 끝까지 부르지 않게 멈추고 버튼을 둔다.
 */
export function VirtualFeed<T>({
  items,
  rowHeight,
  getKey,
  renderRow,
  hasMore,
  loadingMore,
  onLoadMore,
  label,
}: {
  items: readonly T[];
  rowHeight: number;
  getKey: (item: T) => string;
  renderRow: (item: T) => ReactNode;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  label: string;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => rowHeight,
    overscan: 10,
    getItemKey: (i) => {
      const item = items[i];
      return item === undefined ? i : getKey(item);
    },
  });
  // 칸의 너비에 따라 줄 높이가 바뀌면 자리를 다시 잡는다.
  useLayoutEffect(() => virtualizer.measure(), [rowHeight, virtualizer]);
  const virtualItems = virtualizer.getVirtualItems();
  const lastIndex = virtualItems[virtualItems.length - 1]?.index ?? -1;

  const loadedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!hasMore || loadingMore || lastIndex < items.length - 8) return;
    const before = loadedAt.current;
    if (before !== null && items.length >= before && items.length - before < MIN_GROWTH) return;
    loadedAt.current = items.length;
    onLoadMore();
  }, [hasMore, loadingMore, lastIndex, items.length, onLoadMore]);

  // 보는 동안 맨 위에 새로 들어온 줄. 처음 그린 것과 아래에 더 부른 옛 기록은 아니다.
  const first = items[0] === undefined ? null : getKey(items[0]);
  const [top, setTop] = useState<{ key: string | null; fresh: ReadonlySet<string> }>({ key: first, fresh: NONE });
  if (top.key !== first) {
    const at = top.key === null ? -1 : items.findIndex((it) => getKey(it) === top.key);
    // 앞의 맨 위 줄이 안 보이면 거르는 조건이 바뀐 것이라 강조하지 않는다
    setTop({ key: first, fresh: at > 0 ? new Set(items.slice(0, at).map(getKey)) : NONE });
  }

  return (
    <div ref={parentRef} className="min-h-0 flex-1 overflow-y-auto" role="list" aria-label={label}>
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() + (hasMore ? 40 : 0) }}>
        {virtualItems.map((v) => {
          const item = items[v.index];
          if (item === undefined) return null;
          return (
            <div key={v.key} role="listitem" className={`absolute top-0 left-0 w-full ${top.fresh.has(String(v.key)) ? "row-new" : ""}`} style={{ height: v.size, transform: `translateY(${v.start}px)` }}>
              {renderRow(item)}
            </div>
          );
        })}
        {hasMore ? (
          <div className="absolute bottom-0 left-0 flex h-10 w-full items-center justify-center text-sm text-ink-3">
            {loadingMore ? (
              "이전 기록을 불러오는 중…"
            ) : (
              <button type="button" onClick={onLoadMore} className="font-semibold text-accent hover:underline">
                이전 기록 더 불러오기
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
