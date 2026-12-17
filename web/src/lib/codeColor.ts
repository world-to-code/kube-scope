import { useEffect, useMemo, useState } from "react";
import type { Parser } from "@lezer/common";
import { highlightCode, tagHighlighter, tags as t } from "@lezer/highlight";

/** 색칠한 조각 하나. cls 가 비면 보통 글자. */
export type Span = { text: string; cls: string };
export type Lang = "yaml" | "python" | "go" | "json";

/** 파일 이름으로 언어를 고른다. 모르는 것은 색칠하지 않는다. */
export function langOf(path: string): Lang | null {
  const name = (path.split("/").pop() ?? "").toLowerCase();
  if (/\.ya?ml$/.test(name)) return "yaml";
  if (name.endsWith(".py")) return "python";
  if (name.endsWith(".go")) return "go";
  if (name.endsWith(".json")) return "json";
  return null;
}

// 언어 문법은 그 파일을 열 때 받는다. YAML 은 편집기와 같은 것이다
const LOADERS: Record<Lang, () => Promise<Parser>> = {
  yaml: () => import("@codemirror/lang-yaml").then((m) => m.yamlLanguage.parser),
  python: () => import("@codemirror/lang-python").then((m) => m.pythonLanguage.parser),
  go: () => import("@codemirror/lang-go").then((m) => m.goLanguage.parser),
  json: () => import("@codemirror/lang-json").then((m) => m.jsonLanguage.parser),
};
const loaded = new Map<Lang, Promise<Parser>>();

export function loadParser(lang: Lang): Promise<Parser> {
  let p = loaded.get(lang);
  if (!p) {
    p = LOADERS[lang]();
    loaded.set(lang, p);
    p.catch(() => loaded.delete(lang));
  }
  return p;
}

// 편집기(CodeEditor)와 같은 색
const highlighter = tagHighlighter([
  { tag: [t.propertyName, t.definition(t.propertyName)], class: "text-accent font-semibold" },
  { tag: [t.string, t.special(t.string), t.regexp], class: "text-st-healthy" },
  { tag: [t.number, t.bool, t.null, t.keyword, t.atom, t.self], class: "text-st-degraded" },
  { tag: [t.comment, t.meta, t.docString], class: "text-ink-3" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.typeName, t.className], class: "text-accent" },
]);

/** 글 전체를 한 번에 읽어 줄마다 색칠한 조각으로 나눈다. */
export function colorLines(code: string, parser: Parser): Span[][] {
  const out: Span[][] = [[]];
  highlightCode(
    code,
    parser.parse(code),
    highlighter,
    (text, cls) => out.at(-1)?.push({ text, cls }),
    () => out.push([]),
  );
  return out;
}

type Row = { l: string; kind: string };

// 이보다 긴 diff 는 색칠하지 않는다 (읽기만 느려진다)
const MAX = 200_000;

/**
 * diff 줄마다 색칠한 조각. 새 쪽(같은 줄 + 더한 줄)과 옛 쪽(같은 줄 + 지운 줄)을 각각 한 글로 읽어서
 * 여러 줄에 걸친 문법(YAML 들여쓰기, 여러 줄 문자열)도 맞게 칠한다. 머리 줄은 null.
 */
export function colorDiff(rows: readonly Row[], parser: Parser): (Span[] | null)[] {
  const out: (Span[] | null)[] = rows.map(() => null);
  const size = rows.reduce((n, r) => n + r.l.length, 0);
  if (size > MAX) return out;
  const side = (keep: (k: string) => boolean, write: (k: string) => boolean) => {
    const at = rows.flatMap((r, i) => (keep(r.kind) ? [{ r, i }] : []));
    const lines = colorLines(at.map(({ r }) => r.l.slice(1)).join("\n"), parser);
    at.forEach(({ r, i }, k) => {
      if (write(r.kind)) out[i] = lines[k] ?? null;
    });
  };
  side((k) => k === "same" || k === "add", () => true);
  side((k) => k === "same" || k === "del", (k) => k === "del");
  return out;
}

/** 파일 경로에 맞는 문법을 받아 diff 를 색칠한다. 받기 전과 모르는 언어는 null. */
export function useDiffColors(path: string | undefined, rows: readonly Row[]): (Span[] | null)[] | null {
  const lang = path ? langOf(path) : null;
  const [got, setGot] = useState<{ lang: Lang; parser: Parser } | null>(null);
  useEffect(() => {
    if (!lang) return;
    let live = true;
    loadParser(lang)
      .then((parser) => {
        if (live) setGot({ lang, parser });
      })
      .catch(() => {
        // 문법을 못 받으면 색 없이 보인다
      });
    return () => {
      live = false;
    };
  }, [lang]);
  return useMemo(
    () => (got && got.lang === lang ? colorDiff(rows, got.parser) : null),
    [got, lang, rows],
  );
}

