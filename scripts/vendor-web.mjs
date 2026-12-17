
import { mkdirSync, writeFileSync, existsSync, rmSync, readdirSync, statSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, relative } from "node:path";
import { walkAndCopy, pruneGeneratedDirs } from "./lib/walk-copy.mjs";

const ROOT = resolve(".");
const TARGET = join(ROOT, "apps", "web");
/**
 * 上游底座默认固定到具体 commit（升级建议 P0/近期项：构建可复现）。
 *
 * 以前默认 `main`：上游一push，同一个仓库标签就会产出不同的 apps/web，
 * Docker 与 CI 的产物不可复现，且上游坏提交会直接打挂我们的门禁。
 * 现在默认取 apps/web-overlay/UPSTREAM.md 记录的 commit；需要升级底座时：
 *   1. 显式传 ref 跑一次：node scripts/vendor-web.mjs <新 sha>
 *   2. 回归通过后把新 sha 写回 UPSTREAM.md（与 check-upstream-ref.mjs 的校验同源）
 * codeload 的 /tar.gz/<ref> 对 branch / tag / sha 都有效，因此下面的 URL 不再拼 refs/heads/。
 */
const DEFAULT_REF = "6ba74fab9f86aa6ba4e276c002128a8f5a0acc0a";
const REF = process.argv[2] || process.env.NAVSPHERE_REF || DEFAULT_REF;
const API = { "User-Agent": "navhub" };

console.log("[vendor] ref=" + REF);

// 0) NavHub-owned config is copied as part of the overlay below. In a partial Docker
// context the install-time apps/web/package.json may only be a placeholder; never let
// upstream replace the real manifest. No extra download/overlay path is needed here.
const OVERLAY = join(ROOT, "apps", "web-overlay");
if (!existsSync(OVERLAY)) {
  console.error("[vendor] overlay not found: " + OVERLAY);
  process.exit(1);
}
const overlayManifest = JSON.parse(readFileSync(join(OVERLAY, "package.json"), "utf8"));
const webManifestPath = join(TARGET, "package.json");
const placeholderManifest = existsSync(webManifestPath)
  ? JSON.parse(readFileSync(webManifestPath, "utf8"))
  : null;
const hasRealWebManifest = Boolean(placeholderManifest?.dependencies?.next);
if (!hasRealWebManifest) {
  mkdirSync(TARGET, { recursive: true });
  writeFileSync(webManifestPath, JSON.stringify(overlayManifest, null, 2) + "\n");
  console.log("[vendor] restored apps/web/package.json from overlay manifest");
}

// 1) upstream revision
let sha = "unknown";
// commitDate：上游 commit 的提交时刻（ISO），供 UPSTREAM.md 的日期行使用——确定性来源，
// 不用运行时钟（同一 REF 重 vendor 必须逐字节相同）。
let commitDate = null;
try {
  const r = await fetch("https://api.github.com/repos/tianyaxiang/NavSphere/commits/" + REF, { headers: API });
  if (r.ok) {
    const data = await r.json();
    sha = data.sha;
    commitDate = data.commit?.committer?.date ?? null;
  }
} catch { /* offline ok */ }
// API 失败（离线/限流）时不写 unknown：REF 本身就是 pinned 的 40 位
// commit，解析出的 commit 就是它；只有分支/tag 之类的可变 ref 才保留 unknown。
if (sha === "unknown" && /^[0-9a-f]{40}$/i.test(REF)) sha = REF;
console.log("[vendor] upstream sha=" + sha);

// 2) download tarball
// 缓存文件按 ref 命名：升级底座（换 sha）时不会误用旧 ref 的缓存；
// 只有不可变 ref（40 位 sha）才允许复用缓存，分支/tag 情况一律重新下载。
const url = "https://codeload.github.com/tianyaxiang/NavSphere/tar.gz/" + REF;
const refKey = REF.replace(/[^0-9a-zA-Z._-]/g, "").slice(0, 16) || "default";
const tgz = join(ROOT, ".vendor-ns-" + refKey + ".tgz");
const immutableRef = /^[0-9a-f]{40}$/i.test(REF);

// 下载上游 tarball：fetch 最多 3 次，失败回退系统 curl（Windows 加 --ssl-no-revoke）；成功落盘后返回。
async function downloadTarball() {
  console.log("[vendor] downloading " + url);
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: API, signal: AbortSignal.timeout(60000) });
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        writeFileSync(tgz, buf);
        console.log("[vendor] downloaded " + (buf.length / 1024).toFixed(0) + " KB");
        return;
      }
      console.warn("[vendor] HTTP " + res.status + " (attempt " + (i + 1) + "/3)");
    } catch (e) {
      if (i === 2) {
        // fetch 失败（本机代理/证书链问题）时回退到系统 curl：
        // Windows 的 Schannel 需要 --ssl-no-revoke 跳过吊销检查，Linux/macOS 不认识该参数
        const curl = process.platform === "win32" ? "curl.exe" : "curl";
        const curlArgs = ["-L", "--fail", "-o", tgz, url];
        if (process.platform === "win32") curlArgs.splice(1, 0, "--ssl-no-revoke");
        console.warn("[vendor] fetch failed (" + e.message + "), falling back to " + curl);
        try {
          execFileSync(curl, curlArgs, { stdio: "inherit" });
          return;
        } catch (curlErr) {
          console.error("[vendor] download failed via fetch and curl", curlErr);
          process.exit(1);
        }
      }
    }
    await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
  }
  console.error("[vendor] download failed after 3 attempts");
  process.exit(1);
}

let reusedCache = false;
if (immutableRef && existsSync(tgz)) {
  try {
    const size = statSync(tgz).size;
    if (size > 100 * 1024) {
      console.log("[vendor] reusing cached " + tgz + " (" + (size / 1024).toFixed(0) + " KB)");
      reusedCache = true;
    }
  } catch { /* 读不到当作无缓存 */ }
}
if (!reusedCache) await downloadTarball();

// 3) extract to a staging dir（缓存损坏时删掉重下一次，只自愈一次）
const stage = join(ROOT, ".vendor-stage");
for (let attempt = 0; ; attempt++) {
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage, { recursive: true });
  try {
    // Windows GNU tar treats backslash drive paths as remote hosts.
    // 但 Windows 自带的 bsdtar（C:\Windows\system32\tar.exe）不认 --force-local，
    // 只认 GNU tar。两者都可能在 PATH 上（Git for Windows 装 GNU tar、系统装 bsdtar），
    // 所以不能按平台硬选：先试带 --force-local 的 GNU 形态，不认就退回通用形态。
    // 路径已统一成正斜杠，通用形态不会再把盘符当远端主机。
    const outStage = stage.replaceAll("\\", "/");
    const variations = process.platform === "win32"
      ? [["--force-local", "-xzf", tgz, "-C", outStage], ["-xzf", tgz, "-C", outStage]]
      : [["-xzf", tgz, "-C", outStage]];
    let extracted = false;
    for (const tarArgs of variations) {
      try {
        execFileSync("tar", tarArgs, { stdio: "inherit" });
        extracted = true;
        break;
      } catch { /* 换下一种 tar 形态 */ }
    }
    if (!extracted) throw new Error("tar 解包失败（GNU 与 bsdtar 两种形态都不可用）");
    break;
  } catch (e) {
    if (attempt >= 1) {
      console.error("[vendor] tarball extract failed: " + e);
      process.exit(1);
    }
    console.warn("[vendor] cached tarball unusable; re-downloading once");
    rmSync(tgz, { force: true });
    await downloadTarball();
  }
}
const inner = readdirSync(stage).map((d) => join(stage, d)).find((p) => {
  try { return readdirSync(p).length > 0; } catch { return false; }
});
if (!inner) { console.error("[vendor] nothing extracted"); process.exit(1); }

// 4) preserve NavHub-owned files: the whole overlay is applied AFTER the
//    upstream copy, so overlay always wins (single source of truth).

// 4b) NavHub 自有文件清单：git 跟踪的 apps/web/*（即 overlay + package.json /
// next.config.js 等手改文件）。上游 tarball 会覆盖这些同名文件——历史上曾把
// React 19 的 package.json 打回上游的 React 18，导致 CI frozen-lockfile 全红。
// 因此上游拷贝时跳过它们（overlay 步骤随后仍会覆盖 overlay 拥有的文件）。
// UPSTREAM.md 除外：它是本脚本每次生成的来源记录，必须重写。
// 注意：如果目标位置不存在该文件则仍正常拷贝（全新目录 / Docker 构建不受影响）。
let ownedRelPaths = new Set();
try {
  const tracked = execFileSync("git", ["ls-files", "--", "apps/web"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    .split("\n").map((s) => s.trim()).filter(Boolean);
  for (const t of tracked) {
    if (t === "apps/web/UPSTREAM.md") continue;
    if (t.startsWith("apps/web/")) ownedRelPaths.add(t.slice("apps/web/".length));
  }
  console.log("[vendor] preserving " + ownedRelPaths.size + " NavHub-owned tracked files");
} catch {
  // 无 .git 时回退（Docker 构建上下文默认排除 .git）：用 overlay 文件列表 +
  // 已知的根级手改文件推导。目标目录初始为空时跳过逻辑自然不生效。
  console.log("[vendor] no git history; deriving owned-file list from overlay");
  // 递归收集目录下全部文件的相对路径（无 git 历史时，从 overlay 反推自有文件清单）。
  const walk = (dir, base) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p, base);
      else ownedRelPaths.add(relative(base, p).split("\\").join("/"));
    }
  };
  walk(OVERLAY, TARGET);
  for (const rel of ["package.json", "next.config.js", "tsconfig.json", "eslint.config.mjs", "postcss.config.js", "tailwind.config.js", "LICENSE"]) {
    ownedRelPaths.add(rel);
  }
  ownedRelPaths.delete("UPSTREAM.md");
}

// 5) copy upstream over the target
// 注意：不用 cpSync(src, dst, { recursive: true }) 一次性拷目录——
// 在部分 Windows 环境下递归 cpSync 会 EIO（Access is denied），而单文件
// cpSync 正常；这里复用与 overlay 相同的逐文件 walkAndCopy，可靠且跨平台。
// 另：walkAndCopy 本身按名字跳过 node_modules / .next，因此只清构建缓存 .next，
// 不动 node_modules（CI 的 install 早于 vendor，删了就没有任何东西再装回来）。
pruneGeneratedDirs(TARGET, { log: console.log });
const upstreamCounter = { count: 0 };
walkAndCopy(inner, TARGET, { targetRoot: TARGET, skipRel: ownedRelPaths, counter: upstreamCounter, log: console.log });
console.log("[vendor] copied upstream: " + upstreamCounter.count + " files");

// 6) apply NavHub overlay (storage seam + all self-built pages/components)
const overlayCounter = { count: 0 };
walkAndCopy(OVERLAY, TARGET, { targetRoot: TARGET, counter: overlayCounter, log: console.log });
console.log("[vendor] applied overlay: " + overlayCounter.count + " files");

// 6b) prune obsolete/redundant upstream artifacts (Cloudflare/docker duplicates, unused docs)
// src/middleware.ts：Next 16 起 middleware 更名为 proxy（运行时固定 nodejs），overlay 的
// 事实源已是 src/proxy.ts；上游 tarball 仍带 middleware.ts，且 overlay 不再 own 它，
// 不修剪会让 vendored 产物里 middleware/proxy 并存（Next 16 直接报错）。
// .eslintrc.json：ESLint 已迁扁平配置（eslint.config.mjs，见 next-lint-to-eslint-cli
// codemod），上游的 eslintrc 属陈旧格式；ESLint 9+ 本身不读它，修剪只为避免歧义。
// [...nextauth]/auth.ts、config.ts 与 components/admin/user-nav.tsx：ADR-0012 P2/P3
// 已把 web 侧认证切到 better-auth（宿主 apps/api，[...nextauth]/route.ts 改为透明
// 转发）并移除 next-auth 依赖；上游这三个文件仍 import next-auth，不修剪会让
// vendored 树的 tsc/next build 以 TS2307 失败。overlay 无任何引用指向它们。
// auth/config 由 overlay 影子覆写（见修剪清单内注）；user-nav 影子已于
// 2026-12-11 删除（D6，零引用），改为在此修剪上游原文件。
for (const rel of [
  "_worker.js",
  "wrangler.toml",
  "vercel.json",
  "pnpm-lock.yaml",
  "apps",
  "packages",
  "README-CN.md",
  "README-EN.md",
  "doc",
  "docker",
  "docs",
  "functions",
  "src/middleware.ts",
  ".eslintrc.json",
  // P2（ADR-0012）后 next-auth 已全清，上游 tarball 仍带三个 next-auth 时代孤儿
  // （auth.ts / config.ts 挂在 [...nextauth] 路由目录、user-nav.tsx 引 next-auth/react）。
  // auth/config 处置为 overlay 同名影子覆写（be79b1bff 置空），影子在第 6 步随
  // overlay 落地，此处不得修剪——修剪会把影子删掉，check:generated 判 overlay
  // 文件缺失（#335 首跑 CI 红根因）。user-nav 影子已于 2026-12-11 随 D6 删除
  // （全仓零引用），改在此修剪上游原文件，否则 next-auth import 会复活。
  "src/components/admin/user-nav.tsx",
  // D4（2026-12-11）：/api/site-config 是上游写死默认配置的假路由（零消费者，
  // 真实配置走 lib/site-config-source + /api/site）；overlay 影子已删，须修剪
  // 上游原文件，否则 vendor 后假路由复活。
  "src/app/api/site-config",
  // R58（2026-12-05 安全审计，Medium）：死代码 IconUploader——浏览器直传 GitHub，
  // token 取自 NEXT_PUBLIC_GITHUB_TOKEN 且无任何校验，全仓零引用。首选删除；
  // 该文件只存在于上游底座、overlay 无同名文件，须进修剪清单否则每次 vendor 都会复活。
  "src/app/admin/navigation/components/IconUploader.tsx",
  // 扩展删除（2026-12-11）：api/extension/[id] 是上游 NavSphere 的导航项更新
  // 路由（overlay 影子曾覆写为 verifyAdminSession 版），与 api/navigation/[id]
  // 的 PUT 重复且全仓零调用方。overlay 影子已随 /extension 一并删除，上游原版
  // 仍 import 已不存在的 `auth` 导出（next-auth 时代），不修剪会让 vendored 树
  // tsc 以 TS2305 失败——须进修剪清单，否则每次 vendor 都会复活（同 R58 口径）。
  "src/app/api/extension/[id]/route.ts",
  // 依赖清理（2026-12-03）：next-auth 类型残留与零引用 registry 组件/编辑器随
  // 未用依赖一并修剪；三个 next-auth 孤儿文件不在此列（影子覆写处置，见上）。
  "src/types/next-auth.d.ts",
  // 拖拽收敛（2026-12-07）：@hello-pangea/dnd 已全仓移除（管理端迁 @dnd-kit 单栈），
  // 上游 tarball 仍带其模块类型声明 dnd.d.ts；不修剪会让 admin-sortable-guard
  // 的「pangea 零残留」在 vendored 树上误红，且声明指向已删依赖。
  "src/types/dnd.d.ts",
  "src/components/ui/json-editor.tsx",
  "src/registry/new-york/ui/accordion.tsx",
  "src/registry/new-york/ui/aspect-ratio.tsx",
  "src/registry/new-york/ui/carousel.tsx",
  "src/registry/new-york/ui/collapsible.tsx",
  "src/registry/new-york/ui/context-menu.tsx",
  "src/registry/new-york/ui/drawer.tsx",
  "src/registry/new-york/ui/hover-card.tsx",
  "src/registry/new-york/ui/menubar.tsx",
  "src/registry/new-york/ui/navigation-menu.tsx",
  "src/registry/new-york/ui/radio-group.tsx",
  "src/registry/new-york/ui/resizable.tsx",
  "src/registry/new-york/ui/slider.tsx",
  "src/registry/new-york/ui/toggle-group.tsx",
  // D-03/D-07（2026-12-11 全站深扫）：site-config 死消费链与误导性空壳。
  // site-provider/dynamic-metadata 全仓零引用（真实站点配置走 readSiteSettings）；
  // src/app/middleware.ts 位于 app/ 下 Next 不加载，是误导性死代码（真入口 proxy.ts）；
  // admin/user-nav.tsx 的 overlay 影子已随本批删除（AdminLayoutClient 自带用户菜单，
  // 全仓无人 import），上游版引 next-auth/react 须修剪防复活；
  // api/home/site 路由的 overlay 版已随本批删除（无消费方），上游版声明
  // runtime='edge'，与 cacheComponents 不兼容会让 next build 直接失败（PR #637
  // CI 实证），须修剪防复活。
  "src/components/site-provider.tsx",
  "src/components/dynamic-metadata.tsx",
  "src/app/middleware.ts",
  "src/components/admin/user-nav.tsx",
  // D-03（2026-12-11 全站深扫）同批漏登记、2026-12-12 PR #636 CI 实锤：
  // /api/home/site 无消费方已删 overlay 影子，但上游同名路由带
  // runtime='edge' 段配置，与 cacheComponents 不兼容，vendor 复活后
  // next build 直接失败（DIY E2E / ISR 抽查双红根因）。修剪防复活。
  "src/app/api/home/site/route.ts",
  // M3（2026-12-11 全站深扫）：video-offline-storage 是与统一离线清单
  // 并存的第二存储（仅元数据包+无消费方的加密分块 API），已删除并迁移
  // 旧包进 offline-video-cache，修剪防复活。
  "src/lib/video-offline-storage.ts",
]) {
  const p = join(TARGET, rel);
  if (existsSync(p)) rmSync(p, { recursive: true, force: true });
}

// 7) write UPSTREAM.md
// 日期行取上游 commit 的提交时刻（步骤 1 的 API 响应，离线/限流失败时回退确定性常量）：
// 不用运行时钟——apps/web/UPSTREAM.md 是入库产物，同一 REF 重 vendor 必须逐字节相同，
// 否则同一个 pin 的镜像每次构建内容都不同（构建可复现红线，check-upstream-ref 守卫）。
const vendoredAt = commitDate || "1970-01-01T00:00:00.000Z";
writeFileSync(join(TARGET, "UPSTREAM.md"), [
  "# NavSphere upstream",
  "",
  "This directory is derived from [NavSphere](https://github.com/tianyaxiang/NavSphere) (MIT licensed).",
  "",
  "- Upstream ref: " + REF,
  "- Upstream commit: " + sha,
  "- Upstream commit date: " + vendoredAt,
  "- Re-vendor: node scripts/vendor-web.mjs",
  "",
  "NavHub-owned files live in apps/web-overlay/ (applied on top of upstream):",
  "- src/lib/storage-adapter.ts -- storage seam (github | http | sqlite)",
  "- src/lib/github.ts -- facade keeping upstream's two-function signature",
  "- src/lib/navhub-api.ts, src/lib/identity.ts, src/hooks/useFavorites.ts",
  "- src/components/search-palette.tsx, favorite-button.tsx, ...",
  "- src/app/tags|hot|favorites|site/[id]|admin/jobs|admin/stats pages",
  "",
].join("\n"), "utf8");

rmSync(tgz, { force: true });
rmSync(stage, { recursive: true, force: true });

const files = readdirSync(TARGET);
console.log("[vendor] done. apps/web entries: " + files.length);
console.log("[vendor] " + files.slice(0, 18).join(", "));
