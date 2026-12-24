import { useBlocker, type Location } from "react-router";
import { hasUnsaved, leaving } from "../lib/unsaved";
import { CenterDialog, DialogActions } from "./CenterDialog";

const BUTTON = "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised";
const DANGER = "inline-flex h-9 items-center rounded-md bg-st-error px-3 text-sm font-bold text-surface hover:opacity-90";

/** 쓰던 것이 사라지는 이동인지. 자세히 보기는 탭이나 시점만 바꿔도 사라진다. 다른 필터는 그대로 둔다. */
function leaves(from: Location, to: Location): boolean {
  if (from.pathname !== to.pathname) return true;
  if (!from.pathname.startsWith("/inspect/")) return false;
  const [a, b] = [new URLSearchParams(from.search), new URLSearchParams(to.search)];
  return ["view", "at"].some((name) => a.get(name) !== b.get(name));
}

/** 메뉴, 링크, 뒤로 가기로 떠날 때 묻는다. 라우터에는 하나만 둘 수 있으므로 화면마다 따로 묻지 않는다. */
export function LeaveGuard() {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => leaves(currentLocation, nextLocation) && hasUnsaved());
  if (blocker.state !== "blocked") return null;
  const stay = () => blocker.reset();
  return (
    <CenterDialog label="이동 확인" title="이동하면 사라지는 것이 있습니다" onClose={stay}>
      <ul className="flex flex-col gap-1 text-sm text-ink-2">
        {leaving().map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <DialogActions>
        <button type="button" onClick={() => blocker.proceed()} className={DANGER}>
          버리고 이동
        </button>
        <button type="button" onClick={stay} className={BUTTON}>
          머무르기
        </button>
      </DialogActions>
    </CenterDialog>
  );
}
