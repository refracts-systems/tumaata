import { resolve } from "node:path"

import { playwright } from "@vitest/browser-playwright"
import { defineConfig } from "vitest/config"

import { serve } from "./packages/skullet/vitest.serve.ts"

// Browser tests that use tests/frontend/browser.ts share one web build from the global setup.
const frontendTests = ["tests/frontend/**/*.test.{ts,tsx}", "apps/web/src/ui/accessibility.test.ts"]

const skulletTestCases = resolve(import.meta.dirname, "packages/skullet/test-cases/index.ts")

// A proof reserves about 8.5 GB on Windows (ADR-0291), so they run one at a time, after the rest.
const proofTests = ["erp/**/*.proof.test.ts"]

// With `isolate: false` a worker keeps the modules it has loaded for its next file, which saves up to half
// of the time. So a test that changes something global, such as `fetch`, puts it back.
export default defineConfig({
  test: {
    setupFiles: ["./tooling/load-env.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // alchemy publishes TypeScript sources as its Node entry points, which Node cannot load from node_modules.
    server: { deps: { inline: [/alchemy@/, /@alchemy.run/] } },
    exclude: ["vendor/**", "**/node_modules/**", ".auto/**"],
    projects: [
      {
        extends: true,
        test: {
          name: "repository",
          isolate: false,
          include: [
            "apps/**/*.test.{ts,tsx}",
            "framework/**/*.test.{ts,tsx}",
            "erp/**/*.test.{ts,tsx}",
            "extensions/**/*.test.{ts,tsx}",
            "tests/**/*.test.{ts,tsx}",
            "packages/skullet/src/solid/__tests__/ssr.test.ts",
            // The copy of the JavaScript rewrite of elkjs (ADR-0294).
            "packages/elkjs/test/**/*.test.ts",
          ],
          exclude: [...frontendTests, ...proofTests],
        },
      },
      {
        extends: true,
        test: {
          name: "proof",
          include: proofTests,
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "frontend",
          isolate: false,
          include: frontendTests,
          globalSetup: ["./tests/frontend/global-setup.ts"],
        },
      },
      // The copy of Lingui's Solid package (ADR-0279), with its own configuration.
      "packages/lingui-solid/vitest.config.ts",
      // The copy of Skullet's Solid wrapper (ADR-0280): its own tests need a real layout.
      {
        extends: false,
        root: "packages/skullet",
        resolve: { alias: { "@skullet/test-cases": skulletTestCases } },
        test: {
          name: "skullet",
          include: ["src/**/*.browser.test.ts"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            screenshotFailures: false,
            commands: { serve },
            instances: [{ browser: "chromium" }],
          },
        },
      },
      // The copy of squircle-js for Solid 2 needs a real layout too.
      {
        extends: "packages/squircle-solid/vite.config.ts",
        root: "packages/squircle-solid",
        test: {
          name: "squircle-solid",
          include: ["src/**/*.browser.test.tsx"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            screenshotFailures: false,
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
})
