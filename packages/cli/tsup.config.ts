import { cpSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "tsup";

// Read version from package.json at build time
const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf-8"));

export default defineConfig({
  entry: ["src/index.tsx"],
  format: ["esm"],
  dts: false,
  clean: true,
  logLevel: "error",
  silent: true,
  target: "node22",
  platform: "node",
  splitting: false,
  sourcemap: false,
  minify: false,
  treeshake: true,
  shims: true,
  outExtension() {
    return { js: ".mjs" };
  },
  banner: {
    // Provide CJS compatibility for bundled dependencies that use require()
    js: `import { createRequire as createVellumRequire } from 'node:module';const require = createVellumRequire(import.meta.url);`,
  },
  async onSuccess() {
    // Copy prompts from @vellum/core to dist/markdown for runtime discovery
    cpSync(
      resolve(__dirname, "../core/src/builtin/document-worker.mjs"),
      resolve(__dirname, "dist/document-worker.mjs")
    );
    const promptsSrc = resolve(__dirname, "../core/src/prompts/markdown");
    const promptsDest = resolve(__dirname, "dist/markdown");
    cpSync(promptsSrc, promptsDest, { recursive: true });
    cpSync(resolve(__dirname, "../eval/tasks"), resolve(__dirname, "dist/eval-tasks"), {
      recursive: true,
    });
    cpSync(resolve(__dirname, "../core/src/skill/builtin"), resolve(__dirname, "dist/builtin"), {
      recursive: true,
      filter: (file) => !file.endsWith(".ts"),
    });
  },

  // Bundle ALL workspace packages into the CLI
  noExternal: [/^@vellum\//],

  // Keep native modules and large SDKs external
  external: [
    // Native modules that require build
    "keytar",
    "fsevents",

    // Node built-ins - exclude ALL built-in modules
    /^node:/,
    "fs",
    "path",
    "os",
    "crypto",
    "stream",
    "util",
    "events",
    "buffer",
    "process",

    // React (peer dependency of ink)
    "react",
    "react-dom",

    // Ink TUI (has native deps)
    "ink",
    "ink-gradient",
    "ink-spinner",

    // Keep LLM SDKs external to reduce bundle size
    "@anthropic-ai/sdk",
    "openai",
    "@google/genai",

    // MCP SDK
    "@modelcontextprotocol/sdk",

    // Shiki (large, has wasm)
    "shiki",
  ],

  esbuildOptions(options) {
    options.jsx = "automatic";
    options.jsxImportSource = "react";
    options.logLevel = "error";
    options.logOverride = {
      ...options.logOverride,
      "direct-eval": "silent",
      "unused-import": "silent",
    };
    // Inject version from package.json at build time
    options.define = {
      ...options.define,
      __VERSION__: JSON.stringify(pkg.version),
    };
  },
});
