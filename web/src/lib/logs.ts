import { parseTime } from "./time";

export type LogLevel = "error" | "warn" | "info" | "debug" | "unknown";

export const LOG_LEVELS: readonly LogLevel[] = ["error", "warn", "info", "debug", "unknown"];
export const LEVEL_LABEL: Record<LogLevel, string> = { error: "ERROR", warn: "WARN", info: "INFO", debug: "DEBUG", unknown: "기타" };

export interface LogField {
  key: string;
  value: string;
}

export interface LogLine {
  /** 몇 번째 줄인지. 같은 내용의 줄이 있을 수 있어 열쇠로 쓴다. */
  id: number;
  /** 쿠버네티스가 붙인 시각. 없으면 null */
  time: number | null;
  level: LogLevel;
  /** 한 줄로 보여 줄 말. 평문이면 raw 와 같다. */
  message: string;
  /** JSON 의 나머지 필드. 평문이면 비어 있다. */
  fields: readonly LogField[];
  json: boolean;
  /** 쿠버네티스의 시각만 뺀 원문 */
  raw: string;
}

const MESSAGE_KEYS = ["msg", "message", "log", "event"];
const LEVEL_KEYS = ["level", "severity", "lvl", "levelname", "log.level"];
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})) ?/;
/** 색을 정하는 터미널 제어 문자. 화면에는 깨진 글자로 나온다. */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

function levelOf(v: unknown): LogLevel {
  // pino, bunyan 은 숫자로 적는다.
  if (typeof v === "number") return v >= 50 ? "error" : v >= 40 ? "warn" : v >= 30 ? "info" : v >= 10 ? "debug" : "unknown";
  if (typeof v !== "string") return "unknown";
  const s = v.trim().toLowerCase();
  if (/^(error|err|fatal|critical|crit|panic|alert|emerg|emergency|severe)$/.test(s)) return "error";
  if (/^(warn|warning)$/.test(s)) return "warn";
  if (/^(info|information|notice)$/.test(s)) return "info";
  if (/^(debug|trace|verbose)$/.test(s)) return "debug";
  return "unknown";
}

/** 평문에서는 모양이 분명한 것만 본다: level=…, klog(E1201 …), 앞부분의 대문자 레벨. 본문에 있는 말로는 정하지 않는다. */
function plainLevel(s: string): LogLevel {
  const named = /(?:^|\s)(?:level|lvl|severity)="?([A-Za-z]+)"?/.exec(s)?.[1];
  if (named) return levelOf(named);
  const klog = /^([IWEF])\d{4} \d{2}:\d{2}:\d{2}/.exec(s)?.[1];
  if (klog) return klog === "I" ? "info" : klog === "W" ? "warn" : "error";
  return levelOf(/\b(FATAL|CRITICAL|PANIC|ERROR|WARNING|WARN|NOTICE|INFO|DEBUG|TRACE)\b/.exec(s.slice(0, 60))?.[1]);
}

function text(v: unknown): string {
  return typeof v === "string" ? v : JSON.stringify(v, null, 2);
}

function parseJson(s: string): Record<string, unknown> | null {
  if (!s.startsWith("{") || !s.endsWith("}")) return null;
  try {
    const v: unknown = JSON.parse(s);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null; // 잘렸거나 JSON 이 아니면 평문으로 본다
  }
}

function parseLine(line: string, id: number): LogLine {
  const stamp = STAMP.exec(line);
  const raw = (stamp ? line.slice(stamp[0].length) : line).replace(ANSI, "");
  const base = { id, time: parseTime(stamp?.[1]), raw };
  const obj = parseJson(raw.trim());
  if (!obj) return { ...base, level: plainLevel(raw), message: raw, fields: [], json: false };
  const messageKey = MESSAGE_KEYS.find((k) => typeof obj[k] === "string" && obj[k] !== "");
  const levelKey = LEVEL_KEYS.find((k) => levelOf(obj[k]) !== "unknown");
  return {
    ...base,
    level: levelKey ? levelOf(obj[levelKey]) : "unknown",
    message: messageKey ? text(obj[messageKey]) : raw,
    fields: Object.entries(obj).map(([key, value]) => ({ key, value: text(value) })),
    json: true,
  };
}

/** 원문을 줄마다 해석한다. 순서와 줄은 그대로 둔다. */
export function parseLogs(source: string): LogLine[] {
  if (source === "") return [];
  return source.replace(/\r?\n$/, "").split(/\r?\n/).map(parseLine);
}

/**
 * 나뉘어 오는 로그를 줄로 모은다. 새 줄만 해석하고 최근 max 줄만 남긴다.
 * 오래된 줄을 버려도 남은 줄의 id 는 그대로다. 아직 끝나지 않은 줄은 줄바꿈이 올 때까지 기다린다.
 */
export class LogTail {
  private lines: readonly LogLine[] = [];
  private rest = "";
  private count = 0;

  constructor(private readonly max: number) {}

  add(text: string): void {
    const parts = (this.rest + text).split("\n");
    this.rest = parts.pop() ?? "";
    this.push(parts);
  }

  /** 더 올 것이 없을 때 남은 줄을 넣는다. */
  end(): void {
    if (this.rest !== "") this.push([this.rest]);
    this.rest = "";
  }

  /** 넣을 때마다 새 배열이라 그대로 화면의 상태로 쓸 수 있다. */
  current(): readonly LogLine[] {
    return this.lines;
  }

  private push(raw: readonly string[]): void {
    if (raw.length === 0) return;
    const skip = Math.max(0, raw.length - this.max);
    const first = this.count + skip;
    this.count += raw.length;
    this.lines = [...this.lines, ...raw.slice(skip).map((l, i) => parseLine(l.replace(/\r$/, ""), first + i))].slice(-this.max);
  }
}

/** 줄 옆에 짧게 보여 줄 필드. 메시지, 레벨, 시각과 여러 줄인 값은 뺀다. */
export function shortFields(line: LogLine): LogField[] {
  const skip = new Set([...MESSAGE_KEYS, ...LEVEL_KEYS, "ts", "time", "timestamp", "@timestamp"]);
  return line.fields.filter((f) => !skip.has(f.key) && f.value !== "" && f.value.length <= 60 && !f.value.includes("\n")).slice(0, 4);
}

/** 공백으로 나눈 말이 모두 들어 있는 줄. 대소문자는 가리지 않는다. 해석한 값도 찾는다 (JSON 원문에서는 따옴표와 줄바꿈이 다르게 적혀 있다). */
export function filterLogs(lines: readonly LogLine[], query: string, hidden: ReadonlySet<LogLevel>): LogLine[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return lines.filter((l) => {
    if (hidden.has(l.level)) return false;
    if (words.length === 0) return true;
    const hay = `${l.raw}\n${l.fields.map((f) => f.value).join("\n")}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
