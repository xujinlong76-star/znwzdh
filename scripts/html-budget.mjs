#!/usr/bin/env node
/**
 * 首页 HTML 预算哨兵。
 *
 * 背景：首页把全量站点数据与卡片一次性 SSR 进 HTML，历史上 1013 站时
 * dev HTML 达到 7.5MB。体积不会突然爆炸，但会随每次「顺手加个字段」
 * 缓慢爬升——等到 CWV 报警已经晚了两周。这里在部署后量一次，超预算即失败。
 *
 * 用法（线上 URL 模式）：
 *   node scripts/html-budget.mjs --url=https://your.site/ --max-kb=1500
 *   node scripts/html-budget.mjs --url=http://localhost:3000 --json
 *
 * 用法（产物模式，CI test-web 用）：量 next build 落盘的预渲染 HTML，
 * 取其中最大一份与预算比对。`/` 是动态渲染，不在预渲染产物里，仍由
 * seo-audit-prod 对线上量。
 *   node scripts/html-budget.mjs --dist --max-kb=4096
 *   node scripts/html-budget.mjs --dist=apps/web/.next/server/app --json
 * 默认目录：apps/web/.next/server/app（仓库根运行），退到 .next/server/app；
 * 两个都不存在时明确报错退出 1，绝不静默放行。
 *
 * 数据来源判据（provenance）：数据贫化构建下体积天然变小，只看字节会
 * 误判「通过」。--dist 除量体积外，还从产物抽取三类探针：
 *   degradedCatalog":true → 兜底数据标记；"hubId":" → 站点数；
 *   "videoConfig": → 视频数（各文件计数取全产物最大值）。
 * 三态 verdict=live|degraded|unknown；--require-live-data 可让非 live 直接失败。
 *   node scripts/html-budget.mjs --dist --max-kb=4096 --require-live-data
 *   node scripts/html-budget.mjs --dist --min-sites=1000 --json
 *
 * 注意：量的是**解压后**的 HTML 字节数（fetch 自动解压）。CDN 压缩率另计，
 * 这里盯的是解析与传输前的原始载荷，与 RSC 序列化膨胀直接相关。
 *
 * flight 预算（2026-12-03 首页分片后新增）：URL/文件模式除总字节外，
 * 还量 RSC flight 载荷字节（scripts/lib/html-flight.mjs），超
 * --flight-max-kb（默认 1536，env HOME_FLIGHT_BUDGET_KB 可覆盖）即失败。
 * 阈值依据（2026-12-03 生产构建 + 实况 6,677 站目录量测）：分片后
 * flight 1,087,302 B（1061.8 KB），1536 KB 留约 45% 余量容纳目录
 * 增长与分类重排；全量直出 flight 2,888,095 B（2820.4 KB）必红。
 *
 * 文件模式（量本地 HTML，如 curl 落盘的首页）：
 *   node scripts/html-budget.mjs --file=home.html --flight-max-kb=1024
 *
 * 完整性（2026-12-12 首页截断事故）：200 不等于完整——resume 响应曾截在
 * 恰好 1,572,864 B 且 Content-Length 亦然。URL/文件/产物三模式一律断言
 * 文档以 </html> 结尾（允许尾随空白），截断即 exit 1。
 *
 * PPR 壳占位（2026-12-13 PR #643 CI 实证）：Cache Components + CSP nonce
 * 档下根布局 await connection()，全站路由判 ƒ 动态渲染，next build 为
 * 每条路由落一份 0 B 的 .html 占位 + 同名 .meta（内含 "postponed"
 * resumable state，请求期 resume 补齐整页）。这不是截断——138 份产物里
 * 137 份 0 B 且与含 postponed 的 .meta 一一对应。--dist 口径据此区分：
 * 0 B 且同名 .meta 含 postponed = 合法 PPR 壳占位（壳载荷在 .meta 里，
 * 同受 --max-kb 预算约束，预算意图不因形态变化落空）；0 B 无 postponed
 * .meta、或非空不以 </html> 结尾，仍判截断 exit 1。
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { flightWithinBudget } from "./lib/html-flight.mjs";

const args = process.argv.slice(2);
// 取 --name=value 形式的命令行参数，缺失返回 null
const valueOf = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const maxKb = Number(valueOf("max-kb") ?? process.env.HTML_BUDGET_KB ?? 4096);
const flightMaxKb = Number(
  valueOf("flight-max-kb") ?? process.env.HOME_FLIGHT_BUDGET_KB ?? 1536,
);
const minSites = Number(valueOf("min-sites") ?? 1000);
const json = args.includes("--json");
const requireLiveData = args.includes("--require-live-data");
const timeoutMs = Number(process.env.HTML_BUDGET_TIMEOUT_MS ?? 30_000);

if (!Number.isFinite(maxKb) || maxKb <= 0) {
  console.error("✖ --max-kb 必须是正数");
  process.exit(1);
}
if (!Number.isFinite(minSites) || minSites < 0) {
  console.error("✖ --min-sites 必须是非负数");
  process.exit(1);
}
// flight 预算与超时同样必须 fail-closed：--flight-max-kb=Infinity（或 env
// HOME_FLIGHT_BUDGET_KB=Infinity）时 bytes <= Infinity 恒真，flight 预算被
// 静默绕过假绿（2026-12-31 实测：2.9MB flight 默认 exit 1、Infinity exit 0）；
// NaN/负数虽判红但报错指向载荷而非参数，一并在此点名。timeoutMs 为
// NaN/Infinity/负数时 AbortSignal.timeout 直接抛错，同样提前点名。
if (!Number.isFinite(flightMaxKb) || flightMaxKb <= 0) {
  console.error("✖ --flight-max-kb 必须是正数");
  process.exit(1);
}
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
  console.error("✖ HTML_BUDGET_TIMEOUT_MS 必须是正数");
  process.exit(1);
}

// --dist 可能是裸 flag（--dist）或带值（--dist=<dir>）。
const distFlag = valueOf("dist") ?? (args.includes("--dist") ? "" : null);

if (distFlag !== null) {
  const candidates = distFlag
    ? [resolve(distFlag)]
    : [resolve("apps", "web", ".next", "server", "app"), resolve(".next", "server", "app")];
  const distDir = candidates.find((d) => existsSync(d));
  if (!distDir) {
    console.error(
      `✖ --dist 找不到预渲染产物目录：${candidates.join(" / ")}（先跑 web build）`,
    );
    process.exit(1);
  }

  // 递归收全部 *.html（预渲染页）：体积仍以 statSync 字节为准；
  // 同时每个文件只读一次内容，抽取数据来源探针（兜底标记 / 站点数 / 视频数）。
  const files = [];
  let degradedFlag = false;
  let sites = 0;
  let videos = 0;
  // 数文本里某子串的不重叠出现次数
  const countOccurrences = (text, needle) => {
    let n = 0;
    let pos = 0;
    while ((pos = text.indexOf(needle, pos)) !== -1) {
      n += 1;
      pos += needle.length;
    }
    return n;
  };
  // 递归扫描构建产物里的 HTML：统计最大 hubId/videoConfig 出现数与各文件体积
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".html")) {
        const bytes = statSync(full).size;
        const content = readFileSync(full, "utf8");
        // RSC flight 产物把内部引号序列化成 \"（如 \"hubId\":\"nav-x\"）；
        // 先归一化成未转义形态，夹具的裸字面量与真实产物的转义形态都能数到。
        const normalized = content.replace(/\\"/g, '"');
        if (normalized.includes('degradedCatalog":true')) degradedFlag = true;
        sites = Math.max(sites, countOccurrences(normalized, '"hubId":"'));
        videos = Math.max(videos, countOccurrences(normalized, '"videoConfig":'));
        // PPR 壳占位判别（见文件头）：0 B .html 须有同名 .meta 且含
        // "postponed" resumable state 才算合法壳；壳载荷字节 = .meta
        // 字节，同受预算约束。无此证据的 0 B 与非空截断同判 incomplete。
        let shellBytes = 0;
        let postponedShell = false;
        if (bytes === 0) {
          const metaPath = full.replace(/\.html$/, ".meta");
          if (existsSync(metaPath)) {
            const meta = readFileSync(metaPath, "utf8");
            if (meta.includes('"postponed"')) {
              postponedShell = true;
              shellBytes = statSync(metaPath).size;
            }
          }
        }
        files.push({
          rel: relative(distDir, full),
          bytes,
          shellBytes,
          postponedShell,
          complete: postponedShell || /<\/html>\s*$/i.test(content),
        });
      }
    }
  };
  walk(distDir);

  if (files.length === 0) {
    console.error(`✖ --dist 在 ${distDir} 下未找到任何 .html（先跑 web build）`);
    process.exit(1);
  }

  // 三态判据：无探针=unknown；兜底标记或站点数不足=degraded；否则 live。
  let verdict;
  if (!degradedFlag && sites === 0 && videos === 0) verdict = "unknown";
  else if (degradedFlag || sites < minSites) verdict = "degraded";
  else verdict = "live";
  const liveOk = verdict === "live";

  files.sort((a, b) => b.bytes - a.bytes);
  const top = files.slice(0, 3);
  const max = top[0];
  const maxKbActual = Number((max.bytes / 1024).toFixed(1));
  const budgetBytes = Math.round(maxKb * 1024);
  const incomplete = files.filter((f) => !f.complete);
  // PPR 壳载荷（.meta postponed）同受预算：形态从 .html 迁到 .meta
  // 后预算判据不能落空，否则壳膨胀到任意大都判绿。
  const postponedShells = files.filter((f) => f.postponedShell);
  const maxShell = postponedShells.reduce(
    (best, f) => (f.shellBytes > (best?.shellBytes ?? -1) ? f : best),
    null,
  );
  const shellOk = !maxShell || maxShell.shellBytes <= budgetBytes;
  const ok = max.bytes <= budgetBytes && shellOk && incomplete.length === 0;
  const exitCode = !ok || (requireLiveData && !liveOk) ? 1 : 0;
  const provenance = { verdict, sites, videos, degradedFlag, minSites, requireLiveData };

  if (json) {
    console.log(
      JSON.stringify({
        mode: "dist",
        dist: distDir,
        files: files.length,
        maxFile: max.rel,
        maxBytes: max.bytes,
        maxKb: maxKbActual,
        budgetKb: maxKb,
        ok,
        incomplete: incomplete.map((f) => f.rel),
        postponedShells: postponedShells.length,
        maxShellFile: maxShell ? maxShell.rel.replace(/\.html$/, ".meta") : null,
        maxShellBytes: maxShell ? maxShell.shellBytes : 0,
        provenance,
      }),
    );
  } else {
    console.log(
      `${ok ? "✔" : "✖"} --dist ${distDir}：${files.length} 份预渲染 HTML，最大 ${max.rel} → ${maxKbActual} KB（预算 ${maxKb} KB）`,
    );
    for (const f of top) {
      console.log(`    ${f.rel} → ${(f.bytes / 1024).toFixed(1)} KB`);
    }
    if (postponedShells.length > 0) {
      console.log(
        `    其中 ${postponedShells.length} 份为 PPR 壳占位（0 B .html + postponed .meta），最大壳 ${maxShell.rel.replace(/\.html$/, ".meta")} → ${(maxShell.shellBytes / 1024).toFixed(1)} KB（预算 ${maxKb} KB）`,
      );
    }
    if (!shellOk) {
      console.log(
        `✖ PPR 壳载荷超预算 ${maxShell.rel.replace(/\.html$/, ".meta")}：${maxShell.shellBytes} B > ${budgetBytes} B`,
      );
    }
    for (const f of incomplete) {
      console.log(
        f.bytes === 0
          ? `✖ 截断产物 ${f.rel}：0 B 且无 postponed .meta 壳证据`
          : `✖ 截断产物 ${f.rel}：不以 </html> 结尾（${f.bytes} B）`,
      );
    }
    if (!liveOk) {
      console.log(
        `⚠ 本次为数据贫化/不可判定构建，产物站点 ${sites} 条（阈值 ${minSites}），体积判定不可作为真实数据下的验收证据`,
      );
    }
    if (requireLiveData && !liveOk) {
      console.log(
        `✖ --require-live-data 要求真实数据构建，但本次 verdict=${verdict}（站点 ${sites} 条，阈值 ${minSites}）`,
      );
    }
  }
  process.exit(exitCode);
}

const filePath = valueOf("file");

function reportMeasured(label, body) {
  const bytes = Buffer.byteLength(body, "utf8");
  const kb = Number((bytes / 1024).toFixed(1));
  const budgetBytes = Math.round(maxKb * 1024);
  const sizeOk = bytes <= budgetBytes;
  const flight = flightWithinBudget(body, flightMaxKb);
  const flightKb = Number((flight.bytes / 1024).toFixed(1));
  const complete = /<\/html>\s*$/i.test(body);
  const ok = sizeOk && flight.ok && complete;
  if (json) {
    console.log(
      JSON.stringify({
        label,
        bytes,
        kb,
        budgetKb: maxKb,
        flightBytes: flight.bytes,
        flightKb,
        flightChunks: flight.chunks,
        flightBudgetKb: flightMaxKb,
        complete,
        ok,
      }),
    );
  } else {
    console.log(`${sizeOk ? "✔" : "✖"} ${label} → ${kb} KB（预算 ${maxKb} KB）`);
    console.log(
      `${flight.ok ? "✔" : "✖"} flight 载荷 ${flightKb} KB（${flight.chunks} 块，预算 ${flightMaxKb} KB）`,
    );
    console.log(
      complete
        ? "✔ 文档完整（以 </html> 结尾）"
        : "✖ 文档截断：不以 </html> 结尾（200 不等于完整，2026-12-12 事故）",
    );
    if (!flight.ok) {
      console.log(
        "  flight 超预算：首页分片可能被改回全量直出（首屏只应带首屏分类 + 轻量索引）",
      );
    }
  }
  return ok;
}

if (filePath !== null) {
  const abs = resolve(filePath);
  if (!existsSync(abs)) {
    console.error(`✖ --file 找不到文件：${abs}`);
    process.exit(1);
  }
  const ok = reportMeasured(abs, readFileSync(abs, "utf8"));
  process.exit(ok ? 0 : 1);
}

const url = valueOf("url") ?? process.env.NAVHUB_SITE_URL ?? "";

if (!/^https?:\/\/[^/?#\s]+\/?/i.test(url)) {
  console.error("✖ 缺少 URL：用 --url=https://your.site 或设置 NAVHUB_SITE_URL");
  process.exit(1);
}

try {
  const res = await fetch(url, {
    headers: { "user-agent": "NavHub-HTML-Budget/1.0", "accept-encoding": "gzip, br" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const body = await res.text();
  const ok = reportMeasured(url, body);
  process.exit(ok ? 0 : 1);
} catch (error) {
  console.error(`✖ 检查失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
