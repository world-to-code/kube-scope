import { useEffect } from "react";
import { useBlocker, type Location } from "react-router";
import { confirmLeave, hasUnsaved } from "../lib/unsaved";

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
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (confirmLeave()) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  return null;
}
