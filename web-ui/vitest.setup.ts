/// <reference types="vitest/globals" />
import "@testing-library/jest-dom/vitest";
import { expect } from "vitest";
import { toHaveNoViolations } from "vitest-axe/matchers";

// axe-core assertion matcher for accessibility tests (WCAG AA gate).
expect.extend({ toHaveNoViolations });
