/**
 * AC5 (Detect -> Relate -> Time-Travel continuity) — selecting a failing
 * resource from the Detect step (an incident) carries the selection context
 * into the Graph (Relate) view and the time-travel frame without manual
 * re-navigation.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";

import { KubeScopeProvider, useKubeScope } from "@/lib/kubescope-store";
import { incidents } from "@/lib/kubescope-data";

const INCIDENT = incidents[0];

function FlowHarness() {
  const { centerTab, selectedId, focusIncident } = useKubeScope();
  return (
    <div>
      <span data-testid="tab">{centerTab}</span>
      <span data-testid="selected">{selectedId ?? ""}</span>
      <button onClick={() => focusIncident(INCIDENT)}>focus incident</button>
    </div>
  );
}

afterEach(cleanup);

describe("Detect -> Relate handoff — AC5", () => {
  it("focusing an incident switches to the graph view and carries selection", () => {
    render(
      <KubeScopeProvider>
        <FlowHarness />
      </KubeScopeProvider>,
    );

    // Detect step starts on the overview tab with no selection.
    expect(screen.getByTestId("tab").textContent).toBe("overview");
    expect(screen.getByTestId("selected").textContent).toBe("");

    fireEvent.click(screen.getByText("focus incident"));

    // Relate step: the same selection is now active in the graph view.
    expect(screen.getByTestId("tab").textContent).toBe("graph");
    expect(screen.getByTestId("selected").textContent).toBe(INCIDENT.rootResource);
  });
});
