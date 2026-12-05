import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * D4 守卫：显式浅色类（bg-white / text-black）在暗色下的漏网清零（2026-12-05）。
 *
 * 背景：`bg-white` 这类显式浅色类在 `.dark` 下不会被语义 token 覆盖，是
 * 「暗色不干净」的可见来源。但**不是每一处都该补 `dark:`**——纯白本身在若干
 * 场景是设计意图（视频封面上的白色播放按钮、开关滑块的白色轴心、品牌图标
 * 的白色兜底底衬），强行加深色变体会把控件画坏。
 *
 * 因此本守卫用「显式白名单 + 逐条理由」而非通配放行：
 *   1. 白名单外出现未配对行 → 红（新增裸浅色类必须要么补 dark:，要么进白名单并写理由）；
 *   2. 白名单里的行如果已经被补上 dark: 或已消失 → 红（防止白名单变成僵尸条目，
 *      这也符合本仓「只允许减少」的棘轮纪律）。
 *
 * 口径说明（与 W 台账一致）：按 **git grep 行数** 统计，同一行里 `bg-white` 与
 * `text-black` 只计 1 行。基线实测 components 72 行 / app 12 行，其中未配对 26 + 8。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
// 测试执行面是 apps/web/test（vendor 镜像）；事实源是 apps/web-overlay。
// 与 a11y-token-contrast.test.ts 同款解析：只认 /web-overlay/ 路径，避免读到镜像副本。
function overlayRoot(): string {
  const candidates = [
    resolve(HERE, ".."),                     // 在 overlay/test 下跑
    resolve(HERE, "..", ".."),               // 在 web/test 下跑 → apps/
    resolve(HERE, "..", "..", "web-overlay"), // 兜底
  ];
  const hit = candidates.find((p) => {
    const s = p.replace(/\\/g, "/");
    // 末段也要认（candidate 自身可能就是 .../web-overlay，末尾没有斜杠）
    return (s.includes("/web-overlay/") || s.endsWith("/web-overlay")) && existsSync(p);
  });
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}
const ROOT = overlayRoot();

/** 递归收集 .tsx/.ts 源码（跳过 registry 上游副本）。 */
function collect(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = resolve(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === ".next") continue;
      collect(p, out);
    } else if (/\.(tsx|ts)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

/** 显式浅色类命中行（含未配对判定）。 */
function explicitLightRows() {
  const files = [...collect(resolve(ROOT, "src/components")), ...collect(resolve(ROOT, "src/app"))];
  const rows: { file: string; line: number; text: string; paired: boolean }[] = [];
  for (const abs of files) {
    const rel = relative(ROOT, abs).replace(/\\/g, "/");
    if (rel.includes("/registry/")) continue;
    const lines = readFileSync(abs, "utf8").split(/\r?\n/);
    lines.forEach((text, i) => {
      if (!/bg-white|text-black/.test(text)) return;
      // 注释行不算（守卫只钉真实 class 用法）
      const trimmed = text.trim();
      if (trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("/*")) return;
      const paired = /dark:(bg|text)-/.test(text);
      rows.push({ file: rel, line: i + 1, text: trimmed, paired });
    });
  }
  return rows;
}

/**
 * 有意保留清单：file → { 理由 }。
 * 每条都必须能说清「为什么白色是正确的」，不许写「已知问题」「暂不处理」。
 */
const INTENTIONAL_WHITE: Record<string, string> = {
  // 深色画布上的半透明白控件：所在容器本身就是深色/图片，白是前景层不是底色
  "src/components/drama-category-banner.tsx":
    "短剧 banner 是深色画布，bg-white/10 是叠加层高光而非底色；同为深色画布的 border-white/text-zinc-100 已固定前景",
  "src/components/home-drama-cinema.tsx":
    "短剧影院深色画布，bg-white/5 inline 卡片与翻页按钮是叠加层；深色下叠加仍成立",
  "src/components/video-bilibili-hd-player.tsx":
    "播放器控制条本就是深色画布（白字白框），bg-white/10 是悬浮按钮底衬",
  "src/components/video-mini-player.tsx": "迷你播放器圆形控件叠在视频画面上，白/20 是高光不是底色",
  "src/components/video-telestrator-canvas.tsx": "标注画布工具栏叠在视频帧上，选中态用白/20 提亮",
  "src/components/home-diy-outline-dialog.tsx": "大纲弹窗内的选中态叠在深色遮罩上",
  "src/components/watchlist-add-button.tsx": "追剧按钮的深色态叠层（同处已带 dark: 分支）",
  // 纯白不透明但有语义：替身不能换色
  "src/components/video-embed-facade.tsx":
    "视频封面上的白色圆形播放按钮：白圆+深色三角是通用的播放器语义，加深色变体会在深封面下消失",
  "src/components/home-quick-dock.tsx":
    "18px 品牌图标兜底白底（行内注释已写明）：Gemini/Kimi 等深色透明品牌标需要白底才可见",
  // 图片上的浮层控件
  "src/app/admin/resources/page.tsx":
    "资源缩略图上的选择框与预览按钮叠在图片上，白/80 与白/10 是图片上的浮层，不依赖页面底色",
  "src/app/admin/videos/[id]/items/page.tsx": "视频缩略图上叠黑色遮罩，白圆是播放标记",
  // 组件自带明暗双主题映射
  "src/components/reader/site-archive-reader-modal.tsx":
    "阅读器自带 light:/sepia:/dark: 三主题映射，此处 bg-white 是主题表里的 light 档取值",
  "src/components/site-favicon.tsx": "图标兜底底色的 light 档取值（与 dark 档成对定义）",
  // 开关滑块轴心：白色是物理模型的一部分，轨道底色（bg-primary / bg-muted）才是随主题变的
  "src/app/me/me-view.tsx":
    "设置项开关的滑块轴心：轨道用 bg-primary/bg-muted 随主题变化，轴心保持纯白才能与任一轨道色形成 ≥3:1 的控件边界对比（WCAG 1.4.11），改深色反而与 bg-muted 轨道融为一体",
};

describe("D4 显式浅色类在暗色下的漏网清零（白名单机制化）", () => {
  const rows = explicitLightRows();

  it("基线口径核对：components + app 的 bg-white/text-black 命中行数与台账一致", () => {
    // 实测基线：components 72 行 / app 12 行（git grep 行数口径，合并 bg-white|text-black）
    const comp = rows.filter((r) => r.file.startsWith("src/components/")).length;
    const app = rows.filter((r) => r.file.startsWith("src/app/")).length;
    expect(comp, "components 下显式浅色类命中行数（台账基线 72）").toBe(72);
    expect(app, "app 下显式浅色类命中行数（台账基线 12）").toBe(12);
  });

  it("白名单外的未配对行必须为 0（新增裸浅色类要么补 dark:，要么进白名单写理由）", () => {
    const violations = rows
      .filter((r) => !r.paired)
      .filter((r) => !(r.file in INTENTIONAL_WHITE));
    const detail = violations
      .map((v) => `${v.file}:${v.line}  ${v.text.slice(0, 120)}`)
      .join("\n");
    expect(
      violations.length,
      "以下显式浅色类没有 dark: 配对且不在白名单：\n" + detail,
    ).toBe(0);
  });

  it("白名单无僵尸条目：每个条目都在源码里真实存在且有未配对命中", () => {
    const unpairedFiles = new Set(rows.filter((r) => !r.paired).map((r) => r.file));
    const zombies = Object.keys(INTENTIONAL_WHITE).filter((f) => !unpairedFiles.has(f));
    expect(
      zombies.length,
      "以下白名单条目已不再有未配对命中（已修复或文件已删），必须从清单移除：\n" + zombies.join("\n"),
    ).toBe(0);
  });

  it("白名单每条理由都写清了「为什么白色是正确的」，不是占位语", () => {
    const lazy = Object.entries(INTENTIONAL_WHITE).filter(([, why]) => {
      if (!why || why.length < 12) return true;
      return /已知问题|暂不处理|待修|TODO|临时/.test(why);
    });
    expect(lazy.map(([f]) => f), "白名单理由为空/过短/占位语").toEqual([]);
  });
});
