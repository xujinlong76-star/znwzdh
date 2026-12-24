/**
 * 速览弹窗「反馈失效」必须是真上报（W124）。
 *
 * 改造前：按钮只往 localStorage 写一个 `navhub:reported-broken:<id>` 时间戳，
 * 却弹出「已在本机标记…」，标题写着「向平台反馈」——平台根本收不到。
 * 这里锁三件事，任何一件回退都要红：
 *   1. 真调 reportSiteIssue（source 'peek'），不再只有 localStorage 路径；
 *   2. detail < 5 字不发请求（契约 5–2000 字，本地先验拦住）；
 *   3. 提交失败时表单不收起、已填内容保留、原地显示错误。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { reportSiteIssue, SITE_REPORT_DETAIL_MIN } from "@/lib/site-report";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const SRC = readFileSync(join(overlayRoot(), "src/components/site-peek-dialog.tsx"), "utf8");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("速览弹窗失效反馈：真上报而不是本机标记", () => {
  it("弹窗真的调 reportSiteIssue，且 source 用 'peek'", () => {
    expect(SRC).toContain("reportSiteIssue(");
    expect(SRC).toContain("source: 'peek'");
    // 导入来自共享 helper，不许在本文件里手写一条 fetch 冒充接上
    expect(SRC).toContain("from '@/lib/site-report'");
  });

  it("不再声称「站内没有上报接口」，也不再只用 toast 打发", () => {
    expect(SRC).not.toContain("站内没有站点反馈上报接口");
    expect(SRC).toContain("已提交到平台");
  });

  it("localStorage 只作本机标记，不得冒充已上报平台", () => {
    expect(SRC).toContain("navhub:reported-broken:");
    // 文案必须区分：本机标记 vs 已提交平台
    expect(SRC).toContain("本机已标记");
    expect(SRC).not.toContain("已收到失效反馈");
  });

  it("detail 少于下限时本地先验拦截，一个请求都不发", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      reportSiteIssue({
        siteId: "site-1",
        kinds: ["dead-link"],
        detail: "短".repeat(SITE_REPORT_DETAIL_MIN - 1),
        source: "peek",
      }),
    ).rejects.toThrow(/请填写/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("满足契约时发一次 POST，body 带 kinds/detail/source=peek", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ ok: true, id: "r1" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const res = await reportSiteIssue({
      siteId: "site-1",
      kinds: ["dead-link", "other"],
      detail: "点开就是 404，换了网络也一样",
      source: "peek",
    });
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // vi.fn 的 calls 被推断成 []（无参签名），先经 unknown 再断言成实际入参
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/hub/sites/site-1/reports");
    expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      kinds: ["dead-link", "other"],
      detail: "点开就是 404，换了网络也一样",
      source: "peek",
    });
  });

  it("429 透传成「提交太频繁」，供表单原地显示", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 429 })));
    await expect(
      reportSiteIssue({ siteId: "site-1", kinds: ["dead-link"], detail: "打不开很久了", source: "peek" }),
    ).rejects.toThrow("提交太频繁，请稍后再试");
  });
});

describe("速览弹窗失效反馈：失败不收起表单（源码守卫）", () => {
  /** 取出 submitBrokenReport 的函数体，断言 catch 分支里没有收起表单 */
  function submitBody(): string {
    const start = SRC.indexOf("const submitBrokenReport");
    expect(start, "找不到 submitBrokenReport").toBeGreaterThan(-1);
    const end = SRC.indexOf("const handleActionSubmit", start);
    expect(end, "找不到 submitBrokenReport 的结尾").toBeGreaterThan(start);
    return SRC.slice(start, end);
  }

  it("失败分支写 reportError，不关表单、不清已填内容", () => {
    const body = submitBody();
    expect(body).toContain("setReportError(");
    // 只有成功路径才允许收起表单：catch 块内不得出现 setReportFormOpen(false) / 清空字段
    const catchIdx = body.indexOf("} catch (err) {");
    expect(catchIdx, "submitBrokenReport 里没有 catch 分支").toBeGreaterThan(-1);
    const catchBlock = body.slice(catchIdx);
    expect(catchBlock).not.toContain("setReportFormOpen(false)");
    expect(catchBlock).not.toContain("setReportDetail('')");
    expect(catchBlock).not.toContain("setReportKinds([])");
  });

  it("提交中禁用按钮并显示进行中", () => {
    const body = submitBody();
    expect(body).toContain("setReportSubmitting(true)");
    expect(body).toContain("setReportSubmitting(false)");
    expect(SRC).toContain("disabled={reportSubmitting}");
    expect(SRC).toContain("提交中…");
  });

  it("取消不发请求，只收起表单", () => {
    const start = SRC.indexOf("const cancelReport");
    expect(start).toBeGreaterThan(-1);
    const end = SRC.indexOf("const submitBrokenReport", start);
    const body = SRC.slice(start, end);
    expect(body).toContain("setReportFormOpen(false)");
    expect(body).not.toContain("reportSiteIssue");
    expect(body).not.toContain("fetch(");
  });
});

/**
 * 后台举报页的来源展示：三值来源必须有三种说法（W126）。
 *
 * 上一版是二元兜底 `item.source === 'search' ? '来自搜索纠错' : '来自站点详情页'`，
 * peek（速览弹窗）被静默算进「站点详情页」——运营看到的来源占比是错的，
 * 而这恰恰是这轮修「假反馈」要它可区分的原因。
 * 这里不 toContain 整段渲染文案（默认值碰巧相同会假绿），而是锚定映射键与值。
 */
describe("后台举报页：来源文案逐值穷尽，不再二元兜底", () => {
  const ADMIN = readFileSync(join(overlayRoot(), "src/app/admin/site-reports/page.tsx"), "utf8");

  it("SOURCE_LABEL 里有 peek 键，值为「来自速览弹窗」", () => {
    // 锚定「'peek': '来自速览弹窗'」这一对键值，键与值都不能省
    expect(ADMIN).toMatch(/peek:\s*'来自速览弹窗'/);
    expect(ADMIN).toMatch(/'site-detail':\s*'来自站点详情页'/);
    expect(ADMIN).toMatch(/\bsearch:\s*'来自搜索纠错'/);
  });

  it("映射与契约枚举绑死：satisfies Record<SiteReportSource, string>", () => {
    // 契约新增来源值时这里直接编译失败，逼着补文案，而不是被 ?? 静默吞掉
    expect(ADMIN).toContain("satisfies Record<SiteReportSource, string>");
    expect(ADMIN).toContain("import type { SiteReportSource } from '@/lib/site-report'");
  });

  it("渲染不再用 source === 'search' 的二元三元，未知来源显式暴露", () => {
    expect(ADMIN).not.toMatch(/item\.source === 'search'\s*\?/);
    expect(ADMIN).not.toMatch(/\?\s*'来自搜索纠错'\s*:\s*'来自站点详情页'/);
    // 查表后必须留一个显式未知占位：不许再兜底成某个已知来源
    expect(ADMIN).toContain("来自未知来源（");
    expect(ADMIN).toContain("(Object.hasOwn(labels, source) ? labels[source] : undefined) ??");
  });

  it("全文件只有一份来源判断（不存在第二套 if/三元）", () => {
    const occurrences = ADMIN.match(/来自搜索纠错/g) ?? [];
    // 只在映射表里出现一次
    expect(occurrences).toHaveLength(1);
    expect(ADMIN).toContain("function sourceLabel(source: string): string");
  });
});

