import { useCallback, useState } from "react";
import { useLocation, useSearchParams } from "react-router";

/**
 * 주소의 q 와 이어진 찾기 글. 입력은 바로 보이고 주소는 뒤따른다 (뒤로 가면 찾던 그대로).
 * 다른 화면의 링크가 q 를 바꾸면 입력도 바꾼다. 내가 친 것이 늦게 도착해 입력을 되돌리지는 않는다.
 */
export function useSearchText(): [string, (v: string) => void] {
  const [sp, setSp] = useSearchParams();
  const location = useLocation();
  const url = sp.get("q") ?? "";
  const typed = (location.state as { typed?: boolean } | null)?.typed === true;
  const [text, setText] = useState(url);
  const [seen, setSeen] = useState(location.key);
  if (seen !== location.key) {
    setSeen(location.key);
    if (!typed && url !== text) setText(url);
  }
  const change = useCallback(
    (v: string) => {
      setText(v);
      setSp(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (v.trim()) next.set("q", v);
          else next.delete("q");
          return next;
        },
        { replace: true, state: { typed: true } },
      );
    },
    [setSp],
  );
  return [text, change];
}
