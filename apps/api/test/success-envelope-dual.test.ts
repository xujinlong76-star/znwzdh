/**
 * success:true 残留 3 处双写过渡（2026-12-14 安全残留线）：
 * 成功体现行口径是 ok:true（error-envelope.ts B2），sites 批量归类两处与
 * navsphere 资产上传一处此前只回 success:true，旧客户端可能仍读 success。
 * 过渡期双写 ok+success，success 标注废弃、下一大版本移除。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SiteAssetUploadResponse } from "@navhub/core";

describe("success 双写过渡", () => {
  it("资产上传响应契约同时要求 ok 与 success（双写）", () => {
    const body = {
      ok: true,
      success: true,
      url: "/api/site/asset/logo-0123456789.png",
      name: "logo-0123456789.png",
      bytes: 10,
      mime: "image/png",
      kind: "logo",
      sha256: "0".repeat(64),
      width: 1,
      height: 1,
    };
    expect(SiteAssetUploadResponse.parse(body)).toMatchObject({ ok: true, success: true });
    const { ok: _ok, ...withoutOk } = body;
    expect(() => SiteAssetUploadResponse.parse(withoutOk)).toThrow();
  });

  it("apps/api 路由层不再有只回 success:true 的成功体", () => {
    for (const file of ["sites.ts", "navsphere.ts"]) {
      const src = readFileSync(new URL(`../src/routes/${file}`, import.meta.url), "utf8");
      const hits = src.match(/success: true/g) ?? [];
      const dual = src.match(/ok: true, success: true|ok: true,\n\s*\/\/[^\n]*\n\s*success: true/g) ?? [];
      expect(hits.length, file).toBeGreaterThan(0);
      expect(dual.length, file).toBe(hits.length);
    }
  });
});
