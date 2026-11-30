/**
 * Sub-AC 1: Type Scale Token System Verification
 *
 * This test suite verifies:
 * 1. No hardcoded pixel font sizes (text-[Npx]) remain in any pillar component.
 * 2. Every pillar component uses at least one ks-text-* token class.
 * 3. The CSS token definitions exist in styles.css.
 * 4. The emphasis hierarchy is preserved (resource names at heading level,
 *    metadata at caption level).
 */

import { readFileSync } from "fs";
import { resolve, join } from "path";
import { describe, it, expect } from "vitest";

const COMPONENT_DIR = resolve(__dirname, ".");
const STYLES_FILE = resolve(__dirname, "../../styles.css");

const PILLAR_COMPONENTS = [
  "ClusterOverview.tsx",
  "DetailPanel.tsx",
  "GraphTab.tsx",
  "IncidentsPanel.tsx",
  "ResourceTree.tsx",
  "StatusDot.tsx",
  "TimeTravelBar.tsx",
  "TimelineTab.tsx",
  "TopBar.tsx",
];

// Regex that matches Tailwind arbitrary pixel font-size values like text-[10px]
const HARDCODED_PX_FONT_RE = /\btext-\[\d+px\]/;

// Regex that matches any of the ks-text-* token classes
const KS_TOKEN_RE = /\bks-text-(?:display|heading|body|label|caption)\b/;

// Expected CSS variable names that MUST appear in styles.css
const EXPECTED_CSS_VARS = [
  "--ks-fs-display",
  "--ks-fs-heading",
  "--ks-fs-body",
  "--ks-fs-label",
  "--ks-fs-caption",
];

// Expected utility class definitions in styles.css
const EXPECTED_UTILITY_CLASSES = [
  ".ks-text-display",
  ".ks-text-heading",
  ".ks-text-body",
  ".ks-text-label",
  ".ks-text-caption",
];

describe("Type scale token system", () => {
  it("styles.css defines all type scale CSS custom properties", () => {
    const css = readFileSync(STYLES_FILE, "utf-8");
    for (const varName of EXPECTED_CSS_VARS) {
      expect(css, `Missing CSS variable: ${varName}`).toContain(varName);
    }
  });

  it("styles.css defines all ks-text-* utility classes", () => {
    const css = readFileSync(STYLES_FILE, "utf-8");
    for (const className of EXPECTED_UTILITY_CLASSES) {
      expect(css, `Missing utility class: ${className}`).toContain(className);
    }
  });

  it("no hardcoded pixel font sizes remain in pillar components", () => {
    for (const file of PILLAR_COMPONENTS) {
      const content = readFileSync(join(COMPONENT_DIR, file), "utf-8");
      const lines = content.split("\n");
      const violations: string[] = [];

      lines.forEach((line, idx) => {
        if (HARDCODED_PX_FONT_RE.test(line)) {
          violations.push(`  line ${idx + 1}: ${line.trim()}`);
        }
      });

      expect(
        violations,
        `${file} still contains hardcoded pixel font sizes:\n${violations.join("\n")}`,
      ).toHaveLength(0);
    }
  });

  it("every pillar component uses ks-text-* token classes", () => {
    // StatusDot has only size-based utility (no text content tokens needed for
    // the StatusDot itself, but StatusBadge uses ks-text-label)
    for (const file of PILLAR_COMPONENTS) {
      const content = readFileSync(join(COMPONENT_DIR, file), "utf-8");
      const hasToken = KS_TOKEN_RE.test(content);
      expect(hasToken, `${file} does not use any ks-text-* token classes`).toBe(true);
    }
  });

  it("resource names use heading-level tokens (ClusterOverview)", () => {
    const content = readFileSync(join(COMPONENT_DIR, "ClusterOverview.tsx"), "utf-8");
    // Namespace name should be at heading level — the loudest text element
    expect(content).toMatch(/ks-text-heading/);
    // Incident count should be at display level
    expect(content).toMatch(/ks-text-display/);
  });

  it("resource names use heading-level tokens (DetailPanel)", () => {
    const content = readFileSync(join(COMPONENT_DIR, "DetailPanel.tsx"), "utf-8");
    // Resource name in the detail header should be heading-level
    expect(content).toMatch(/ks-text-heading/);
  });

  it("metadata uses caption-level tokens (quietest) in IncidentsPanel", () => {
    const content = readFileSync(join(COMPONENT_DIR, "IncidentsPanel.tsx"), "utf-8");
    // Timestamps and counts are metadata — should be caption
    expect(content).toMatch(/ks-text-caption/);
  });

  it("section headers use caption + semibold pattern", () => {
    const files = [
      "ClusterOverview.tsx",
      "IncidentsPanel.tsx",
      "TimelineTab.tsx",
      "ResourceTree.tsx",
      "DetailPanel.tsx",
    ];
    for (const file of files) {
      const content = readFileSync(join(COMPONENT_DIR, file), "utf-8");
      // Section headers pattern: ks-text-caption ... font-semibold ... uppercase tracking-widest
      const hasSectionHeader =
        /ks-text-caption[^"]*font-semibold/.test(content) ||
        /font-semibold[^"]*ks-text-caption/.test(content);
      expect(
        hasSectionHeader,
        `${file} — section headers should use ks-text-caption + font-semibold`,
      ).toBe(true);
    }
  });
});
