/**
 * 第 36 轮采集修复守卫：水合文本一致性 + merge 无绑定无操作。
 *
 * 背景：William 在 /admin/videos 看到 React #418（水合文本不一致）。
 * 本地同构建多环境（dev/prod、UTC 与 Asia/Shanghai 浏览器时区）均未
 * 复现，部署构建（PR620 基线）与本分支的差异在根布局手写 <head>
 * （本分支 373fd6c18 已移除，PPR 槽位冲突的文档化诱因）。本守卫锁住
 * 另一类可消除的水合风险：管理台渲染路径里裸 toLocaleString() /
 * toLocaleDateString()（无 locale 参数）——服务端 Node 默认 locale
 * 与浏览器 zh-CN 产出不同文本，一旦进入 SSR 初始渲染即 #418；
 * 且管理员在不同时区看到的时间口径不一致。统一显式 zh-CN +
 * Asia/Shanghai（与站内既有口径一致）。
 *
 * merge：无匿名绑定 cookie 的浏览器（直接登录的新浏览器）旧口径
 * 每页打 /api/me/merge 并吃 401（控制台红字 + 永不完成）。无绑定
 * cookie 意味着从未以匿名身份写过服务端数据，合并应为成功无操作；
 * cookie 与 localStorage 不一致时以带 MAC 的 cookie 身份为准。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && statSync(p, { throwIfNoEntry: false }));
  if (!hit) throw new Error("无法定位 web-overlay 根目录");
  return hit;
}

const ROOT = overlayRoot();
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function listTsx(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) listTsx(p, acc);
    else if (p.endsWith(".tsx")) acc.push(p);
  }
  return acc;
}

describe("第36轮 水合一致性：管理台日期文本显式 locale 与时区", () => {
  it("app/admin 与 components/admin 无裸 toLocale*() 调用", () => {
    const violations: string[] = [];
    for (const base of ["src/app/admin", "src/components/admin"]) {
      for (const abs of listTsx(join(ROOT, base))) {
        const rel = abs.slice(ROOT.length + 1).replace(/\\/g, "/");
        const text = readFileSync(abs, "utf8");
        for (const m of text.matchAll(/\.toLocale(?:String|DateString|TimeString)\(\)/g)) {
          const line = text.slice(0, m.index).split("\n").length;
          violations.push(`${rel}:${line}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("视频巡检与替换历史时间走 zh-CN + Asia/Shanghai", () => {
    // 时间格式化已收口到共享 date-format（zh-CN + Asia/Shanghai），两处都走它
    expect(src("src/lib/date-format.ts")).toContain("timeZone: 'Asia/Shanghai'");
    expect(src("src/app/admin/videos/components/HealthSweepPanel.tsx")).toContain(
      "formatZhDate(ts)",
    );
    expect(src("src/app/admin/videos/components/ReplacementHistoryDialog.tsx")).toContain(
      "formatZhDate(record.timestamp)",
    );
  });
});

describe("第36轮 merge：无匿名绑定按成功无操作", () => {
  const route = src("src/app/api/me/[[...path]]/route.ts");

  it("缺绑定 cookie 返回 200 no_anon_binding，不再 401", () => {
    expect(route).toContain("no_anon_binding");
    expect(route).not.toContain("缺少匿名身份绑定，请先在当前浏览器生成匿名数据后再合并");
  });

  it("cookie 与 body 不一致时以 cookie 绑定身份合并（改写 body）", () => {
    expect(route).toContain("mergeAnonId");
    expect(route).toContain("anonId: mergeAnonId");
  });

  it("MAC 校验失败仍 401（所有权证明不放松）", () => {
    expect(route).toContain("匿名身份绑定校验失败，已拒绝合并");
  });

  it("客户端 merge 吃 401 时记跳过标记，不再每页重试", () => {
    const sync = src("src/components/user-center/session-sync.tsx");
    expect(sync).toContain("merge.status === 401");
  });
});
