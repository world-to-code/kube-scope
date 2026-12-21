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

/**
 * 챗봇 글 본문의 짜임. chat-gateway 가 Slack 글을 옮기며 굵게·근거 칸을 평문으로 바꾸므로, 줄 모양으로 되살린다.
 * - lead: 맨 첫 줄 "갈래 · 상태" (예: "수정안 · PR 을 올릴 수 있음")
 * - label: "영향: …", "할 일: …", "원인 (확신 높음) …" 처럼 머리가 있는 줄
 * - fields: "이름: 값" 이 이어진 문단 (근거 칸)
 * - section: 짧은 제목 줄 아래 목록 (경과, 원인과 근거, 확인 못 한 것)
 * - foot: 알림 이름·사건 번호·조사 비용 같은 꼬리
 */
export type BotBlock =
  | { t: "lead"; kind: string; v: string }
  | { t: "text"; v: string }
  | { t: "label"; label: string; v: string }
  | { t: "fields"; rows: [string, string][] }
  | { t: "section"; title: string; lines: string[] }
  | { t: "foot"; v: string }
  | { t: "gap" };

const LABEL = /^(영향|할 일 없음|할 일|원인|바뀌는 것|검사|대상|결론|조치)(\s*\([^)]{1,20}\))?(?::\s*|\.\s*|\s+(?=\S))(.*)$/;
const FIELD = /^([^:•◦\s`][^:`]{0,18}):\s+(.+)$/;
const ITEM = /^(\s*[•◦-]\s|\s*\d+\.\s|\s{2,})/;
const FOOT = /^(`[A-Za-z][\w.-]*`|사건 #\d+|조사 비용:|_?조사 비용)/;
const PENDING = /\s*·\s*30~60초 뒤 이 스레드에 조사 결과가 달립니다/;

export function botBlocks(body: string, opts: { answered?: boolean } = {}): BotBlock[] {
  const out: BotBlock[] = [];
  const paras = body.split(/\n\s*\n/).map((p) => p.split("\n").filter((l) => l.trim() !== ""));
  paras.forEach((lines, pi) => {
    if (lines.length === 0) return;
    if (out.length > 0 && out[out.length - 1]?.t !== "gap") out.push({ t: "gap" });
    if (pi === 0) {
      const lead = /^([^\s·:]{1,8}) · (.{1,40})$/.exec(lines[0] ?? "");
      if (lead && lead[1] && lead[2]) {
        out.push({ t: "lead", kind: lead[1], v: lead[2] });
        lines = lines.slice(1);
        if (lines.length === 0) return;
      }
    }
    const first = lines[0] ?? "";
    if (lines.length === 1 && FOOT.test(first)) {
      const v = opts.answered ? first.replace(PENDING, "") : first;
      out.push({ t: "foot", v: v.replace(/^_(.*)_$/, "$1") });
      return;
    }
    const isLabel = (l: string) => LABEL.test(l);
    if (lines.every((l) => FIELD.test(l) && !isLabel(l)) && (lines.length > 1 || /^시작:/.test(first))) {
      out.push({ t: "fields", rows: lines.map((l) => { const m = FIELD.exec(l); return [m?.[1] ?? "", m?.[2] ?? ""]; }) });
      return;
    }
    if (lines.length > 1 && first.length <= 30 && !first.includes(":") && !ITEM.test(first) && lines.slice(1).every((l) => ITEM.test(l))) {
      out.push({ t: "section", title: first.replace(/^\*(.*)\*$/, "$1"), lines: lines.slice(1) });
      return;
    }
    for (const l of lines) {
      const m = LABEL.exec(l);
      if (m && m[1]) out.push({ t: "label", label: `${m[1]}${m[2] ?? ""}`, v: m[3] ?? "" });
      else out.push({ t: "text", v: l });
    }
  });
  if (out[out.length - 1]?.t === "gap") out.pop();
  return out;
}

/**
 * 스레드 답글의 머리. 본문 첫 줄이 "수정안 · PR 을 올릴 수 있음" 모양이면 그것을, 아니면 제목을 쓴다.
 * 제목이 없거나("-") 본문 첫 줄이 긴 문장이면 머리 없이 본문만 둔다.
 */
export function replyHead(title: string, body: string): { label: string; headline: string; rest: string } {
  const lines = body.split("\n");
  const lead = /^([^\s·:`]{1,8}) · (.{1,40})$/.exec(lines[0] ?? "");
  if (lead?.[1] && lead[2]) return { label: lead[1], headline: lead[2], rest: lines.slice(1).join("\n").replace(/^\n+/, "") };
  if (title.replace(/[-\s]/g, "") === "") return { label: "", headline: "", rest: body };
  const head = cardHead(title, body);
  // 갈래가 없는 제목은 본문 첫 줄을 자른 것뿐이다
  return head.label && plainOf(head.headline).length <= 80 ? head : { label: head.label, headline: "", rest: body };
}

export interface TextLine {
  /** 목록이면 앞에 붙는 것: 점이나 번호 */
  mark: string;
  depth: 0 | 1;
  /** 경과의 시각 (줄이 `시:분` 으로 시작할 때) */
  time: string;
  v: string;
}

/** 글 한 줄을 목록 표시, 시각, 내용으로 나눈다. */
export function textLine(line: string): TextLine {
  const m = /^(\s*)([•◦-]|\d+\.)\s+(.*)$/.exec(line);
  const v = m?.[3] ?? line.trim();
  const t = m ? /^`(\d{1,2}:\d{2}(?::\d{2})?)`\s*(.*)$/.exec(v) : null;
  return { mark: m ? (/\d/.test(m[2] ?? "") ? (m[2] ?? "") : "•") : "", depth: m && (m[2] === "◦" || (m[1] ?? "").length >= 2) ? 1 : 0, time: t?.[1] ?? "", v: t?.[2] ?? v };
}
