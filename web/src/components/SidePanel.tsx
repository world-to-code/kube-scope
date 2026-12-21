import type { ReactNode } from "react";
import { usePanelWidth } from "../lib/hooks";
import { PanelIcon } from "./icons";

const SIZE = {
  md: { aside: "md:w-[300px]", show: "md:flex", hide: "md:hidden", only: "hidden md:flex" },
  lg: { aside: "lg:w-80", show: "lg:flex", hide: "lg:hidden", only: "hidden lg:flex" },
} as const;

/**
 * 옆에 두는 목록. 접으면 좁은 띠만 남고, 접었는지는 화면(id)마다 기억한다.
 * 좁은 화면에서는 접지 않는다. 목록과 내용 가운데 하나만 보이며, covered 면 목록을 감춘다.
 */
export function SidePanel({ id, name, covered, from = "md", children }: { id: string; name: string; covered: boolean; from?: keyof typeof SIZE; children: ReactNode }) {
  const [open, setOpen] = usePanelWidth(`kubescope.side.${id}`, 1, 0, 1);
  const size = SIZE[from];
  const button = (label: string, next: number) => (
    <button type="button" aria-expanded={open === 1} aria-label={`${name} ${label}`} title={`${name} ${label}`} onClick={() => setOpen(next)} className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-raised hover:text-ink">
      <PanelIcon width={16} height={16} className="-scale-x-100" />
    </button>
  );
  return (
    <>
      {open === 1 ? null : <div className={`${size.only} w-11 shrink-0 flex-col items-center border-r border-line pt-2`}>{button("펼치기", 1)}</div>}
      <aside aria-label={name} className={`min-h-0 w-full shrink-0 flex-col border-line ${size.aside} ${from === "md" ? "md:border-r" : "lg:border-r"} ${covered ? "hidden" : "flex"} ${open === 1 ? size.show : size.hide}`}>
        <div className={`${size.only} h-11 shrink-0 items-center justify-between border-b border-line pr-2 pl-4`}>
          <span className="text-sm font-bold text-ink">{name}</span>
          {button("접기", 0)}
        </div>
        {children}
      </aside>
    </>
  );
}
