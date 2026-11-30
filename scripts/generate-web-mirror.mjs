/**
 * 生成 apps/web 镜像（apps/web-overlay -> apps/web）。
 *
 * apps/web 现在是一个 GENERATED 产物，不再是手维护的双胞胎。
 * 跑 `pnpm mirror:web`（即本脚本）即可从唯一事实源 apps/web-overlay 重新生成。
 * `check:overlay` / `check:generated` 是纯校验，不会调用本脚本、不会自动修复漂移；
 * 需要修复时显式执行 `pnpm mirror:web` 后再复查。
 *
 * 语义：把 overlay 整棵树「合并式」拷贝进 apps/web —— overlay 的每个非排除文件逐文件
 * 覆盖 web 的同名文件；web 里「overlay 没有、属于上游底座（vendor 产物）」的文件
 * 一律保留。这样 apps/web 始终是「上游底座 + overlay 覆盖层」
 * 的可运行整体，且对 overlay 内容的拷贝是幂等的（跑两次无 diff）。
 *
 * 为什么是「合并式」而不是「清空重建」：apps/web 里有大量非 overlay 文件是上游
 * NavSphere 底座（next/react/字体/css…），它们本就是 vendor 进来的、不进 overlay，
 * 也不能由 overlay 派生；它们只能由 Docker / vendor-web 重新拉底座得到。把它们删掉会让
 * apps/web 变成不可运行的空壳。合并式拷贝只动「overlay 该管的那部分」，闸门只校验这部分，
 * 因此能修复显式发起的漂移，又不破坏本地可运行性，且对 overlay 内容严格 byte-identical。
 *
 * 例外——显式陈旧文件删除（2026-11-30，W3-02/W3-03/W3-04）：只增量拷贝
 * 意味着 overlay 删掉的文件会永远残留在 web 里（W3 扫描实测：8 条路由 +
 * 5 个死文件只在本地镜像存在，管理端点一下即 404）。因此拷贝完成后按
 * STALE_MIRROR_FILES 删一批**逐项核实过 0 引用的旧残留**。删除是白名单
 * 式（只删清单里的路径），且有两道保险：① 清单里的路径若在 overlay 里
 * 出现（即 overlay 又收编了它），跳过不删；② 清单外的 web 文件一律保留，
 * 上游底座文件不受影响。新增陈旧路径时先全仓 grep 确认 0 引用再登记。
 *
 * 排除规则（与 check-web-overlay / overlay-drift 一致，避免两边口径分裂）：
 *   - overlay-drift 的 isExcluded：node_modules / .next / dist / .turbo / .cache / coverage /
 *     build-log / .vendor / next-env.d.ts / UPSTREAM.md / upstream-baseline.json / 字体与 logo 等
 *   - 额外防御性排除：.git（overlay 不应含，但保险）
 * 上游衍生、不在 overlay 的文件（apps/web-overlay/upstream-baseline.json 登记的那些）天然
 * 不在 overlay 树里，不会被本脚本触及，继续由 apps/web 的原 vendor 底座保留。
 *
 * 用法：
 *   node scripts/generate-web-mirror.mjs                              # 默认：overlay -> apps/web
 *   node scripts/generate-web-mirror.mjs --source <dir> --target <dir> # 测试 / 隔离用
 */
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { walkTree, isExcluded } from "./lib/overlay-drift.mjs";

const ROOT = resolve(".");
const DEFAULT_SOURCE = join(ROOT, "apps", "web-overlay");
const DEFAULT_TARGET = join(ROOT, "apps", "web");

function parseArgs(argv) {
  let source = DEFAULT_SOURCE;
  let target = DEFAULT_TARGET;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--source") source = resolve(argv[++i]);
    else if (argv[i] === "--target") target = resolve(argv[++i]);
  }
  return { source, target };
}

/** overlay 相对路径是否跳过（不进镜像）。在 isExcluded 之上加 .git 防御。 */
function isMirrorExcluded(rel) {
  const norm = rel.replaceAll("\\", "/");
  if (norm === ".git" || norm.startsWith(".git/")) return true;
  return isExcluded(norm);
}


function defaultSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 已核实为陈旧残留的镜像文件（相对 apps/web 的路径）。删除条件（逐项已核实）：
 *  - W3-02：`src/app/admin/resources/download/page.tsx`——管理端菜单曾链向它，
 *    但路由不在 overlay；未跟踪、0 引用（admin-nav.test.ts 的上游白名单同步移除）。
 *  - W3-03：`/api/site-config` 三件套——路由返回写死 NavSphere 默认配置、永不
 *    读库；唯一调用链 site-provider → dynamic-metadata 全仓 0 使用。
 *  - W3-04：`src/app/middleware.ts`——位置错误的死中间件（Next 16 不加载该位置），
 *    真守卫在 src/proxy.ts（与 vendor-web 已修剪的 src/middleware.ts 是两个文件）。
 *  - W3-05：`src/hooks/useNavigationItems.ts` 与导航旧图标组件两件套——全仓 0 引用，
 *    已被 IconSelector 取代（扫描底稿 W3-05，与本轮 W3-02 漂移清理一并处理）。
 * 不在清单里：`src/app/auth/error/page.tsx`——0 引用但属 NextAuth 约定路由，
 * 可能是上游原样页，删前须先核对 vendor tarball，本轮不删。
 * 清单维护：新增路径前先全仓 grep 确认 0 引用；overlay 若收编了某路径，
 * pruneStaleMirrorFiles 的 overlay 存在检查会自动跳过（并应顺手从清单移除）。
 */
export const STALE_MIRROR_FILES = [
  "src/app/admin/resources/download/page.tsx",
  "src/app/api/site-config/route.ts",
  "src/components/site-provider.tsx",
  "src/components/dynamic-metadata.tsx",
  "src/app/middleware.ts",
  "src/hooks/useNavigationItems.ts",
  "src/app/admin/navigation/components/IconPicker.tsx",
  "src/app/admin/navigation/components/IconUploader.tsx",
];

/**
 * 删掉目标目录里 STALE_MIRROR_FILES 命中的文件，并清理因此变空的父目录
 * （只向上清理到 target 根，不动非空目录与 target 本身）。
 * 保险：清单路径若在 source（overlay）里存在，说明 overlay 又收编了它，
 * 跳过不删。返回实际删除的文件数。
 */
export function pruneStaleMirrorFiles({ source, target }) {
  let deleted = 0;
  for (const rel of STALE_MIRROR_FILES) {
    const from = join(source, rel);
    if (statSync(from, { throwIfNoEntry: false })?.isFile()) continue;
    const to = join(target, rel);
    if (!statSync(to, { throwIfNoEntry: false })?.isFile()) continue;
    rmSync(to, { force: true });
    deleted++;
    // 删空父目录：只删空目录，遇到非空即停；不越过 target 根。
    let dir = dirname(to);
    while (dir !== target && dir.startsWith(target)) {
      try {
        if (readdirSync(dir).length > 0) break;
        rmdirSync(dir);
      } catch {
        break;
      }
      dir = dirname(dir);
    }
  }
  return deleted;
}

/**
 * 从 source（默认 apps/web-overlay）合并式生成 target（默认 apps/web）。
 *
 * 逐文件把 overlay 的非排除文件覆盖进 web；拷贝完成后删 STALE_MIRROR_FILES
 * 命中的陈旧残留（白名单式，见上；清单外的 web 文件一律保留，上游底座不受影响）。
 * 幂等：第二次运行对第一次的结果不产生任何内容差异，**也不产生任何 mtime 变化**
 * （内容一致的文件直接跳过不写）。
 * 写入带重试（Windows Defender / OneDrive filter 偶发以 errno 0 打断 copyFileSync）。
 *
 * @param {{source?: string, target?: string, deadlineMs?: number}} [opts]
 * @returns {{copied: number, unchanged: number, skipped: number, deleted: number, errors: string[]}}
 */
export function generateMirror({ source = DEFAULT_SOURCE, target = DEFAULT_TARGET, deadlineMs = 20_000 } = {}) {
  if (!statSync(source, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("overlay 源目录不存在: " + source);
  }
  const rels = walkTree(source, { exclude: isMirrorExcluded });
  let copied = 0;
  let unchanged = 0;
  const errors = [];
  for (const rel of rels) {
    const from = join(source, rel);
    const to = join(target, rel);
    // walkTree 里标为目录的项不应出现，但保险起见跳过非文件
    if (!statSync(from, { throwIfNoEntry: false })?.isFile()) continue;
    // 内容完全一致时**不写**目标文件，保住它的 mtime。
    // 2026-11-09 事故：无条件 copyFileSync 会把 1000+ 个未改动文件的 mtime 全部刷新，
    // Next 的文件监听据此判定 next.config.js「已变更」→ 重启 → 重启时批量删 .next
    // → 被本机 safe-delete 保护拦下（BULK_CONFIRM_REQUIRED）→ dev server 进程退出。
    // 内容级跳过既保住「幂等」的本意，也不给下游制造假变更信号。
    if (isSameContent(from, to)) {
      unchanged++;
      continue;
    }
    try {
      mkdirSync(dirname(to), { recursive: true });
      copyWithRetry(from, to, deadlineMs);
      copied++;
    } catch (e) {
      errors.push(rel + ": " + (e instanceof Error ? e.message : String(e)));
    }
  }
  const deleted = pruneStaleMirrorFiles({ source, target });
  return { copied, unchanged, skipped: rels.length - copied, deleted, errors };
}

/** 目标存在、大小相同且字节一致时返回 true（不写文件，也不改 mtime）。 */
function isSameContent(from, to) {
  const target = statSync(to, { throwIfNoEntry: false });
  if (!target?.isFile()) return false;
  if (statSync(from).size !== target.size) return false;
  try {
    return Buffer.compare(readFileSync(from), readFileSync(to)) === 0;
  } catch {
    // 读失败就退回「有差异」，让下面的写入流程带上重试兜底
    return false;
  }
}

/** 单文件覆盖写，遇瞬时写入失败重试（兜底：删目标再 cp）。 */
function copyWithRetry(from, to, deadlineMs) {
  const deadline = Date.now() + deadlineMs;
  let attempt = 0;
  for (;;) {
    try {
      copyFileSync(from, to);
      return;
    } catch (e) {
      attempt++;
      const fallbackOk = (() => {
        try {
          rmSync(to, { force: true, recursive: true });
          copyFileSync(from, to);
          return true;
        } catch {
          return false;
        }
      })();
      if (fallbackOk) return;
      if (Date.now() >= deadline) throw e;
      defaultSleep(Math.min(2000, 200 * attempt));
    }
  }
}

// 直接 `node scripts/generate-web-mirror.mjs` 运行时执行；被测试 import 时不触发。
const isMain = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { source, target } = parseArgs(process.argv.slice(2));
  console.log(`[mirror:web] 生成镜像：${relative(ROOT, source)} -> ${relative(ROOT, target)}`);
  const { copied, unchanged, deleted, errors } = generateMirror({ source, target });
  if (errors.length > 0) {
    for (const e of errors) console.error("[mirror:web] 写入失败: " + e);
    console.error(`[mirror:web] 失败：${errors.length} 个文件写入出错`);
    process.exit(1);
  }
  // 明确区分「写入了多少」与「因内容一致跳过多少」：
  // 只报 copied 会让人以为镜像什么都没做，也无从判断 mtime 是否被无谓刷新。
  console.log(
    `[mirror:web] OK：写入 ${copied} 个文件，跳过 ${unchanged} 个未变更文件` +
      `，删除 ${deleted} 个陈旧残留文件` +
      `（overlay -> web 合并式镜像，内容与 mtime 双幂等）`,
  );
  process.exit(0);
}
