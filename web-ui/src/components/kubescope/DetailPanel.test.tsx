/**
 * AC3 (noise demotion) — DetailPanel metadata is grouped into collapsible
 * sections with copy-to-clipboard, instead of a flat raw dump.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { useEffect } from "react";

import { KubeScopeProvider, useKubeScope } from "@/lib/kubescope-store";
import { events } from "@/lib/kubescope-data";
import { DetailPanel } from "./DetailPanel";

// A real resource id that has at least one event (so metadata is populated).
const SELECTED_ID = events[0].uid;

function SelectAndRender({ id }: { id: string }) {
  const { setSelectedId } = useKubeScope();
  useEffect(() => {
    setSelectedId(id);
  }, [id, setSelectedId]);
  return <DetailPanel />;
}

function renderPanelOnMetadata(id = SELECTED_ID) {
  render(
    <KubeScopeProvider>
      <SelectAndRender id={id} />
    </KubeScopeProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^metadata$/i }));
}

afterEach(cleanup);

describe("DetailPanel metadata — AC3 grouped & collapsible", () => {
  it("renders an Identity section header instead of a flat dump", () => {
    renderPanelOnMetadata();
    expect(screen.getByRole("button", { name: /identity/i })).toBeInTheDocument();
    // The uid key/value row is present under Identity.
    expect(screen.getByText("uid")).toBeInTheDocument();
    expect(screen.getByText(SELECTED_ID)).toBeInTheDocument();
  });

  it("section headers are expandable/collapsible (aria-expanded toggles)", () => {
    renderPanelOnMetadata();
    const identity = screen.getByRole("button", { name: /identity/i });
    expect(identity).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(identity);
    expect(identity).toHaveAttribute("aria-expanded", "false");
    // Collapsing hides the uid value.
    expect(screen.queryByText(SELECTED_ID)).not.toBeInTheDocument();
  });

  it("exposes a copy-to-clipboard control with an accessible label", () => {
    renderPanelOnMetadata();
    expect(screen.getByRole("button", { name: /copy uid/i })).toBeInTheDocument();
  });
});
