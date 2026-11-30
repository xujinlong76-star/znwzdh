/**
 * `/import` Step 2 体检纯函数（2026-11-30 commit 2）。
 *
 * 核心是隐私门：`splitProbeTargets` 必须保证私密 URL 永远不进发往服务端的
 * 列表——内网/凭证/后台/协作文档/非标准端口/非网页协议，9 类全拦。
 * 体检结果按指纹挂（StagingItem 的 id 按位置生成会漂移，指纹不漂移）。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IMPORT_HEALTH_PROBE_CHUNK_SIZE,
  applyImportHealthResults,
  splitProbeTargets,
  summarizeImportHealth,
} from "../src/lib/import-health-probe";
import { fingerprintUrl, type ImportBookmarkHealth } from "../src/lib/import-workbench";
import type { ImportHealthProbeResponse } from "../src/lib/rest-contracts.generated";

const CHECKED = 1_792_581_464_978;

function apiResult(
  url: string,
  state: ImportHealthProbeResponse["results"][number]["state"],
  extra: Partial<ImportHealthProbeResponse["results"][number]> = {},
): ImportHealthProbeResponse["results"][number] {
  return {
    id: "bm-0",
    url,
    state,
    httpStatus: 200,
    latencyMs: 120,
    checkedAt: CHECKED,
    reason: "",
    ...extra,
  };
}

describe("体检外发前分流（隐私门第一道）", () => {
  it("私密 URL 一个都不进 probe 列表，本地标「未检·私密」并点名原因", () => {
    const items = [
      { id: "bm-0", url: "https://example.com/" },
      { id: "bm-1", url: "http://192.168.1.10:8080/admin?token=xxx" },
      { id: "bm-2", url: "https://docs.google.com/document/d/xyz" },
      { id: "bm-3", url: "https://example.com/?token=abc" },
      { id: "bm-4", url: "http://localhost:3000/" },
      { id: "bm-5", url: "https://user:pass@example.com/" },
      { id: "bm-6", url: "https://example.com:8443/" },
      { id: "bm-7", url: "https://example.com/admin/" },
    ];
    const { probe, privateByFingerprint, privateCount } = splitProbeTargets(items);
    expect(probe).toEqual([{ id: "bm-0", url: "https://example.com/" }]);
    // 发往服务端的请求体里绝不能出现任何一条私密 URL（哪怕只是当 id/标题）
    expect(JSON.stringify(probe)).not.toContain("192.168");
    expect(JSON.stringify(probe)).not.toContain("token");
    expect(JSON.stringify(probe)).not.toContain("localhost");
    expect(JSON.stringify(probe)).not.toContain("docs.google.com");
    expect(privateCount).toBe(7);
    expect(privateByFingerprint.size).toBe(7);
    for (const health of privateByFingerprint.values()) {
      expect(health.state).toBe("unchecked");
      expect(health.checkedAt).toBeNull();
      expect(health.reason).toContain("未检·私密");
    }
    expect(privateByFingerprint.get(fingerprintUrl("http://192.168.1.10:8080/admin?token=xxx"))?.reason).toContain(
      "内网 / 本地地址",
    );
  });

  it("公开 URL 全放行；同一指纹只探一次（保留首次出现的 id）", () => {
    const { probe, privateCount } = splitProbeTargets([
      { id: "bm-0", url: "https://example.com/?utm_source=x" },
      { id: "bm-1", url: "https://example.com/" },
      { id: "bm-2", url: "https://www.example.com/" },
      { id: "bm-3", url: "https://other.example/" },
    ]);
    // 前三条同一指纹（utm 剥离 + www 抹掉），只留第一条
    expect(probe).toEqual([
      { id: "bm-0", url: "https://example.com/?utm_source=x" },
      { id: "bm-3", url: "https://other.example/" },
    ]);
    expect(privateCount).toBe(0);
  });

  it("空 URL 丢弃，不进 probe 也不计私密", () => {
    const { probe, privateCount } = splitProbeTargets([
      { id: "bm-0", url: "   " },
      { id: "bm-1", url: "https://example.com/" },
    ]);
    expect(probe).toEqual([{ id: "bm-1", url: "https://example.com/" }]);
    expect(privateCount).toBe(0);
  });

  it("单批上限与服务端一致（30 条）", () => {
    expect(IMPORT_HEALTH_PROBE_CHUNK_SIZE).toBe(30);
  });
});

describe("体检结果按指纹合并", () => {
  it("服务端结果按指纹挂进表，覆盖旧值、不丢未覆盖的条目", () => {
    const prev: Record<string, ImportBookmarkHealth> = {
      [fingerprintUrl("https://old.example/")]: {
        state: "unchecked",
        httpStatus: null,
        latencyMs: null,
        checkedAt: null,
        reason: "未检·私密：内网 / 本地地址",
      },
    };
    const next = applyImportHealthResults(prev, [
      apiResult("https://ok.example/", "accessible", { httpStatus: 200, latencyMs: 87 }),
      apiResult("https://gone.example/", "dead", { httpStatus: 404, reason: "HTTP 404：页面不存在或已下线" }),
    ]);
    expect(next[fingerprintUrl("https://ok.example/")]).toEqual({
      state: "accessible",
      httpStatus: 200,
      latencyMs: 87,
      checkedAt: CHECKED,
      reason: "",
    });
    expect(next[fingerprintUrl("https://gone.example/")]?.state).toBe("dead");
    // 旧的私密未检条目还在（本批没覆盖它）
    expect(next[fingerprintUrl("https://old.example/")]?.reason).toContain("未检·私密");
    // 再探一次覆盖旧值
    const again = applyImportHealthResults(next, [
      apiResult("https://gone.example/", "accessible", { httpStatus: 200, latencyMs: 200 }),
    ]);
    expect(again[fingerprintUrl("https://gone.example/")]?.state).toBe("accessible");
  });
});

describe("体检汇总分档", () => {  it("死链/疑似/慢/反爬/未检/可访问六档计数；没有 health 的条目按未检计", () => {
    const items = [
      { url: "https://dead.example/" },
      { url: "https://suspect.example/" },
      { url: "https://slow.example/" },
      { url: "https://bot.example/" },
      { url: "https://private.example/" },
      { url: "https://ok.example/" },
      { url: "https://never-checked.example/" },
    ];
    const health: Record<string, ImportBookmarkHealth> = {
      [fingerprintUrl("https://dead.example/")]: { state: "dead", httpStatus: 404, latencyMs: 90, checkedAt: CHECKED, reason: "HTTP 404" },
      [fingerprintUrl("https://suspect.example/")]: { state: "suspect-parked", httpStatus: 200, latencyMs: 300, checkedAt: CHECKED, reason: "疑似停放页" },
      [fingerprintUrl("https://slow.example/")]: { state: "accessible", httpStatus: 200, latencyMs: 4200, checkedAt: CHECKED, reason: "" },
      [fingerprintUrl("https://bot.example/")]: { state: "suspect-bot", httpStatus: 403, latencyMs: 200, checkedAt: CHECKED, reason: "HTTP 403" },
      [fingerprintUrl("https://private.example/")]: { state: "unchecked", httpStatus: null, latencyMs: null, checkedAt: null, reason: "未检·私密：内网 / 本地地址" },
      [fingerprintUrl("https://ok.example/")]: { state: "accessible", httpStatus: 200, latencyMs: 120, checkedAt: CHECKED, reason: "" },
    };
    const summary = summarizeImportHealth(items, health);
    expect(summary.total).toBe(7);
    expect(summary.checked).toBe(5);
    expect(summary.counts).toEqual({ dead: 1, suspect: 1, slow: 1, bot: 1, unchecked: 2, ok: 1 });
  });
});

describe("接线守卫：体检 handler 先分流、再外发（源码级）", () => {
  const HERE = dirname(fileURLToPath(import.meta.url));

  function overlayFile(rel: string): string {
    const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
    const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
    if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
    return readFileSync(hit, "utf8");
  }

  it("bookmark-importer 的体检外发必经 splitProbeTargets，且请求体只装分流后的 chunk", () => {
    const src = overlayFile("src/components/bookmark-importer.tsx");
    // 分流调用在 fetch 之前：splitProbeTargets 的结果才进请求体
    const splitAt = src.indexOf("splitProbeTargets(items.map");
    // 注意：IMPORT_HEALTH_PROBE_ENDPOINT 的 import 行在文件顶部，
    // 这里要锚定真正的 fetch 调用位置
    const fetchAt = src.indexOf("fetch(IMPORT_HEALTH_PROBE_ENDPOINT");
    expect(splitAt).toBeGreaterThan(-1);
    expect(fetchAt).toBeGreaterThan(splitAt);
    expect(src).toContain("body: JSON.stringify({ items: chunk })");
    // 私密跳过先本地标注（不出端），不依赖服务端第二道门
    expect(src).toContain("privateByFingerprint");
    expect(src).toContain("未检·私密");
    // Step 2 才有体检按钮；行内徽标与分档汇总复用 site-health 的分档口径
    expect(src).toContain("体检链接健康");
    expect(src).toContain("importHealthBucket(");
    expect(src).toContain("IMPORT_HEALTH_BUCKET_META");
  });
});
