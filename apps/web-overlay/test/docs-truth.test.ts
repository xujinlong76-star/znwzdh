/**
 * 文档数字与数据诚实守卫（DEV_BACKLOG B13，第 15 轮）：
 *
 * 文档里的规模数字长期手写、无人核对，系统性漂移过（MCP 15/17/35/32 四种说法、
 * REST 62、表 19/25、网址包 20、Next.js 15）。本文件把 2026-11-11 实锤的
 * 真相数字 pin 住：代码事实源（MCP_TOOL_DEFS / schema.ts / metrics.json）
 * 与现行文档（wiki / CODEBASE_OVERVIEW / FILE_INDEX / 扩展 README / seed 注释）
 * 必须一致；可灵AI 搬家后的新址与定价覆盖表键必须一致。
 *
 * 注意：概览 §9 对照表第一列会原文引用旧说法（「62 条 REST 路由」等），
 * 因此「不得出现」类断言只针对正文口径，不针对该对照表；对照表本身
 * 用「实际值」列断言。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function repoRoot(): string {
  let dir = resolve(HERE, "..", "..", "..");
  for (let i = 0; i < 4; i += 1) {
    if (existsSync(join(dir, "wiki.md")) && existsSync(join(dir, "docs", "CODEBASE_OVERVIEW.md"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("无法定位仓库根目录（未找到 wiki.md + docs/CODEBASE_OVERVIEW.md）");
}

const ROOT = repoRoot();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function stripComments(source: string): string {
  let out = "";
  let i = 0;
  let st = "code";
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (st === "code") {
      if (c === "/" && n === "*") { out += "  "; i += 2; st = "block"; continue; }
      if (c === "/" && n === "/") { out += "  "; i += 2; st = "line"; continue; }
      if (c === "'" || c === '"' || c === "`") { out += c; i++; st = c; continue; }
      if (c === "\\") { out += c + (n ?? ""); i += 2; continue; }
      out += c; i++; continue;
    }
    if (st === "line") { if (c === "\n") { out += "\n"; st = "code"; } else out += " "; i++; continue; }
    if (st === "block") { if (c === "*" && n === "/") { out += "  "; i += 2; st = "code"; continue; } out += c === "\n" ? "\n" : " "; i++; continue; }
    out += c;
    if (c === "\\") { out += n ?? ""; i += 2; continue; }
    if (c === st) st = "code";
    i++;
  }
  return out;
}

const WIKI = read("wiki.md");
const OVERVIEW = read("docs/CODEBASE_OVERVIEW.md");
const FILE_INDEX = read("docs/CODEBASE_FILE_INDEX.md");
const METRICS = JSON.parse(read("docs/metrics.json")) as { restRoutes: number; tables: number };

/** MCP_TOOL_DEFS 数组区内的工具条目（`name: "xxx"`，双引号，4 空格缩进）。 */
function mcpToolDefs(): Array<{ name: string; scope: string }> {
  const src = read("packages/core/src/mcp-schemas.ts");
  const start = src.indexOf("export const MCP_TOOL_DEFS");
  const end = src.indexOf("\n];", start);
  const body = src.slice(start, end);
  const entries = [...body.matchAll(/^\s+name: "([a-z0-9_]+)",\n(?:.*\n)*?\s+scope: "(\w+)",/gm)].map((m) => ({
    name: m[1],
    scope: m[2],
  }));
  return entries;
}

// 2026-12-11 #49 玩具工具整删（analyze_color_harmony / exchange_p2p_mesh /
// compile_speculation_rules / get_federated_recommendations / synthesize_agent_tool，
// 均为 read）：47 → 42（29 read / 12 write / 1 admin），断言按新事实改写。
describe("B13-1 MCP 工具数：代码 42（29 read / 12 write / 1 admin）", () => {
  it("MCP_TOOL_DEFS 共 42 个工具", () => {
    expect(mcpToolDefs()).toHaveLength(42);
  });

  it("scope 分布 29 read / 12 write / 1 admin", () => {
    const defs = mcpToolDefs();
    const count = (scope: string) => defs.filter((d) => d.scope === scope).length;
    expect(count("read")).toBe(29);
    expect(count("write")).toBe(12);
    expect(count("admin")).toBe(1);
  });

  it("wiki 与概览称 42，不再称 15/17/35/32", () => {
    expect(WIKI).toContain("42 个 MCP 标准工具");
    expect(WIKI).toContain("42 个标准工具（29 read / 12 write / 1 admin）");
    expect(WIKI).not.toContain("15 个 MCP");
    expect(WIKI).not.toContain("17 个标准工具");
    expect(OVERVIEW).toContain("42 个工具");
    expect(OVERVIEW).toContain("29 个 read、12 个 write、1 个 admin");
    expect(OVERVIEW).not.toContain("35 个工具");
    expect(OVERVIEW).not.toContain("32 个 MCP 工具");
    expect(OVERVIEW).toContain("**42 个**（29 read / 12 write / 1 admin）");
  });

  it("概览 §5.5 域表列全工具名（含此前漏掉的 6 个）", () => {
    for (const name of [
      "get_collection",
      "list_favorites",
      "list_search_history",
      "get_profile_summary",
      "compare_sites",
      "star_plugin",
      "update_plugin",
      "get_hotlist",
      "get_today_brief",
    ]) {
      expect(OVERVIEW).toContain(`\`${name}\``);
    }
    expect(OVERVIEW).toContain("| user-center |");
  });
});

describe("B13-2 前端版本：Next.js 16（package.json 16.4.6 / React 19.3.1）", () => {
  it("wiki 与 FILE_INDEX 不再称 Next.js 15", () => {
    expect(WIKI).toContain("Next.js 16");
    expect(WIKI).not.toContain("Next.js 15");
    expect(FILE_INDEX).toContain("Next.js 16");
    expect(FILE_INDEX).not.toContain("Next.js 15");
  });
});

describe("B13-3 REST 路由数 / 表数：文档与 metrics.json 事实源一致", () => {
  // 规模数字由 scripts/gen-docs-metrics.mjs 生成，正常演进就会增长。此处不再
  // 手写 pin 死某一版快照（348/53 那次漂移正是文档没跟上生成器），改为断言
  // 「文档引用的就是 metrics.json 的当前值」：生成器一刷新，文档必须同步。
  const REST = String(METRICS.restRoutes);
  const TABLES = String(METRICS.tables);

  it("metrics.json 与静态计数一致", () => {
    // 生成器 --check 已钉死结构性数字；这里守住回退下限，防止路由/表被误删后静默通过
    expect(METRICS.restRoutes).toBeGreaterThanOrEqual(348);
    expect(METRICS.tables).toBeGreaterThanOrEqual(53);
  });

  it("wiki 不再称 62 条路由", () => {
    expect(WIKI).toContain(`${REST} 个 REST 路由声明`);
    expect(WIKI).not.toContain("62 条 REST");
    expect(WIKI).not.toContain("62 条路由");
  });

  it("概览 §5.4 表合计与 metrics 一致，§9 对照表实际值已更新", () => {
    expect(OVERVIEW).toContain(`### 5.4 \`apps/api\`：${REST} 个端点 / 71 个路由插件`);
    expect(OVERVIEW).toContain(`| **合计** | **${REST}** |`);
    expect(OVERVIEW).not.toContain("117 个端点");
    expect(OVERVIEW).toContain(`**${REST} 个端点**（71 个路由插件`);
    expect(OVERVIEW).toContain("**71 个**（`server.ts` 的 register 调用）");
    expect(OVERVIEW).toContain(`**${TABLES} 张**`);
    expect(OVERVIEW).not.toContain("25 张表");
  });

  // 2026-12-11 无用功能整删移除 news/agents 两个路由插件：71 → 69。
  it("FILE_INDEX 与 server.ts 头注释称 71 个路由插件、表数与 metrics 一致", () => {
    expect(FILE_INDEX).toContain("注册 71 个路由插件");
    expect(FILE_INDEX).toContain(`共 ${TABLES} 张表`);
    expect(FILE_INDEX).not.toContain("24 个路由插件");
    expect(FILE_INDEX).not.toContain("19 张核心表");
    expect(read("apps/api/src/server.ts")).toContain("71 个路由插件");
  });
});

// B13-4（扩展 README 在线检索口径）已于 2026-12-11 随 extensions/ 整删而移除：
// 断言对象（两扩展 README）不复存在，保留断言只会读不存在的文件。

describe("B13-5 网址包已卸载：种子只剩精选站", () => {
  it("seed-data 目录与可执行聚合入口不再含 site-packs，只保留搜索包/主题/预设", () => {
    expect(existsSync(join(ROOT, "apps/api/src/seed-data/site-packs"))).toBe(false);
    expect(existsSync(join(ROOT, "apps/api/src/seed-data/site-packs.ts"))).toBe(false);
    const seedIndex = read("apps/api/src/seed-data/index.ts");
    const seedCode = stripComments(seedIndex);
    // 可执行导入只允许 ./types.ts、./search-packs*、./themes*、./presets*，禁止任何 site-packs 导入
    const importPaths = [...seedCode.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    expect(importPaths.length).toBeGreaterThan(0);
    expect(importPaths.some((p) => p.includes("site-packs"))).toBe(false);
    for (const p of importPaths) {
      expect(p).toMatch(/^\.\/(?:types\.ts|search-packs(?:\/|\.ts)|themes(?:\/|\.ts)|presets(?:\/|\.ts))/);
    }
    expect(seedCode).toContain("export const allSeedPluginDefs: SeedPluginDef[] = [");
    expect(seedIndex).not.toContain("34 个专业网址包");
    expect(seedIndex).not.toContain("×34");
  });
});

describe("搬家漏网：可灵AI 新址与定价覆盖表键一致", () => {
  it("双份 navigation.json 均为新址，无旧址残留", () => {
    for (const rel of [
      "apps/web-overlay/src/navsphere/content/navigation.json",
      "apps/web/src/navsphere/content/navigation.json",
    ]) {
      const nav = JSON.parse(read(rel)) as unknown;
      const text = JSON.stringify(nav);
      expect(text).toContain("https://www.klingai.com/app/");
      expect(text).not.toContain("klingai.kuaishou.com");
    }
  });

  it("pricing-overrides 键为 klingai.com/app（去 www 的 host + path）", () => {
    const overrides = JSON.parse(read("packages/core/src/pricing-overrides.json")) as Record<
      string,
      { pricing: string }
    >;
    expect(overrides["klingai.com/app"]?.pricing).toBe("freemium");
    expect(overrides["klingai.kuaishou.com"]).toBeUndefined();
  });
});

describe("B13-余 §9 两行核对（第 16 轮）：洛伦兹双模型 + 镜像机制", () => {
  it("hyperbolic.ts 双模型并存：庞加莱与洛伦兹函数均导出", () => {
    const src = read("packages/core/src/hyperbolic.ts");
    for (const fn of [
      "poincareDistance",
      "mobiusAdd",
      "expMap0",
      "lorentzInnerProduct",
      "lorentzDistance",
      "poincareToLorentz",
      "lorentzToPoincare",
    ]) {
      expect(src).toContain(`export function ${fn}`);
    }
  });

  it("线上排序 rank.ts 实际调用洛伦兹距离并回 manifold lorentz-hyperboloid", () => {
    const rank = read("apps/api/src/routes/rank.ts");
    expect(rank).toContain("lorentzDistance(");
    expect(rank).toContain("poincareToLorentz(");
    expect(rank).toContain('manifold: "lorentz-hyperboloid"');
    expect(read("apps/api/src/server.ts")).toContain("rankRoutes");
  });

  it("概览 §9 洛伦兹行不再称仅庞加莱实现，镜像机制明确为纯校验门禁", () => {
    expect(OVERVIEW).not.toContain("272 个");
    expect(OVERVIEW).toContain("lorentzDistance");
    expect(OVERVIEW).toContain("check:generated");
    expect(OVERVIEW).toContain("纯校验");
    expect(OVERVIEW).not.toContain("1153 个覆盖层文件");
  });

  it("wiki 不再称 web 与 web-overlay 100% 同步", () => {
    expect(WIKI).not.toContain("100% 同步");
  });
});
