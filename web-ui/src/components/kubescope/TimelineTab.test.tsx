/**
 * AC3 (noise demotion) — TimelineTab shows concise one-line event summaries
 * with a copy-to-clipboard control and is accessible (axe).
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { axe } from "vitest-axe";

import { KubeScopeProvider } from "@/lib/kubescope-store";
import { TimelineTab } from "./TimelineTab";

function renderTimeline() {
  return render(
    <KubeScopeProvider>
      <TimelineTab />
    </KubeScopeProvider>,
  );
}

afterEach(cleanup);

describe("TimelineTab event cards — AC3", () => {
  it("offers a copy-to-clipboard control for event messages", () => {
    renderTimeline();
    const copyButtons = screen.getAllByRole("button", {
      name: /copy event message/i,
    });
    expect(copyButtons.length).toBeGreaterThan(0);
  });

  it("truncates messages to a concise one-line summary (line-clamp)", () => {
    const { container } = renderTimeline();
    const messages = container.querySelectorAll("p.line-clamp-1");
    expect(messages.length).toBeGreaterThan(0);
    // The full text remains available via the title attribute.
    expect(messages[0].getAttribute("title")).toBeTruthy();
  });

  it("has no axe accessibility violations", async () => {
    const { container } = renderTimeline();
    expect(await axe(container)).toHaveNoViolations();
  });
});
