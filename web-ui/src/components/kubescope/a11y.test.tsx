/**
 * AC6 (WCAG AA accessibility) — axe-core finds no accessibility violations on
 * the pillar chrome (TopBar, TimeTravelBar) or the DetailPanel.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { axe } from "vitest-axe";

import { KubeScopeProvider } from "@/lib/kubescope-store";
import { TopBar } from "./TopBar";
import { TimeTravelBar } from "./TimeTravelBar";
import { DetailPanel } from "./DetailPanel";

function renderWithStore(ui: React.ReactNode) {
  return render(<KubeScopeProvider>{ui}</KubeScopeProvider>);
}

afterEach(cleanup);

describe("Accessibility (axe) — AC6 WCAG AA", () => {
  it("TopBar has no axe violations", async () => {
    const { container } = renderWithStore(<TopBar />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("TimeTravelBar has no axe violations", async () => {
    const { container } = renderWithStore(<TimeTravelBar />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it("DetailPanel has no axe violations", async () => {
    const { container } = renderWithStore(<DetailPanel />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
