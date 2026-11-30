/**
 * Sub-AC 2.2b: Runtime theme toggle test
 *
 * Verifies:
 * 1. The theme toggle button activates dark mode by setting
 *    [data-theme='dark'] on <html> (document.documentElement).
 * 2. The .dark class is added to <html> simultaneously (Tailwind dark: variant).
 * 3. Sampled KubeScope surface token CSS variables resolve to dark values
 *    (no light-theme values remain after switching to dark).
 * 4. Toggling back to light removes [data-theme='dark'] and the .dark class.
 * 5. The user's preference is persisted to localStorage.
 *
 * Token color verification uses an injected <style> block so jsdom can
 * cascade CSS custom property values via getComputedStyle.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { TopBar } from "@/components/kubescope/TopBar";
import { KubeScopeProvider } from "@/lib/kubescope-store";

// ── CSS injection for color sampling ─────────────────────────────────────────
// We inject the KubeScope surface token values that match styles.css so that
// jsdom can evaluate [data-theme='dark'] → CSS variable cascade.
const LIGHT_BG_BASE = "#ffffff";
const DARK_BG_BASE = "#0d1117";
const LIGHT_BG_SURFACE = "#f6f8fa";
const DARK_BG_SURFACE = "#161b22";
const LIGHT_TEXT_PRIMARY = "#1f2328";
const DARK_TEXT_PRIMARY = "#e6edf3";

let injectedStyle: HTMLStyleElement | null = null;

function injectTokenStyles() {
  const style = document.createElement("style");
  style.id = "ks-test-tokens";
  style.textContent = `
    :root {
      --ks-bg-base: ${LIGHT_BG_BASE};
      --ks-bg-surface: ${LIGHT_BG_SURFACE};
      --ks-text-primary: ${LIGHT_TEXT_PRIMARY};
    }
    .dark,
    [data-theme='dark'] {
      --ks-bg-base: ${DARK_BG_BASE};
      --ks-bg-surface: ${DARK_BG_SURFACE};
      --ks-text-primary: ${DARK_TEXT_PRIMARY};
    }
  `;
  document.head.appendChild(style);
  injectedStyle = style;
}

function removeTokenStyles() {
  if (injectedStyle) {
    document.head.removeChild(injectedStyle);
    injectedStyle = null;
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const root = () => document.documentElement;

function getToken(varName: string): string {
  return window.getComputedStyle(root()).getPropertyValue(varName).trim();
}

function renderTopBar() {
  return render(
    <KubeScopeProvider>
      <TopBar />
    </KubeScopeProvider>,
  );
}

function getToggleButton() {
  // The button has an aria-label that contains "mode"
  return screen.getByRole("button", { name: /switch to (dark|light) mode/i });
}

// ── Setup / teardown ─────────────────────────────────────────────────────────

beforeEach(() => {
  // Start each test from a clean light-mode baseline so we can test the
  // light→dark toggle path (which matches the AC requirement: "selecting dark
  // mode applies [data-theme='dark']").
  localStorage.setItem("ks-theme", "light");

  // Clear any residual dark-mode attributes from the document root.
  root().classList.remove("dark");
  root().removeAttribute("data-theme");

  // Inject test CSS token definitions.
  injectTokenStyles();
});

afterEach(() => {
  cleanup();
  removeTokenStyles();
  localStorage.removeItem("ks-theme");
  root().classList.remove("dark");
  root().removeAttribute("data-theme");
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("Theme toggle — Sub-AC 2.2b", () => {
  it("renders a theme toggle button with an accessible aria-label", () => {
    renderTopBar();
    const btn = getToggleButton();
    expect(btn).toBeInTheDocument();
    // In light mode the button should say "Switch to dark mode"
    expect(btn).toHaveAttribute("aria-label", "Switch to dark mode");
  });

  it("clicking the toggle sets [data-theme='dark'] on the root element", () => {
    renderTopBar();
    // Baseline: no dark attribute (light mode from beforeEach)
    expect(root().getAttribute("data-theme")).not.toBe("dark");

    fireEvent.click(getToggleButton());

    expect(root().getAttribute("data-theme")).toBe("dark");
  });

  it("clicking the toggle adds the .dark class to the root element", () => {
    renderTopBar();
    expect(root().classList.contains("dark")).toBe(false);

    fireEvent.click(getToggleButton());

    expect(root().classList.contains("dark")).toBe(true);
  });

  it("sampled surface colors resolve to dark token values after activating dark mode", () => {
    renderTopBar();

    // Light mode baseline: --ks-bg-base should be the light value.
    expect(getToken("--ks-bg-base")).toBe(LIGHT_BG_BASE);
    expect(getToken("--ks-bg-surface")).toBe(LIGHT_BG_SURFACE);
    expect(getToken("--ks-text-primary")).toBe(LIGHT_TEXT_PRIMARY);

    // Activate dark mode.
    fireEvent.click(getToggleButton());

    // All sampled tokens must now match dark values — no light values remain.
    expect(getToken("--ks-bg-base")).toBe(DARK_BG_BASE);
    expect(getToken("--ks-bg-surface")).toBe(DARK_BG_SURFACE);
    expect(getToken("--ks-text-primary")).toBe(DARK_TEXT_PRIMARY);
  });

  it("no light-theme values remain on the root after switching to dark", () => {
    renderTopBar();
    fireEvent.click(getToggleButton());

    // Explicitly assert each light value is absent.
    expect(getToken("--ks-bg-base")).not.toBe(LIGHT_BG_BASE);
    expect(getToken("--ks-bg-surface")).not.toBe(LIGHT_BG_SURFACE);
    expect(getToken("--ks-text-primary")).not.toBe(LIGHT_TEXT_PRIMARY);
  });

  it("toggling back to light removes [data-theme='dark'] and .dark class", () => {
    renderTopBar();

    // Switch to dark.
    fireEvent.click(getToggleButton());
    expect(root().getAttribute("data-theme")).toBe("dark");
    expect(root().classList.contains("dark")).toBe(true);

    // Switch back to light.
    fireEvent.click(getToggleButton());
    expect(root().getAttribute("data-theme")).toBe("light");
    expect(root().classList.contains("dark")).toBe(false);
  });

  it("persists the selected dark theme to localStorage", () => {
    renderTopBar();
    fireEvent.click(getToggleButton());

    expect(localStorage.getItem("ks-theme")).toBe("dark");
  });

  it("persists the selected light theme to localStorage after toggling back", () => {
    // Start from default dark (no stored preference).
    localStorage.removeItem("ks-theme");
    root().classList.add("dark");
    root().setAttribute("data-theme", "dark");

    renderTopBar();

    // First toggle: dark → light.
    fireEvent.click(getToggleButton());
    expect(localStorage.getItem("ks-theme")).toBe("light");
  });

  it("aria-label updates to reflect the active mode after toggling", () => {
    renderTopBar();
    // Light → dark toggle button says "Switch to dark mode"
    expect(getToggleButton()).toHaveAttribute("aria-label", "Switch to dark mode");

    fireEvent.click(getToggleButton());
    // After switching to dark, button now says "Switch to light mode"
    expect(getToggleButton()).toHaveAttribute("aria-label", "Switch to light mode");
  });
});
