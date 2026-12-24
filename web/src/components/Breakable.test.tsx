import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Breakable } from "./Breakable";

describe("Breakable", () => {
  it(": 와 / 뒤에 줄 바꿈 자리를 두고 글은 그대로", () => {
    const { container } = render(<Breakable text="system:serviceaccount:argocd/argocd-server" />);
    expect(container.textContent).toBe("system:serviceaccount:argocd/argocd-server");
    expect(container.querySelectorAll("wbr")).toHaveLength(3);
  });
});
