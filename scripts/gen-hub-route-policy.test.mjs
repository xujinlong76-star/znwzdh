#!/usr/bin/env node
/**
 * scripts/gen-hub-route-policy.mjs 提取器判据自检（网关缺口 3，线144 定版）。
 *
 * 真实历史错误：提取器对解析不到的注册（变量/单引号/反引号路径）与非 /api/
 * 字面量静默跳过，与文件头「解析不到直接抛错」矛盾——新路由写成变量路径时
 * 网关清单静默缺项、经网关被默认拒绝且无人知晓。旧版夹具实测：151 条正常
 * 路由 + 变量路径 + /health + 单引号路径，旧版 exit 0 只写 151 条、三条
 * 缺项无任何报错（先红证据见线156 报告）。
 *
 * 双跑法：同一份断言既能在 vitest 全量套件里跑（vitest.config.ts 的 include
 * 含 "scripts/**\/*.test.mjs"），也能用
 * `node scripts/gen-hub-route-policy.test.mjs` 直接跑。不用 node:test：
 * vitest 不收集 node:test 的注册表（gen-changelog.test.mjs 同口径）。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractRoutes } from "./gen-hub-route-policy.mjs";

const cases = [];
function test(name, fn) {
  cases.push({ name, fn });
}

/**
 * 造夹具树：files 为 {相对 apps/api/src 的路径: 内容}，返回仓库根。
 * routes/ 目录恒建（提取器递归读它），顶层文件按 files 写入。
 */
function makeTree(files) {
  const root = mkdtempSync(join(tmpdir(), "navhub-gen-hub-policy-"));
  mkdirSync(join(root, "apps", "api", "src", "routes"), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, "apps", "api", "src", rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

/** 在夹具树上跑 extractRoutes 并保证清理；exemptions 缺省空集。 */
function extract(files, exemptions = []) {
  const root = makeTree(files);
  try {
    return extractRoutes(root, exemptions);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ==================== G3-1 不可解析路径抛错 ====================

test("G3-1 变量路径抛错并点名文件与方法", () => {
  assert.throws(
    () =>
      extract({
        "routes/probe.ts": 'const p = "/api/variable";\nexport const r = (app) => app.get(p, async () => ({}));\n',
      }),
    /routes\/probe\.ts app\.get 路径解析不到/,
  );
});

test("G3-1 单引号路径抛错并点名文件与方法", () => {
  assert.throws(
    () =>
      extract({
        "routes/probe.ts": "export const r = (app) => app.post('/api/single', async () => ({}));\n",
      }),
    /routes\/probe\.ts app\.post 路径解析不到/,
  );
});

test("G3-1 反引号模板路径抛错并点名文件与方法", () => {
  assert.throws(
    () =>
      extract({
        "routes/probe.ts": "export const r = (app) => app.put(`/api/template`, async () => ({}));\n",
      }),
    /routes\/probe\.ts app\.put 路径解析不到/,
  );
});

test("G3-1 app.route 无 url 抛错", () => {
  assert.throws(
    () =>
      extract({
        "routes/probe.ts": 'export const r = (app) => app.route({ method: "GET", handler: async () => ({}) });\n',
      }),
    /routes\/probe\.ts app\.route url 解析不到/,
  );
});

// ==================== G3-2 非 /api 与豁免双向防残留 ====================

test("G3-2 非 /api 字面量未登记豁免抛错", () => {
  assert.throws(
    () =>
      extract({
        "routes/probe.ts": 'export const r = (app) => app.get("/health", async () => ({}));\n',
      }),
    /非 \/api\/ 路径 \/health 未登记豁免/,
  );
});

test("G3-2 登记豁免（why 非空）通过且不进清单", () => {
  const routes = extract(
    {
      "routes/probe.ts": [
        'export const r = (app) => {',
        '  app.get("/health", async () => ({}));',
        '  app.get("/api/ok", async () => ({}));',
        "};",
        "",
      ].join("\n"),
    },
    [{ method: "GET", path: "/health", file: "routes/probe.ts", why: "探活端点不经网关" }],
  );
  assert.deepEqual(
    routes.map((r) => `${r.method} ${r.path}`),
    ["GET /api/ok"],
  );
});

test("G3-2 豁免登记不存在的注册抛错（残留）", () => {
  assert.throws(
    () =>
      extract(
        { "routes/probe.ts": 'export const r = (app) => app.get("/api/ok", async () => ({}));\n' },
        [{ method: "GET", path: "/health", file: "routes/probe.ts", why: "探活端点不经网关" }],
      ),
    /豁免条目无对应真实注册.*GET \/health \(routes\/probe\.ts\)/,
  );
});

test("G3-2 豁免 why 为空抛错", () => {
  assert.throws(
    () =>
      extract(
        { "routes/probe.ts": 'export const r = (app) => app.get("/health", async () => ({}));\n' },
        [{ method: "GET", path: "/health", file: "routes/probe.ts", why: "  " }],
      ),
    /豁免条目不完整/,
  );
});

test("G3-2 app.route 非 /api 未登记豁免抛错", () => {
  assert.throws(
    () =>
      extract({
        "routes/probe.ts":
          'export const r = (app) => app.route({ method: ["GET", "POST"], url: "/webhook", handler: async () => ({}) });\n',
      }),
    /app\.route 非 \/api\/ 路径 \/webhook（GET）未登记豁免/,
  );
});

// ==================== G3-3 注释内注册示例不抛不提取 ====================

test("G3-3 注释内 app.get/app.route 示例不抛、不提取（aliases/openapi 真实形态）", () => {
  const routes = extract({
    "routes/probe.ts": [
      '// 示例：app.get("...", handler) 不是真注册',
      '/* app.route({ method: ["GET"], url: "/api/fake-comment" }) 也是示例 */',
      "/**",
      ' * app.post("/api/fake-jsdoc", async () => ({}))',
      " */",
      'export const r = (app) => app.get("/api/real", async () => ({}));',
      "",
    ].join("\n"),
  });
  assert.deepEqual(
    routes.map((r) => `${r.method} ${r.path}`),
    ["GET /api/real"],
  );
});

// ==================== G3-4 字符串/模板/正则内的注释形态不误剥 ====================

test("G3-4 字符串 https://、模板 /*、正则 //、转义引号之后正常路由仍提取", () => {
  const routes = extract({
    "routes/probe.ts": [
      'const a = "https://example.com//path";',
      "const b = `prefix /* not comment */ ${\"inner\"} suffix`;",
      "const re = /https?:\\/\\//;",
      'const c = "quote \\" // still string";',
      "const d = 'it\\'s // still string';",
      "const e = 10 / 2 / 5; // 行尾注释 app.get(\"/api/fake-tail\")",
      "const f = `x ${\"y /*\"} z`;",
      'export const r = (app) => app.get("/api/after", async () => ({}));',
      "export const keep = [a, b, re, c, d, e, f];",
      "",
    ].join("\n"),
  });
  assert.deepEqual(
    routes.map((r) => `${r.method} ${r.path}`),
    ["GET /api/after"],
  );
});

// ==================== G3-5 正常形态提取正确 ====================

test("G3-5 正常 /api 字面量 + JSDoc 夹注 + app.route 数组 method + 顶层文件", () => {
  const routes = extract({
    "routes/probe.ts": [
      "export const r = (app) => {",
      "  app.post(",
      "    /** DS1204-B1 形态：JSDoc 夹在注册与路径之间 */",
      '    "/api/widgets",',
      '    { config: { scope: "admin" } },',
      "    async () => ({}),",
      "  );",
      "  app.route({",
      '    method: ["GET", "POST"],',
      '    url: "/api/echo",',
      '    config: { scope: "read" },',
      "    handler: async () => ({}),",
      "  });",
      "};",
      "",
    ].join("\n"),
    "server.ts": 'export const s = (app) => app.get("/api/docs", async () => ({}));\n',
  });
  const byKey = new Map(routes.map((r) => [`${r.method} ${r.path}`, r]));
  assert.equal(routes.length, 4);
  assert.equal(byKey.get("POST /api/widgets")?.scope, "admin");
  assert.equal(byKey.get("POST /api/widgets")?.file, "routes/probe.ts");
  assert.equal(byKey.get("GET /api/echo")?.scope, "read");
  assert.equal(byKey.get("POST /api/echo")?.scope, "read");
  assert.equal(byKey.get("GET /api/docs")?.scope, "public");
  assert.equal(byKey.get("GET /api/docs")?.file, "server.ts");
});

// ==================== G3-6 全仓回归 ====================

test("G3-6 全仓 --check OK（真实注册面无误抛、生成物新鲜）", () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const r = spawnSync(process.execPath, ["scripts/gen-hub-route-policy.mjs", "--check"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(r.status, 0, `全仓 --check 非零退出：${r.stdout}${r.stderr}`);
  const m = `${r.stdout}`.match(/OK（(\d+) 条路由）/);
  assert.ok(m, `全仓 --check 输出无 OK 行：${r.stdout}${r.stderr}`);
  assert.ok(Number(m[1]) > 150, `全仓路由数异常偏低：${m[1]}`);
});

// ==================== 双跑法执行 ====================

const inVitest =
  typeof globalThis.__vitest_worker__ !== "undefined" || process.env.VITEST === "true" || process.env.VITEST === "1";

if (inVitest) {
  const { describe, it } = await import("vitest");
  describe("gen-hub-route-policy 提取器（网关缺口3）", () => {
    for (const c of cases) it(c.name, c.fn);
  });
} else {
  let passed = 0;
  const failed = [];
  for (const c of cases) {
    try {
      await c.fn();
      passed += 1;
    } catch (e) {
      failed.push({ name: c.name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  for (const f of failed) process.stdout.write("FAIL " + f.name + "\n  " + f.error + "\n");
  process.stdout.write("\ntests " + (passed + failed.length) + "\npass " + passed + "\nfail " + failed.length + "\n");
  process.exit(failed.length === 0 ? 0 : 1);
}
