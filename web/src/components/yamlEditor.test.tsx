import { useState } from "react";
import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { foldedRanges } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { parse } from "yaml";
import { CREATE_KINDS } from "../lib/changeKinds";
import { createExample } from "../lib/createExamples";
import CodeEditor from "./CodeEditor";

vi.unmock("./CodeEditor");

// jsdom 에는 글자의 위치를 재는 기능이 없다.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

const TEXT = "kind: Pod\nmetadata:\n  name: a\nspec:\n  x:\n    y: 1\n";
const viewOf = (label: string) => {
  const v = EditorView.findFromDOM(screen.getByLabelText(label));
  if (!v) throw new Error("편집기가 없다");
  return v;
};

it("고친 글을 알리고, 되돌아온 같은 글로 커서를 옮기지 않는다", async () => {
  const onChange = vi.fn();
  function Page() {
    const [text, setText] = useState(TEXT);
    return (
      <>
        <button onClick={() => setText("kind: Job\n")}>바꾸기</button>
        <CodeEditor label="글" value={text} onChange={(v) => { onChange(v); setText(v); }} />
      </>
    );
  }
  render(<Page />);
  const v = viewOf("글");
  const at = TEXT.indexOf("Pod");
  v.dispatch({ changes: { from: at, insert: "X" }, selection: { anchor: at + 1 } });
  expect(onChange).toHaveBeenLastCalledWith(TEXT.replace("Pod", "XPod"));
  await Promise.resolve();
  expect(v.state.selection.main.head).toBe(at + 1);
  await userEvent.setup().click(screen.getByRole("button", { name: "바꾸기" }));
  expect(v.state.doc.toString()).toBe("kind: Job\n");
});

it("모두 접고 펼친다", async () => {
  const user = userEvent.setup();
  render(<CodeEditor label="글" value={TEXT} readOnly />);
  const folded = () => foldedRanges(viewOf("글").state).size;
  expect(folded()).toBe(0);
  await user.click(screen.getByRole("button", { name: "모두 접기" }));
  expect(folded()).toBeGreaterThan(0);
  expect(viewOf("글").contentDOM.textContent).not.toContain("y: 1");
  await user.click(screen.getByRole("button", { name: "모두 펼치기" }));
  expect(folded()).toBe(0);
});

it("처음에 고른 맨 위 키만 접어 둔다", () => {
  const text = "kind: Pod\nspec:\n  x: 1\nstatus:\n  phase: Running\n  podIP: 10.0.0.1\n";
  render(<CodeEditor label="글" value={text} readOnly fold={["status"]} />);
  const v = viewOf("글");
  expect(foldedRanges(v.state).size).toBe(1);
  expect(v.contentDOM.textContent).toContain("x: 1");
  expect(v.contentDOM.textContent).not.toContain("phase: Running");
});

it("읽기만 할 때는 고칠 수 없지만 키보드로 들어올 수 있다", () => {
  const { rerender } = render(<CodeEditor label="글" value={TEXT} readOnly />);
  expect(viewOf("글").state.readOnly).toBe(true);
  expect(screen.getByLabelText("글")).toHaveAttribute("contenteditable", "false");
  expect(screen.getByLabelText("글")).toHaveAttribute("tabindex", "0");
  rerender(<CodeEditor label="글" value={TEXT} />);
  expect(viewOf("글").state.readOnly).toBe(false);
});

it("예시는 모두 바른 YAML 이고 고른 종류와 네임스페이스로 만든다", () => {
  for (const kind of CREATE_KINDS) {
    expect(parse(createExample(kind, "shop")), kind).toMatchObject({ kind, metadata: { name: "my-app", namespace: "shop" } });
    expect(parse(createExample(kind, "")).metadata.namespace).toBe("");
  }
});

it("추천을 흐린 글씨로 보이고, Tab 으로 넣으며, 입력한 글로 좁힌다", async () => {
  const { startCompletion, completionStatus, currentCompletions } = await import("@codemirror/autocomplete");
  const { waitFor } = await import("@testing-library/react");
  const onChange = vi.fn();
  const complete = (text: string, pos: number) => {
    const typed = /\S*$/.exec(text.slice(0, pos))?.[0] ?? "";
    return { from: pos - typed.length, options: [{ label: "demo", detail: "네임스페이스" }, { label: "default" }, { label: "shop" }] };
  };
  render(<CodeEditor label="정책" value="namespace: " format="yaml" complete={complete} onChange={onChange} />);
  const v = viewOf("정책");
  v.focus();
  v.dispatch({ selection: { anchor: 11 } });
  startCompletion(v);
  await waitFor(() => expect(completionStatus(v.state)).toBe("active"));
  expect(document.querySelector(".cm-ghost")?.textContent).toBe("demo");
  v.dispatch({ changes: { from: 11, insert: "de" }, selection: { anchor: 13 }, userEvent: "input.type" });
  await waitFor(() => expect(currentCompletions(v.state).map((c) => c.label)).toEqual(["demo", "default"]));
  await waitFor(() => expect(document.querySelector(".cm-ghost")?.textContent).toBe("mo"));
  v.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
  await waitFor(() => expect(v.state.doc.toString()).toBe("namespace: demo"));
  expect(onChange).toHaveBeenLastCalledWith("namespace: demo");
});

it("검사가 찾은 것을 편집기에 넣고, 막대에 수를 알리며 누르면 목록을 연다", async () => {
  const { forceLinting, diagnosticCount } = await import("@codemirror/lint");
  const { waitFor } = await import("@testing-library/react");
  const lint = (text: string) => {
    const i = text.indexOf("x:");
    return i < 0 ? [] : [{ from: i, to: i + 1, severity: "warning" as const, message: "`x` 는 이 자리에 없는 칸입니다" }];
  };
  render(<CodeEditor label="리소스" value={TEXT} lint={lint} />);
  const v = viewOf("리소스");
  forceLinting(v);
  await waitFor(() => expect(diagnosticCount(v.state)).toBe(1));
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "확인할 곳 1" }));
  expect(document.querySelector(".cm-panel-lint")?.textContent).toContain("이 자리에 없는 칸");
  v.dispatch({ changes: { from: TEXT.indexOf("x:"), to: TEXT.indexOf("x:") + 1, insert: "z" } });
  forceLinting(v);
  await waitFor(() => expect(screen.getByText("문제 없음")).toBeInTheDocument());
});

it("jump 로 그 자리에 커서를 두고, 같은 자리라도 n 이 바뀌면 다시 간다", async () => {
  const { rerender } = render(<CodeEditor label="글" value={TEXT} jump={{ pos: TEXT.indexOf("y: 1"), n: 1 }} />);
  const v = viewOf("글");
  expect(v.state.selection.main.head).toBe(TEXT.indexOf("y: 1"));
  v.dispatch({ selection: { anchor: 0 } });
  rerender(<CodeEditor label="글" value={TEXT} jump={{ pos: TEXT.indexOf("y: 1"), n: 2 }} />);
  expect(v.state.selection.main.head).toBe(TEXT.indexOf("y: 1"));
});
