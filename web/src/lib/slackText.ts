/**
 * Slack 의 mrkdwn 을 화면에 그릴 조각으로 나눈다. HTML 로 바꾸지 않고 조각만 주므로 글 안의 태그는 글자 그대로 보인다.
 * `코드`, *굵게*, _기울임_, ~지움~, <주소|이름>, <주소>, 맨 주소.
 */
export type SlackPiece =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "bold"; v: string }
  | { t: "italic"; v: string }
  | { t: "strike"; v: string }
  | { t: "link"; v: string; href: string };

// 굵게·기울임은 단어 경계에서만 (경로의 my_var_name, 곱셈 2*3*4 를 건드리지 않게)
const TOKEN =
  /`([^`\n]+)`|<(https?:\/\/[^|>\s]+)(?:\|([^>]+))?>|(?<![\w*])\*([^*\n]+?)\*(?![\w*])|(?<![\w_])_([^_\n]+?)_(?![\w_])|(?<![\w~])~([^~\n]+?)~(?![\w~])|(https?:\/\/[^\s<>`]+[^\s<>`.,)])/g;

export function slackPieces(line: string): SlackPiece[] {
  const out: SlackPiece[] = [];
  let last = 0;
  for (const m of line.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ t: "text", v: line.slice(last, at) });
    if (m[1] !== undefined) out.push({ t: "code", v: m[1] });
    else if (m[2] !== undefined)
      out.push({ t: "link", href: m[2], v: m[3] ?? m[2] });
    else if (m[4] !== undefined) out.push({ t: "bold", v: m[4] });
    else if (m[5] !== undefined) out.push({ t: "italic", v: m[5] });
    else if (m[6] !== undefined) out.push({ t: "strike", v: m[6] });
    else if (m[7] !== undefined) out.push({ t: "link", href: m[7], v: m[7] });
    last = at + m[0].length;
  }
  if (last < line.length) out.push({ t: "text", v: line.slice(last) });
  return out;
}

/** 비교용으로 꾸밈 기호, 앞의 그림 글자, 공백을 걷어 낸다. */
export function plainOf(s: string): string {
  return s
    .replace(/[`*_~]/g, "")
    .replace(/^[\p{Extended_Pictographic}️\s]+/u, "")
    .replace(/(…|\.\.\.)$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 알림 카드의 머리. 제목이 "조사 결과 · 본문 첫 줄을 자른 것" 이면 같은 글을 두 번 보이지 않게
 * 앞의 갈래("조사 결과")만 따로 두고 제목은 버린다. 그때 본문의 첫 줄을 머리로 굵게 보인다.
 */
export function cardHead(
  title: string,
  body: string,
): { label: string; headline: string; rest: string } {
  const parts = title.split(" · ");
  const label =
    parts.length > 1 && parts[0] !== undefined && parts[0].length <= 10
      ? parts[0]
      : "";
  const after = label ? parts.slice(1).join(" · ") : title;
  const lines = body.split("\n");
  const first = lines[0] ?? "";
  const shortAfter = plainOf(after);
  const dup =
    shortAfter.length > 0 &&
    (plainOf(body).startsWith(shortAfter) ||
      plainOf(first).startsWith(shortAfter) ||
      shortAfter.startsWith(plainOf(first)));
  if (dup && first.trim())
    return {
      label,
      headline: first.trim(),
      rest: lines.slice(1).join("\n").replace(/^\n+/, ""),
    };
  return { label, headline: after, rest: body };
}

/** "같은 상황이 이어지고 있어 다시 조사하지 않았습니다" 글: 알림 이름, 사건, 첫 조사, 그때의 결론. 아니면 null. */
export function repeatOf(
  body: string,
): { alert: string; incident: string; first: string; verdict: string } | null {
  if (!body.startsWith("같은 상황이 이어지고 있어 다시 조사하지 않았습니다"))
    return null;
  const head = /\(`?([^`,)]+)`?,\s*사건 #(\d+),\s*첫 조사 ([^)]+)\)/.exec(body);
  const verdict = /그때의 결론:\s*(.+)/.exec(body)?.[1]?.trim() ?? "";
  return {
    alert: head?.[1] ?? "",
    incident: head?.[2] ?? "",
    first: head?.[3] ?? "",
    verdict,
  };
}
