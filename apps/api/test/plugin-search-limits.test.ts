/**
 * 公开插件检索面 q/tag 上限（与 /api/search 同口径：q≤256、tags≤20、单 tag≤40）。
 *
 * 此前 GET /api/plugins 的 q 只 trim 无长度上限、?tag= 与 q 内 #标签汇总的
 * tags 数组无数量/长度上限，每个 tag 在仓储层追加一条 LIKE 谓词且 COUNT+
 * 列表双查询各执行一遍——数百个 ?tag= 即可未认证放大 DB CPU（无缓存吸收）。
 * GET /api/plugins/search 的 q 同样无上限，直达 embedding 编码。
 * 超限回 400 不静默截断（截断改变多标签 AND 语义）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-plugin-search-limits-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // 临时目录清理失败不掩盖测试结果
  }
});

describe("公开插件检索面 q/tag 上限", () => {
  it("GET /api/plugins 超长 q 回 400", async () => {
    const res = await app.inject({ method: "GET", url: `/api/plugins?q=${"a".repeat(257)}` });
    expect(res.statusCode).toBe(400);
  });

  it("GET /api/plugins 21 个 ?tag= 回 400", async () => {
    const qs = Array.from({ length: 21 }, (_, i) => `tag=t${i}`).join("&");
    const res = await app.inject({ method: "GET", url: `/api/plugins?${qs}` });
    expect(res.statusCode).toBe(400);
  });

  it("GET /api/plugins 单 tag 超 40 回 400", async () => {
    const res = await app.inject({ method: "GET", url: `/api/plugins?tag=${"x".repeat(41)}` });
    expect(res.statusCode).toBe(400);
  });

  it("GET /api/plugins q 内 21 个 #标签 回 400", async () => {
    const q = Array.from({ length: 21 }, (_, i) => `#t${i}`).join(" ");
    const res = await app.inject({ method: "GET", url: `/api/plugins?q=${encodeURIComponent(q)}` });
    expect(res.statusCode).toBe(400);
  });

  it("GET /api/plugins/search 超长 q 回 400", async () => {
    const res = await app.inject({ method: "GET", url: `/api/plugins/search?q=${"a".repeat(257)}` });
    expect(res.statusCode).toBe(400);
  });

  it("正常 q + 2 个 tag 仍 200", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?q=dark&tag=dark&tag=theme" });
    expect(res.statusCode).toBe(200);
  });
});
