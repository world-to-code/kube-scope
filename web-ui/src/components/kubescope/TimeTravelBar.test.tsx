import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { TimeTravelBar } from "@/components/kubescope/TimeTravelBar";
import { KubeScopeProvider } from "@/lib/kubescope-store";
import { frames, fmtTime } from "@/lib/kubescope-data";

function renderBar() {
  return render(
    <KubeScopeProvider>
      <TimeTravelBar />
    </KubeScopeProvider>,
  );
}

describe("TimeTravelBar", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    cleanup();
  });

  // Unique, per-frame sparkline title (frame labels can repeat across frames).
  const sparkTitle = (i: number) =>
    `${fmtTime(frames[i].at)} · ${frames[i].errorCount} error / ${frames[i].degradedCount} degraded`;

  it("starts on the last frame and shows its counter and time", () => {
    renderBar();
    const last = frames[frames.length - 1];
    expect(screen.getByText(`frame ${frames.length}/${frames.length}`)).toBeInTheDocument();
    expect(screen.getAllByText(fmtTime(last.at)).length).toBeGreaterThan(0);
  });

  it("slider reflects the full frame range", () => {
    renderBar();
    const slider = screen.getByRole("slider") as HTMLInputElement;
    expect(slider.min).toBe("0");
    expect(slider.max).toBe(String(frames.length - 1));
    expect(slider.value).toBe(String(frames.length - 1));
  });

  it("scrubbing the slider updates the displayed frame across frames", () => {
    renderBar();
    const slider = screen.getByRole("slider") as HTMLInputElement;

    frames.forEach((frame, i) => {
      fireEvent.change(slider, { target: { value: String(i) } });
      expect(slider.value).toBe(String(i));
      expect(screen.getByText(`frame ${i + 1}/${frames.length}`)).toBeInTheDocument();
      expect(screen.getAllByText(fmtTime(frame.at)).length).toBeGreaterThan(0);
    });
  });

  it("clicking a frame marker jumps to that frame", () => {
    renderBar();
    const targetIdx = 2;
    fireEvent.click(screen.getByTitle(sparkTitle(targetIdx)));
    expect(screen.getByText(`frame ${targetIdx + 1}/${frames.length}`)).toBeInTheDocument();
  });

  it("play toggles to pause and auto-advances frames over time", () => {
    renderBar();
    // Start at a known earlier frame.
    fireEvent.click(screen.getByTitle(sparkTitle(0)));
    expect(screen.getByText("frame 1/" + frames.length)).toBeInTheDocument();

    const playBtn = screen.getByRole("button", { name: /play/i });
    fireEvent.click(playBtn);
    // Now showing pause control.
    expect(screen.getByRole("button", { name: /pause/i })).toBeInTheDocument();

    // Advance one interval tick (1200ms).
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(screen.getByText("frame 2/" + frames.length)).toBeInTheDocument();
  });

  it("manually scrubbing stops playback", () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: /play/i }));
    expect(screen.getByRole("button", { name: /pause/i })).toBeInTheDocument();

    const slider = screen.getByRole("slider");
    fireEvent.change(slider, { target: { value: "1" } });
    // Back to play control => playback paused.
    expect(screen.getByRole("button", { name: /play/i })).toBeInTheDocument();
  });
});
