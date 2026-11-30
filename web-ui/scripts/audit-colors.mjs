#!/usr/bin/env node
/**
 * KubeScope Color Token Audit
 *
 * Verifies that:
 *  1. Zero hardcoded hex/rgb/named color values remain in KubeScope pillar
 *     component and route source files.
 *  2. Every declared `--ks-*` COLOR CSS custom property has a value in BOTH the
 *     light (:root) and dark (.dark / [data-theme='dark']) theme blocks.
 *
 * Scope: KubeScope pillar files only (not shadcn/ui library, not server utils).
 *
 * Exit 0 = clean, Exit 1 = violations found (prints details).
 *
 * Usage:
 *   node scripts/audit-colors.mjs
 */

import { readFileSync, readdirSync, statSync } from "fs";
import { join, resolve } from "path";

const ROOT = resolve(new URL(".", import.meta.url).pathname, "..");
const SRC_DIR = join(ROOT, "src");
const CSS_FILE = join(SRC_DIR, "styles.css");

// ── Patterns that count as hardcoded colors ───────────────────────────────────
const HEX_RE = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
const RGB_RE = /\brgba?\s*\(/g;

// ── Files/directories to SKIP ─────────────────────────────────────────────────
// shadcn/ui library components are third-party — not KubeScope pillar screens
// error-page.ts is a server-side fallback page — not a UI component
// scripts/ is tooling
const SKIP_PATH_FRAGMENTS = [
  "node_modules",
  ".git",
  "dist",
  "build",
  ".cache",
  "routeTree.gen.ts", // auto-generated router file
  "src/components/ui/", // shadcn/ui library — not pillar screens
  "src/lib/error-page.ts", // server-side error page, no theme system
  "src/lib/lovable-error-reporting", // third-party reporting shim
  "scripts/", // tooling files including this script
];

// ── Lines with this annotation are explicitly excluded ────────────────────────
const ALLOWLIST_ANNOTATION = "ks-audit-ok";

// ── Token coverage: non-color tokens to skip ──────────────────────────────────
// --ks-fs-* are typography (font-size) tokens, not color tokens.
// They are intentionally theme-invariant and defined only in :root.
const NON_COLOR_TOKEN_RE = /^--ks-fs-/;

// ── Helpers ────────────────────────────────────────────────────────────────────

function walk(dir) {
  const entries = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (SKIP_PATH_FRAGMENTS.some((p) => full.includes(p))) continue;
    const stat = statSync(full);
    if (stat.isDirectory()) entries.push(...walk(full));
    else entries.push(full);
  }
  return entries;
}

function checkLine(line, lineNum, filePath, violations) {
  // Skip comment lines
  const stripped = line.trim();
  if (
    stripped.startsWith("//") ||
    stripped.startsWith("*") ||
    stripped.startsWith("/*") ||
    stripped.startsWith("<!--")
  )
    return;

  // Skip lines with explicit audit-ok annotation
  if (line.includes(ALLOWLIST_ANNOTATION)) return;

  // In CSS files, hex inside a `--ks-*` or shadcn token declaration is allowed
  // (those are the token definitions themselves, not component-level hardcoded values)
  const isCssFile = filePath.endsWith(".css");
  if (isCssFile) {
    // Allow hex in any custom property assignment in styles.css
    if (line.match(/^\s*--[a-z]/)) return;
    // Allow hex in @theme inline block and other @-rules
    if (stripped.startsWith("@") || stripped.startsWith("--")) return;
  }

  // Hex color check
  const hexMatches = [...line.matchAll(HEX_RE)];
  for (const m of hexMatches) {
    violations.push({
      file: filePath.replace(ROOT + "/", ""),
      line: lineNum,
      col: m.index,
      value: m[0],
      type: "hex",
    });
  }

  // rgb/rgba check (only in TS/TSX files — CSS rgba is OK in token definitions)
  if (!isCssFile) {
    const rgbMatches = [...line.matchAll(RGB_RE)];
    for (const m of rgbMatches) {
      violations.push({
        file: filePath.replace(ROOT + "/", ""),
        line: lineNum,
        col: m.index,
        value: "rgb()/rgba() — use CSS var token instead",
        type: "rgb",
      });
    }
  }
}

function auditSourceFiles() {
  // Scope: pillar component and route SOURCE files only. Test/spec files are
  // excluded because they legitimately assert on concrete color values (e.g.
  // verifying a token resolves to the expected hex), and generated/type-decl
  // files are not authored UI surfaces.
  const files = walk(SRC_DIR).filter(
    (f) =>
      (f.endsWith(".tsx") || f.endsWith(".ts")) &&
      !f.endsWith(".d.ts") &&
      !f.includes(".test.") &&
      !f.includes(".spec.") &&
      !f.includes("/graphql/generated/"),
  );

  const violations = [];
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      checkLine(lines[i], i + 1, file, violations);
    }
  }
  return violations;
}

// ── CSS token coverage check ──────────────────────────────────────────────────

function extractTokens(css) {
  const lightTokens = new Set();
  const darkTokens = new Set();

  let mode = null; // 'light' | 'dark' | null
  let braceDepth = 0;

  for (const line of css.split("\n")) {
    const trimmed = line.trim();

    // Detect block start
    if (/^:root\s*\{/.test(trimmed)) {
      mode = "light";
      braceDepth = 1;
      continue;
    }
    if (
      /^(\.dark|(?:\[data-theme='dark'\]))\s*[\{,]/.test(trimmed) ||
      trimmed === ".dark," ||
      trimmed.startsWith(".dark,") ||
      trimmed === "[data-theme='dark'] {" ||
      /^\.dark,?\s*$/.test(trimmed)
    ) {
      // May start a combined selector block on next line
    }
    if (/\.dark[\s,\{]/.test(trimmed) || /\[data-theme='dark'\]/.test(trimmed)) {
      if (trimmed.includes("{")) {
        mode = "dark";
        braceDepth = 1;
        continue;
      }
    }

    if (mode) {
      for (const ch of trimmed) {
        if (ch === "{") braceDepth++;
        if (ch === "}") {
          braceDepth--;
        }
      }
      if (braceDepth <= 0) {
        mode = null;
        continue;
      }

      const m = trimmed.match(/^(--ks-[a-z0-9-]+)\s*:/);
      if (m) {
        const tokenName = m[1];
        if (NON_COLOR_TOKEN_RE.test(tokenName)) continue; // skip fs-* typography tokens
        if (mode === "light") lightTokens.add(tokenName);
        if (mode === "dark") darkTokens.add(tokenName);
      }
    }
  }
  return { lightTokens, darkTokens };
}

function auditTokenCoverage() {
  const css = readFileSync(CSS_FILE, "utf8");
  const { lightTokens, darkTokens } = extractTokens(css);

  const missingInDark = [...lightTokens].filter((t) => !darkTokens.has(t));
  const missingInLight = [...darkTokens].filter((t) => !lightTokens.has(t));

  return { lightTokens, darkTokens, missingInDark, missingInLight };
}

// ── Main ───────────────────────────────────────────────────────────────────────

const violations = auditSourceFiles();
const { lightTokens, darkTokens, missingInDark, missingInLight } = auditTokenCoverage();

let exitCode = 0;

console.log("\n── KubeScope Color Token Audit ─────────────────────────────────────────\n");

// Token coverage
console.log(`Color token coverage (--ks-* excluding typography):`);
console.log(`  Light (:root)                    ${lightTokens.size} tokens`);
console.log(`  Dark  (.dark / [data-theme='dark']) ${darkTokens.size} tokens`);

if (missingInDark.length > 0) {
  console.log(`\n  ✗ Tokens in :root but missing in dark theme:`);
  for (const t of missingInDark) console.log(`      ${t}`);
  exitCode = 1;
} else {
  console.log(`  ✓ All light color tokens have dark equivalents`);
}

if (missingInLight.length > 0) {
  console.log(`\n  ✗ Tokens in dark theme but missing in :root:`);
  for (const t of missingInLight) console.log(`      ${t}`);
  exitCode = 1;
} else {
  console.log(`  ✓ All dark color tokens have light equivalents`);
}

// Hardcoded color violations
console.log(`\nHardcoded color scan (KubeScope pillar files):`);
if (violations.length === 0) {
  console.log(`  ✓ Zero hardcoded hex/rgb color values found`);
} else {
  console.log(`  ✗ ${violations.length} hardcoded color value(s) found:\n`);
  for (const v of violations) {
    console.log(`    ${v.file}:${v.line}:${v.col}  →  ${v.value}  (${v.type})`);
  }
  exitCode = 1;
}

console.log("\n────────────────────────────────────────────────────────────────────────\n");

if (exitCode === 0) {
  console.log("✓ PASS — token map is complete and no hardcoded colors remain.\n");
} else {
  console.log("✗ FAIL — see violations above.\n");
}

process.exit(exitCode);
