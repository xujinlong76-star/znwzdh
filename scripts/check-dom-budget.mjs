#!/usr/bin/env node
/**
 * DOM 节点预算门禁（深度研究前端 P1-3，2026-12-04）。
 *
 * 背景：预算体系此前只管 JS 字节与 HTML 字节，不管水合/展开成本——
 * 首页 42,803 节点（2026-11-08 人工实测）之后站点从 4,921 涨到 6,689，
 * 无人复测；「展开全部」一次挂载数百卡的长任务也没有哨兵。
 *
 * 两档量测：
 *   --dist[=dir]  静态档：数预渲染 HTML 的元素数（/sites 等收录面），
 *                 与 scripts/dom-budget.json 的逐路由上限比对。CI test-web
 *                 在 build 后跑这一档（接线补丁见 PR 说明）。
 *   --url=<base>  活档：真浏览器量首页初始 DOM、点最大「展开全部」后的
 *                 逐帧卡片增量与终点完整性、/sites DOM。旧实现（一次全量）
 *                 单帧增量 = 整组卡数，必超 maxFrameCards 判红；渐进实现
 *                 每帧 ≤ 一片判绿。本地/实况复测用这一档。
 *
 * 纯判定函数（countHtmlElements / evaluateDomBudget）导出给
 * scripts/check-dom-budget.test.ts 在 node 环境锁口径，含旧实现回放。
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const P = "[dom-budget] ";

/**
 * 数一份 HTML 的元素个数（开始标签数）。
 * 先剥 script/style 块与注释：RSC flight 载荷住在 script 里，
 * 里面转义的标签文本不是 DOM 节点，数进去会把预算口径污染成字节数。
 * 剥除走 indexOf 线性扫描（不用惰性量词正则，避免灾难性回溯面）；
 * 计数走单趟字符扫描（标签名后须跟空白/斜杠/>，与旧正则口径一致）。
 */
function stripBlocks(html, open, close, replacement) {
  let out = "";
  let i = 0;
  const lower = html.toLowerCase();
  while (i < html.length) {
    const start = lower.indexOf(open, i);
    if (start === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, start) + replacement;
    const end = lower.indexOf(close, start + open.length);
    if (end === -1) break; // 未闭合块：其后全是块内容，不计
    i = end + close.length;
  }
  return out;
}

export function countHtmlElements(html) {
  // 占位保留旧口径：script/style 块本身各计 1 个元素，块内文本不计
  let stripped = stripBlocks(String(html), "<!--", "-->", "");
  stripped = stripBlocks(stripped, "<script", "</script>", "<script></script>");
  stripped = stripBlocks(stripped, "<style", "</style>", "<style></style>");
  let count = 0;
  for (let i = 0; i < stripped.length; i += 1) {
    if (stripped[i] !== "<") continue;
    const next = stripped[i + 1];
    if (!next || !/[a-zA-Z]/.test(next)) continue;
    // 标签名：字母/数字/连字符序列，之后须是空白、/ 或 > 才算开始标签
    let j = i + 1;
    while (j < stripped.length && /[a-zA-Z0-9-]/.test(stripped[j])) j += 1;
    const after = stripped[j];
    if (after === ">" || after === "/" || (after && /\s/.test(after))) count += 1;
  }
  return count;
}

/** 逐帧卡片采样 → 单帧最大新增（首帧相对点击前基线也算一帧） */
export function maxFrameCardsFromSamples(samples) {
  if (!Array.isArray(samples) || samples.length < 2) return 0;
  let max = 0;
  for (let i = 1; i < samples.length; i += 1) {
    max = Math.max(max, samples[i].cards - samples[i - 1].cards);
  }
  return max;
}

/**
 * 纯判定：量测结果 × 预算 → 违规清单（空数组 = 通过）。
 * measurements 形状（各档只填自己量到的字段，缺字段不判）：
 *   { routes: { [route]: nodes }, homeInitialNodes, sitesNodes,
 *     frameSamples: [{cards}], expandFinalCards, expandExpectedCards }
 * budget 形状见 scripts/dom-budget.json。
 */
export function evaluateDomBudget(measurements, budget) {
  const violations = [];
  const routes = measurements?.routes ?? {};
  for (const [route, max] of Object.entries(budget?.routes ?? {})) {
    const actual = routes[route];
    if (typeof actual !== "number") continue;
    if (actual > max) violations.push(`${route} DOM ${actual} 节点 > 预算 ${max}`);
  }
  if (typeof measurements?.homeInitialNodes === "number" && typeof budget?.homeInitialNodes === "number") {
    if (measurements.homeInitialNodes > budget.homeInitialNodes) {
      violations.push(`首页初始 DOM ${measurements.homeInitialNodes} 节点 > 预算 ${budget.homeInitialNodes}`);
    }
  }
  if (typeof measurements?.sitesNodes === "number" && typeof budget?.sitesNodes === "number") {
    if (measurements.sitesNodes > budget.sitesNodes) {
      violations.push(`/sites DOM ${measurements.sitesNodes} 节点 > 预算 ${budget.sitesNodes}`);
    }
  }
  if (Array.isArray(measurements?.frameSamples) && typeof budget?.maxFrameCards === "number") {
    const maxFrame = maxFrameCardsFromSamples(measurements.frameSamples);
    if (maxFrame > budget.maxFrameCards) {
      violations.push(
        `展开单帧新增 ${maxFrame} 卡 > 预算 ${budget.maxFrameCards}（一次全量挂载的长任务形态）`,
      );
    }
  }
  if (
    typeof measurements?.expandFinalCards === "number" &&
    typeof measurements?.expandExpectedCards === "number" &&
    measurements.expandExpectedCards > 0 &&
    measurements.expandFinalCards < measurements.expandExpectedCards
  ) {
    violations.push(
      `展开终点不完整：${measurements.expandFinalCards} 卡 < 应到 ${measurements.expandExpectedCards} 卡（渐进只许改帧序，不许藏站）`,
    );
  }
  return violations;
}

function parseArgs(argv) {
  const opts = { dist: null, url: null, budget: resolve("scripts/dom-budget.json"), json: false };
  // 路径收容：--dist/--budget 只许指仓库内路径（门禁脚本不该被参数带去读任意文件）
  const repoRoot = resolve(".");
  const contained = (p) => {
    const full = resolve(p);
    if (full !== repoRoot && !full.startsWith(repoRoot + "/")) {
      console.error(`${P}✖ 路径越界（只许仓库内）：${p}`);
      process.exit(1);
    }
    return full;
  };
  for (const arg of argv) {
    if (arg === "--dist") opts.dist = "";
    else if (arg.startsWith("--dist=")) opts.dist = contained(arg.slice("--dist=".length));
    else if (arg.startsWith("--url=")) opts.url = arg.slice("--url=".length);
    else if (arg.startsWith("--budget=")) opts.budget = contained(arg.slice("--budget=".length));
    else if (arg === "--json") opts.json = true;
  }
  return opts;
}

function loadBudget(path) {
  if (!existsSync(path)) {
    console.error(`${P}✖ 找不到预算文件 ${path}（不做「没预算就放行」的推断）`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

function measureDist(distFlag) {
  const candidates = distFlag
    ? [resolve(distFlag)]
    : [resolve("apps", "web", ".next", "server", "app"), resolve(".next", "server", "app")];
  const distDir = candidates.find((d) => existsSync(d));
  if (!distDir) {
    console.error(`${P}✖ --dist 找不到预渲染产物目录：${candidates.join(" / ")}（先跑 web build）`);
    process.exit(1);
  }
  const routes = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".html")) {
        const rel = relative(distDir, full).replace(/\\/g, "/");
        routes[rel] = countHtmlElements(readFileSync(full, "utf8"));
      }
    }
  };
  walk(distDir);
  if (Object.keys(routes).length === 0) {
    console.error(`${P}✖ --dist 在 ${distDir} 下未找到任何 .html（先跑 web build）`);
    process.exit(1);
  }
  // /sites 分页取最大值登记为 sites/p/max.html，与预算表同口径
  const pageKeys = Object.keys(routes).filter((k) => /^sites\/p\/\d+\.html$/.test(k));
  if (pageKeys.length > 0) {
    routes["sites/p/max.html"] = Math.max(...pageKeys.map((k) => routes[k]));
  }
  return { distDir, routes };
}

async function measureLive(base) {
  const { chromium } = await import("@playwright/test");
  let browser;
  for (const opts of [{ headless: true }, { headless: true, channel: "chrome" }]) {
    try {
      browser = await chromium.launch(opts);
      break;
    } catch {}
  }
  if (!browser) throw new Error("无法启动浏览器（Playwright 默认与系统 Chrome 均失败）");
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(base.replace(/\/$/, "") + "/", { waitUntil: "networkidle", timeout: 180_000 });
    await page.waitForTimeout(1200);
    const homeInitialNodes = await page.evaluate(() => document.querySelectorAll("*").length);
    // 点张数最大的「展开全部」：逐帧采样全页卡片数，终点须与按钮承诺一致
    const expand = await page.evaluate(async () => {
      const toggles = Array.from(document.querySelectorAll("[data-group-toggle]"));
      let best = null;
      let expected = 0;
      for (const btn of toggles) {
        const m = /展开全部\s*(\d+)\s*个/.exec(btn.textContent ?? "");
        const n = m ? Number(m[1]) : 0;
        if (n > expected) {
          expected = n;
          best = btn;
        }
      }
      if (!best) return null;
      best.scrollIntoView({ block: "center" });
      await new Promise((r) => setTimeout(r, 600));
      // 网格定位：直属组开关就在网格内；子分类开关在组头里、网格是组包装的直子。
      // 逐级上爬找「直子含网格」的祖先，绝不能拿 section 的第一个网格顶替。
      let grid = best.closest("[data-nav-grid]");
      if (!grid) {
        let el = best.parentElement;
        while (el && !grid) {
          grid = el.querySelector(":scope > [data-nav-grid]");
          el = el.parentElement;
        }
      }
      const countCards = () =>
        grid ? grid.querySelectorAll(":scope > .nav-card-deferred").length : document.querySelectorAll(".nav-card-deferred").length;
      const samples = [{ t: 0, cards: countCards() }];
      const start = performance.now();
      best.click();
      await new Promise((resolvePromise) => {
        let stable = 0;
        let last = samples[0].cards;
        const tick = () => {
          const cards = countCards();
          samples.push({ t: Math.round(performance.now() - start), cards });
          stable = cards === last ? stable + 1 : 0;
          last = cards;
          if (cards >= expected || stable >= 40 || performance.now() - start > 60_000) resolvePromise();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return { samples, finalCards: countCards(), expected };
    });
    await page.goto(base.replace(/\/$/, "") + "/sites", { waitUntil: "networkidle", timeout: 180_000 });
    await page.waitForTimeout(800);
    const sitesNodes = await page.evaluate(() => document.querySelectorAll("*").length);
    return {
      homeInitialNodes,
      sitesNodes,
      frameSamples: expand?.samples ?? [],
      expandFinalCards: expand?.finalCards,
      expandExpectedCards: expand?.expected,
    };
  } finally {
    await browser.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const budget = loadBudget(opts.budget);
  if (opts.dist === null && !opts.url) {
    console.error(`${P}✖ 用法：node scripts/check-dom-budget.mjs --dist | --url=http://127.0.0.1:3000`);
    process.exit(1);
  }
  const measurements = {};
  if (opts.dist !== null) {
    const { distDir, routes } = measureDist(opts.dist);
    measurements.routes = routes;
    if (!opts.json) {
      const top = Object.entries(routes).sort((a, b) => b[1] - a[1]).slice(0, 5);
      console.log(`${P}--dist ${distDir}：${Object.keys(routes).length} 份预渲染 HTML，DOM 元素数 Top5：`);
      for (const [rel, n] of top) console.log(`    ${rel} → ${n} 节点`);
    }
  }
  if (opts.url) {
    Object.assign(measurements, await measureLive(opts.url));
    if (!opts.json) {
      console.log(
        `${P}--url ${opts.url}：首页初始 ${measurements.homeInitialNodes} 节点，/sites ${measurements.sitesNodes} 节点，` +
          `展开单帧最大新增 ${maxFrameCardsFromSamples(measurements.frameSamples)} 卡，终点 ${measurements.expandFinalCards}/${measurements.expandExpectedCards} 卡`,
      );
    }
  }
  const violations = evaluateDomBudget(measurements, budget);
  if (opts.json) {
    console.log(JSON.stringify({ ok: violations.length === 0, violations, measurements }, null, 2));
  } else if (violations.length === 0) {
    console.log(`${P}✔ DOM 预算通过`);
  } else {
    for (const v of violations) console.log(`${P}✖ ${v}`);
  }
  process.exit(violations.length === 0 ? 0 : 1);
}

const invokedUrl = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (invokedUrl === import.meta.url) {
  main().catch((err) => {
    console.error(`${P}✖ 检查失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
