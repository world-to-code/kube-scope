import { useEffect, useRef } from "react";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import { codeFolding, foldAll, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting, unfoldAll } from "@codemirror/language";
import { search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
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
});

const korean = EditorState.phrases.of({
  Find: "찾기", Replace: "바꾸기", next: "다음", previous: "이전", all: "모두", "match case": "대소문자 구분", "by word": "단어 단위", regexp: "정규식",
  replace: "바꾸기", "replace all": "모두 바꾸기", close: "닫기", "Fold line": "접기", "Unfold line": "펼치기", "folded code": "접은 내용", unfold: "펼치기",
});

const access = (readOnly: boolean) => [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
const BUTTON = "inline-flex h-7 items-center rounded-md border border-line-strong bg-surface px-2 text-xs font-bold text-ink hover:bg-raised";

/** 접기, 들여쓰기 선, 줄 번호, 찾기(Ctrl+F)가 있는 YAML 편집기. YamlEditor 로 불러서 쓴다. */
export default function CodeEditor({ label, value, onChange, readOnly = false }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const changed = useRef(onChange);
  const mode = useRef(new Compartment());
  const first = useRef({ label, value, readOnly });
  useEffect(() => {
    changed.current = onChange;
  }, [onChange]);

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
          yaml(),
          syntaxHighlighting(colors),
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

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-raised px-2 py-1.5">
        <button type="button" className={BUTTON} onClick={() => view.current && foldAll(view.current)}>
          모두 접기
        </button>
        <button type="button" className={BUTTON} onClick={() => view.current && unfoldAll(view.current)}>
          모두 펼치기
        </button>
        <span className="text-xs text-ink-3">찾기 Ctrl+F{readOnly ? "" : ", 편집기에서 나가기 Esc 누르고 Tab"}</span>
      </div>
      <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
    </div>
  );
}
