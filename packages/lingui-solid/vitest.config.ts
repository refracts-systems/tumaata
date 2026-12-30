import { resolve } from "node:path"

import solid from "@solidjs/vite-plugin"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [solid()],
  resolve: {
    alias: { "@lingui/test-utils": resolve(import.meta.dirname, "test-utils/index.ts") },
    conditions: ["browser", "development"],
  },
  test: { name: "lingui-solid", environment: "happy-dom", globals: true },
})
