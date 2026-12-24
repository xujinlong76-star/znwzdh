/**
 * href 协议闸（2026-12-14 安全残留 A3 F1 + diy-presets 同类绕过）：
 * - diy-presets 的 SAFE_HREF_RE/SAFE_WALLPAPER_RE 此前放行 "/\evil.com"
 *   与 "//evil.com"（浏览器解析成站外），且不拦控制字符与 userinfo；
 *   现与 core sanitize（#653）/ safe-url safeHref 同口径。
 * - 小猫挂件 addCards 此前 a.href = s.url 无协议校验，javascript: 可点执行；
 *   未压缩版与 min 版同批加闸（#538 合入删未压缩版后 min 版闸仍在）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isSafeSiteHref, isSafeWallpaperUrl } from "../src/lib/modular/diy-presets";

const HERE = dirname(fileURLToPath(import.meta.url));

function readOverlay(rel: string): string {
  for (const cand of [resolve(HERE, "..", rel), resolve(HERE, "../../web-overlay", rel)]) {
    if (existsSync(cand)) return readFileSync(cand, "utf8");
  }
  throw new Error("找不到 overlay 文件: " + rel);
}

describe("diy-presets href/wallpaper 闸", () => {
  const safe = ["/admin?x=1#top", "#top", "./docs", "../docs", "https://navhub.example/a", "http://navhub.example/a"];
  const unsafe = [
    "//evil.example/path",
    "/\\evil.example/path",
    "/\t/evil.example/path",
    "/\n/evil.example/path",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "https://navhub.example@evil.example",
    "https://navhub.example:pw@evil.example/p",
    "\u0001https://navhub.example/a",
  ];
  it("isSafeSiteHref 放行站内/锚点/相对/http(s)", () => {
    for (const u of safe) expect(isSafeSiteHref(u), u).toBe(true);
  });
  it("isSafeSiteHref 拒绝协议相对/反斜杠/控制字符/userinfo/伪协议", () => {
    for (const u of unsafe) expect(isSafeSiteHref(u), u).toBe(false);
  });
  it("isSafeWallpaperUrl 同口径（data:image 仍放行）", () => {
    expect(isSafeWallpaperUrl("/bg.png")).toBe(true);
    expect(isSafeWallpaperUrl("https://cdn.example/bg.png")).toBe(true);
    expect(isSafeWallpaperUrl("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
    for (const u of ["//evil.example/bg.png", "/\\evil.example/bg.png", "/\t/evil.example/bg.png", "https://navhub.example@evil.example/bg.png"]) {
      expect(isSafeWallpaperUrl(u), u).toBe(false);
    }
  });
});

describe("小猫挂件 href 协议闸", () => {
  it("出货 min 版走 safeCardUrl，不再裸赋值 s.url（未压缩版已于 #538 删除）", () => {
    const src = readOverlay("public/xiaomaomao/xiaomaomao.min.js");
    expect(src).toContain("a.href=safeCardUrl(s.url)");
    expect(src).not.toContain("a.href=s.url");
  });
  it("min 版 safeCardUrl 同闸（http(s)/站内单斜杠放行，其余降级 #）", () => {
    const src = readOverlay("public/xiaomaomao/xiaomaomao.min.js");
    expect(src).toContain("function safeCardUrl(url)");
    expect(src).toContain('return"#"}');
  });
});
