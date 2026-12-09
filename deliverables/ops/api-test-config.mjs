import { defineConfig, defaultExclude } from "vitest/config";
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { computeWorkerBudget } from "./scripts/worker-budget.ts";

function overlayCoverageFiles() {
  const overlaySrc = fileURLToPath(new URL("./apps/web-overlay/src", import.meta.url));
  const webSrc = fileURLToPath(new URL("./apps/web/src", import.meta.url));
  if (!existsSync(overlaySrc)) return [];
  const out = [];
  const walk = (dir, rel) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(`${dir}/${e.name}`, r);
      else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith(".d.ts") && !/\.test\.(ts|tsx)$/.test(e.name)) {
        if (existsSync(`${webSrc}/${r}`)) out.push(`apps/web/src/${r}`);
      }
    }
  };
  walk(overlaySrc, "");
  return out.sort();
}

const budget = computeWorkerBudget(
  typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length,
  os.totalmem() / 1024 ** 3,
);

export default defineConfig({
  cacheDir: "./.cache/vite",
  resolve: {
    alias: [
      { find: /^@\//, replacement: fileURLToPath(new URL("./apps/web/src", import.meta.url)).replace(/\\/g, "/") + "/" },
      { find: /^@navhub\/core$/, replacement: fileURLToPath(new URL("./packages/core/src/index.ts", import.meta.url)).replace(/\\/g, "/") },
      { find: /^@navhub\/ai\/ssrf$/, replacement: fileURLToPath(new URL("./packages/ai/src/ssrf.ts", import.meta.url)).replace(/\\/g, "/") },
      { find: /^@navhub\/ai\/(.*)$/, replacement: fileURLToPath(new URL("./packages/ai/src/", import.meta.url)).replace(/\\/g, "/") + "$1" },
    ],
  },
  test: {
    include: [
      "packages/**/test/**/*.test.ts",
      "apps/api/test/**/*.test.ts",
      "apps/web/test/**/*.test.ts",
      "apps/web-overlay/scripts/**/*.test.ts",
      "scripts/**/*.test.ts",
      "scripts/**/*.test.mjs",
    ],
    exclude: [
      ...defaultExclude,
      "apps/web/test/video-live-harvest-check.test.ts",
      "scripts/adaptDramas.test.ts",
    ],
    environment: "node",
    server: { deps: { inline: [/next-auth/, /@auth\/core/] } },
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: "forks",
    maxWorkers: budget.workers,
    execArgv: [`--max-old-space-size=${budget.heapMB}`],
    coverage: {
      provider: "v8",
      include: ["apps/api/src/**", "packages/*/src/**", ...overlayCoverageFiles()],
      exclude: ["**/*.d.ts", "**/*.test.ts", "**/node_modules/**"],
      reporter: ["text", "json-summary", "json"],
      reportOnFailure: true,
      reportsDirectory: "./coverage",
      clean: false,
      cleanAfterRun: false,
    },
  },
});