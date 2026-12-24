/**
 * 页面载荷预算门禁回归测试（fixture 驱动，不打网络）。
 * 守：超预算必红、flight 超预算必红、缺文件必红、预算内必绿。
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve("scripts/check-page-payload-budget.mjs");

function run(files: Record<string, string>, budget: unknown) {
  const root = mkdtempSync(join(tmpdir(), "page-payload-budget-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(root, name), content);
    }
    const budgetPath = join(root, "budget.json");
    writeFileSync(budgetPath, JSON.stringify(budget));
    const res = spawnSync(
      process.execPath,
      [SCRIPT, `--dir=${root}`, `--budget=${budgetPath}`, "--json"],
      { encoding: "utf8" },
    );
    return { code: res.status ?? -1, json: JSON.parse(res.stdout) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const budget = {
  routes: {
    "/": { file: "index.html", maxBytes: 1000, maxFlightBytes: 100 },
    "/sitemap.xml": { file: "sitemap.xml", maxBytes: 1000 },
  },
};
const okHtml = `<html><body>hi</body></html>`;
const okSitemap = `<?xml version="1.0"?><urlset><url><loc>https://x/</loc></url></urlset>`;

describe("check-page-payload-budget", () => {
  it("预算内全绿", () => {
    const { code, json } = run(
      { "index.html": okHtml, "sitemap.xml": okSitemap },
      budget,
    );
    expect(code).toBe(0);
    expect(json.ok).toBe(true);
  });

  it("HTML 超预算必红", () => {
    const big = `<html><body>${"x".repeat(2000)}</body></html>`;
    const { code, json } = run(
      { "index.html": big, "sitemap.xml": okSitemap },
      budget,
    );
    expect(code).toBe(1);
    expect(json.results[0].ok).toBe(false);
  });

  it("flight 超预算必红（总字节未超也红）", () => {
    const flight = `<html><body><script>self.__next_f.push([1,"${"y".repeat(300)}"])</script></body></html>`;
    const { code, json } = run(
      { "index.html": flight, "sitemap.xml": okSitemap },
      { routes: { "/": { file: "index.html", maxBytes: 100000, maxFlightBytes: 100 } } },
    );
    expect(code).toBe(1);
    expect(json.results[0].error).toContain("flight");
  });

  it("缺文件必红，不静默放行", () => {
    const { code, json } = run({ "index.html": okHtml }, budget);
    expect(code).toBe(1);
    expect(json.results[1].error).toContain("缺文件");
  });
});
