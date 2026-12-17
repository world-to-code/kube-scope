import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { accessMeQuery } from "../../api/queries";
import { useNow } from "../../lib/clock";
import { formatRelative, parseTime } from "../../lib/time";
import { useBot } from "./useBot";

/**
 * 챗봇이 연결돼 있지 않을 때 묻기·버튼 앞에 띄우는 안내. 연결돼 있거나 모르면 아무것도 그리지 않는다.
 * what: 막히는 것 ("질문", "버튼")
 */
export function BotNotice({ what, className = "" }: { what: string; className?: string }) {
  const bot = useBot();
  const me = useQuery({ ...accessMeQuery(), retry: false });
  const now = useNow();
  if (!bot || bot.online) return null;
  const root = me.data?.root === true;
  const seen = parseTime(bot.seenAt);
  const text = !bot.configured
    ? `챗봇이 연결돼 있지 않아 ${what}을 처리할 곳이 없습니다.`
    : seen == null
      ? `챗봇이 아직 한 번도 질문을 가져가지 않았습니다. ${what}은 챗봇이 연결되면 처리됩니다.`
      : `챗봇이 ${formatRelative(seen, now)}부터 응답하지 않습니다. ${what}은 챗봇이 돌아오면 처리되고, 오래 지난 것은 버려집니다.`;
  return (
    <p
      role="status"
      className={`rounded-lg border border-st-degraded/40 bg-st-degraded-soft px-3 py-2 text-sm text-ink ${className}`}
    >
      {text}{" "}
      {root ? (
        <Link to="/channels/unsorted?tab=settings" className="font-bold text-accent hover:underline">
          {bot.configured ? "받는 토큰 확인" : "받는 토큰 만들기"}
        </Link>
      ) : (
        <span className="text-ink-2">관리자에게 챗봇 연결을 요청하세요.</span>
      )}
    </p>
  );
}
