import { useEffect, useRef, useState } from "react";
import { acceptCompletion, autocompletion, completionStatus, selectedCompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import { codeFolding, ensureSyntaxTree, foldAll, foldable, foldEffect, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting, unfoldAll } from "@codemirror/language";
import { linter, lintGutter, openLintPanel, type Diagnostic } from "@codemirror/lint";
import { search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { indentationMarkers } from "@replit/codemirror-indentation-markers";
import type { EditorProps } from "./YamlEditor";

const colors = HighlightStyle.define([
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: "var(--accent)", fontWeight: "600" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--st-healthy)" },
  { tag: [tags.number, tags.bool, tags.null, tags.keyword], color: "var(--st-degraded)" },
  { tag: [tags.comment, tags.meta], color: "var(--ink-3)" },
]);

// 색은 화면의 변수를 쓰므로 어두운 화면에서도 그대로 맞는다.
const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "13px", color: "var(--ink)", backgroundColor: "var(--surface)" },
  "&.cm-focused": { outline: "2px solid var(--accent)", outlineOffset: "-2px" },
  ".cm-scroller": { fontFamily: '"IBM Plex Mono", ui-monospace, Menlo, "Wanted Sans Variable", monospace', lineHeight: "1.6", overflow: "auto" },
  ".cm-content": { caretColor: "var(--ink)" },
  ".cm-cursor": { borderLeftColor: "var(--ink)" },
  ".cm-gutters": { backgroundColor: "var(--raised)", color: "var(--ink-3)", borderRight: "1px solid var(--line)" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--accent) 8%, transparent)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--accent) 28%, transparent)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--accent-soft)", color: "var(--accent)", border: "none", padding: "0 6px" },
  ".cm-foldGutter .cm-gutterElement": { cursor: "pointer", padding: "0 4px" },
  ".cm-panels": { backgroundColor: "var(--raised)", color: "var(--ink)" },
  ".cm-textfield, .cm-button": { backgroundColor: "var(--surface)", backgroundImage: "none", color: "var(--ink)", border: "1px solid var(--line-strong)" },
  ".cm-searchMatch": { backgroundColor: "var(--st-degraded-soft)" },
  ".cm-searchMatch-selected": { outline: "1px solid var(--st-degraded)" },
  ".cm-ghost": { color: "var(--ink-3)", opacity: "0.75", pointerEvents: "none" },
  ".cm-tooltip": { backgroundColor: "var(--surface)", color: "var(--ink)", border: "1px solid var(--line-strong)", borderRadius: "6px", boxShadow: "0 6px 20px rgb(0 0 0 / 0.18)" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "inherit", maxHeight: "16em" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "3px 8px" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--accent-soft)", color: "var(--ink)" },
  ".cm-completionDetail": { color: "var(--ink-3)", fontStyle: "normal", marginLeft: "1em" },
  ".cm-completionMatchedText": { textDecoration: "none", fontWeight: "700", color: "var(--accent)" },
  ".cm-diagnostic": { padding: "4px 8px", fontFamily: '"Wanted Sans Variable", sans-serif' },
  ".cm-diagnostic-error": { borderLeft: "4px solid var(--st-error)" },
  ".cm-diagnostic-warning": { borderLeft: "4px solid var(--st-degraded)" },
  ".cm-diagnostic-info": { borderLeft: "4px solid var(--accent)" },
  ".cm-panel.cm-panel-lint ul [aria-selected]": { backgroundColor: "var(--accent-soft)", color: "var(--ink)" },
});

class Ghost extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: Ghost) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-ghost";
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.text;
    return span;
  }
}

/** 고른 추천이 지금 입력한 글로 시작하면 남은 부분을 커서 뒤에 흐리게 보여 준다. */
function ghostAt(view: EditorView): DecorationSet {
  if (completionStatus(view.state) !== "active") return Decoration.none;
  const chosen = selectedCompletion(view.state);
  if (!chosen) return Decoration.none;
  const text = typeof chosen.apply === "string" ? chosen.apply : chosen.label;
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  const typed = /[\w.*/"'-]*$/.exec(line.text.slice(0, head - line.from))?.[0] ?? "";
  if (!text.toLowerCase().startsWith(typed.toLowerCase()) || text.length === typed.length) return Decoration.none;
  return Decoration.set([Decoration.widget({ widget: new Ghost(text.slice(typed.length)), side: 1 }).range(head)]);
}

const ghost = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = ghostAt(view);
    }
    update(u: ViewUpdate) {
      this.decorations = ghostAt(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

type Complete = NonNullable<EditorProps["complete"]>;

/** 추천: 목록, 흐린 글씨, Tab 으로 넣기. 추천 함수는 바뀔 수 있어 ref 로 부른다. */
function completion(get: () => Complete | undefined): Extension {
  const source = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const fn = get();
    if (!fn) return null;
    const r = await fn(ctx.state.doc.toString(), ctx.pos);
    if (!r || ctx.aborted) return null;
    return {
      from: r.from,
      // 준 순서를 지킨다 (모든 네임스페이스 "*" 가 맨 앞 등). 편집기는 맞는 정도가 같으면 이름 순으로 정렬한다.
      options: r.options.map((o, i) => ({ label: o.label, boost: 99 - Math.min(i, 198), ...(o.detail ? { detail: o.detail } : {}), ...(o.apply ? { apply: o.apply } : {}) })),
    };
  };
  return [
    autocompletion({ override: [source], activateOnTyping: true, icons: false, closeOnBlur: true, maxRenderedOptions: 60 }),
    ghost,
    Prec.highest(keymap.of([{ key: "Tab", run: acceptCompletion }])),
  ];
}

type Lint = NonNullable<EditorProps["lint"]>;
type Found = { error: number; warning: number; info: number };

/** 검사: 멈추고 0.5초 뒤 밑줄과 줄 옆 표시. 검사 함수는 바뀔 수 있어 ref 로 부른다. 찾은 수는 막대에 알린다. */
function lintWith(get: () => Lint | undefined, report: (f: Found) => void): Extension {
  return [
    linter(
      async (view): Promise<Diagnostic[]> => {
        const fn = get();
        if (!fn) return [];
        const len = view.state.doc.length;
        const found = await fn(view.state.doc.toString());
        const out = found.map((i) => ({ from: Math.min(i.from, len), to: Math.min(i.to, len), severity: i.severity, message: i.message }));
        report({
          error: out.filter((d) => d.severity === "error").length,
          warning: out.filter((d) => d.severity === "warning").length,
          info: out.filter((d) => d.severity === "info").length,
        });
        return out;
      },
      { delay: 500 },
    ),
    lintGutter(),
  ];
}

const korean = EditorState.phrases.of({
  Find: "찾기", Replace: "바꾸기", next: "다음", previous: "이전", all: "모두", "match case": "대소문자 구분", "by word": "단어 단위", regexp: "정규식",
  replace: "바꾸기", "replace all": "모두 바꾸기", close: "닫기", Diagnostics: "검사 결과", "No diagnostics": "문제 없음", "Fold line": "접기", "Unfold line": "펼치기", "folded code": "접은 내용", unfold: "펼치기",
});

const access = (readOnly: boolean) => [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
const BUTTON = "inline-flex h-7 items-center rounded-md border border-line-strong bg-surface px-2 text-xs font-bold text-ink hover:bg-raised";

/** 접기, 들여쓰기 선, 줄 번호, 찾기(Ctrl+F)가 있는 YAML 편집기. YamlEditor 로 불러서 쓴다. */
/** 맨 위(들여쓰기 없는) 키 가운데 keys 에 든 것을 접는다. 문법 나무를 끝까지 만든 뒤에 접을 수 있는 범위를 묻는다. */
function foldTopKeys(view: EditorView, keys: readonly string[]) {
  if (keys.length === 0) return;
  const state = view.state;
  ensureSyntaxTree(state, state.doc.length, 200);
  const effects = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const key = /^([A-Za-z][\w.-]*):\s*$/.exec(line.text)?.[1];
    if (!key || !keys.includes(key)) continue;
    const range = foldable(state, line.from, line.to);
    if (range) effects.push(foldEffect.of(range));
  }
  if (effects.length) view.dispatch({ effects });
}

export default function CodeEditor({ label, value, onChange, readOnly = false, format = "yaml", complete, lint, jump, fold }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const changed = useRef(onChange);
  const mode = useRef(new Compartment());
  const first = useRef({ label, value, readOnly, format, completes: complete !== undefined, lints: lint !== undefined, fold: fold ?? [] });
  const completeRef = useRef(complete);
  const lintRef = useRef(lint);
  const [found, setFound] = useState<Found | null>(null);
  useEffect(() => {
    changed.current = onChange;
  }, [onChange]);
  useEffect(() => {
    completeRef.current = complete;
  }, [complete]);
  useEffect(() => {
    lintRef.current = lint;
  }, [lint]);

  useEffect(() => {
    if (!host.current) return;
    const start = first.current;
    const made = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: start.value,
        extensions: [
          lineNumbers(),
          foldGutter({ openText: "▾", closedText: "▸" }),
          codeFolding({ placeholderText: "⋯" }),
          history(),
          drawSelection(),
          indentOnInput(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          indentUnit.of("  "),
          EditorState.tabSize.of(2),
          start.format === "yaml" ? yaml() : [],
          syntaxHighlighting(colors),
          start.completes ? completion(() => completeRef.current) : [],
          start.lints ? lintWith(() => lintRef.current, setFound) : [],
          indentationMarkers({ thickness: 1, activeThickness: 2, colors: { light: "var(--line-strong)", dark: "var(--line-strong)", activeLight: "var(--accent)", activeDark: "var(--accent)" } }),
          search({ top: true }),
          keymap.of([...searchKeymap, ...foldKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
          // 읽기만 할 때도 키보드로 들어와서 움직이고 찾을 수 있어야 한다.
          EditorView.contentAttributes.of({ "aria-label": start.label, tabindex: "0", spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) changed.current?.(u.state.doc.toString());
          }),
          mode.current.of(access(start.readOnly)),
          korean,
          theme,
        ],
      }),
    });
    view.current = made;
    foldTopKeys(made, start.fold);
    return () => {
      view.current = null;
      made.destroy();
    };
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: mode.current.reconfigure(access(readOnly)) });
  }, [readOnly]);
  useEffect(() => {
    const v = view.current;
    // 입력한 것이 그대로 돌아온 것이면 건드리지 않는다: 커서와 접은 곳이 사라진다.
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);
  useEffect(() => {
    const v = view.current;
    if (!v || !jump) return;
    const pos = Math.min(Math.max(0, jump.pos), v.state.doc.length);
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    v.focus();
  }, [jump]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-raised px-2 py-1.5">
        <button type="button" className={BUTTON} onClick={() => view.current && foldAll(view.current)}>
          모두 접기
        </button>
        <button type="button" className={BUTTON} onClick={() => view.current && unfoldAll(view.current)}>
          모두 펼치기
        </button>
        <span className="text-xs text-ink-3">
          찾기 Ctrl+F{readOnly ? "" : ", 편집기에서 나가기 Esc 누르고 Tab"}
          {complete && !readOnly ? ", 추천 받기 Ctrl+Space, 넣기 Tab" : ""}
        </span>
        {lint ? (
          <span aria-live="polite" className="ml-auto text-xs">
            {found && found.error + found.warning + found.info > 0 ? (
              <button
                type="button"
                className={`${BUTTON} ${found.error ? "text-st-error" : found.warning ? "text-st-degraded" : ""}`}
                onClick={() => view.current && openLintPanel(view.current)}
              >
                {[found.error ? `문법 ${found.error}` : "", found.warning ? `확인할 곳 ${found.warning}` : "", found.info ? `빠진 칸 ${found.info}` : ""].filter(Boolean).join(" · ")}
              </button>
            ) : found ? (
              <span className="text-st-healthy">문제 없음</span>
            ) : null}
          </span>
        ) : null}
      </div>
      <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
