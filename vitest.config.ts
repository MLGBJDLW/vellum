import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: Object.fromEntries(
      ["shared", "provider", "sandbox", "lsp", "core", "plugin", "mcp", "eval"]
        .filter((name) => !existsSync(new URL(`./packages/${name}/dist/index.js`, import.meta.url)))
        .map((name) => [
          `@vellum/${name}`,
          fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url)),
        ])
    ),
  },
  test: {
    environment: "node",
    include: ["packages/**/src/**/*.test.{ts,tsx}"],
    setupFiles: ["./vitest.setup.ts"],
    // Increase global timeout for CI environments (GitHub Actions can be slow)
    testTimeout: 30000,
    hookTimeout: 30000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
    },
    env: {
      VELLUM_ICONS: "unicode", // Force Unicode icons in tests for consistent assertions
    },
  },
});
