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
