/**
 * normalizeErrorBody / buildCompatErrorBody 单元测试（2026-12-03 P1-1）。
 *
 * 运行时守卫（error-envelope-guard.test.ts）枚举真实出口；这里钉纯函数的
 * 补齐规则细节：四种存量形状逐一归一化、已有值不被改写（加法兼容）、
 * 机器码形态的 error 不冒充人话、归一化幂等。
 */
import { describe, expect, it } from "vitest";
import {
  buildCompatErrorBody,
  buildErrorEnvelope,
  defaultMessageForStatus,
  isCodeLikeError,
  normalizeErrorBody,
} from "../src/error-envelope.ts";

const RID = "req-test-1";

describe("isCodeLikeError", () => {
  it("机器码形态：纯 ASCII 标识符", () => {
    expect(isCodeLikeError("bad_request")).toBe(true);
    expect(isCodeLikeError("INVALID_REQUEST")).toBe(true);
    expect(isCodeLikeError("client_closed")).toBe(true);
    expect(isCodeLikeError("config")).toBe(true);
  });

  it("人话不是机器码形态", () => {
    expect(isCodeLikeError("参数无效")).toBe(false);
    expect(isCodeLikeError("缺少 userId 或 anonId")).toBe(false);
    expect(isCodeLikeError("token 无效或已过期")).toBe(false);
    expect(isCodeLikeError("")).toBe(false);
    expect(isCodeLikeError(undefined)).toBe(false);
    expect(isCodeLikeError(404)).toBe(false);
  });
});

describe("normalizeErrorBody", () => {
  it("裸 {error:人话}（鉴权 hook 旧形状）补齐全部契约字段，error 值不变", () => {
    const out = normalizeErrorBody({ error: "token 无效或已过期" }, 401, RID);
    expect(out).toMatchObject({
      ok: false,
      error: "token 无效或已过期",
      code: "UNAUTHORIZED",
      message: "token 无效或已过期",
      requestId: RID,
      retryable: false,
    });
  });

  it("{ok:false,error:人话}（inline 变体）补 code/message/requestId", () => {
    const out = normalizeErrorBody({ ok: false, error: "缺少查询词" }, 400, RID);
    expect(out.code).toBe("BAD_REQUEST");
    expect(out.message).toBe("缺少查询词");
    expect(out.requestId).toBe(RID);
  });

  it("机器码形态 error（plugin-audit 变体）不冒充人话，message 取既有值", () => {
    const out = normalizeErrorBody({ ok: false, error: "bad_request", message: "缺少 slugs" }, 400, RID);
    expect(out.error).toBe("bad_request"); // 兼容字段原样保留
    expect(out.message).toBe("缺少 slugs");
    expect(out.code).toBe("BAD_REQUEST");
  });

  it("机器码形态 error 且无 message 时，message 取状态码默认人话", () => {
    const out = normalizeErrorBody({ error: "INVALID_REQUEST" }, 400, RID);
    expect(out.message).toBe(defaultMessageForStatus(400));
    expect(out.error).toBe("INVALID_REQUEST");
  });

  it("已有 code/message/requestId 一律保留（加法兼容不改值）", () => {
    const out = normalizeErrorBody(
      { ok: false, error: "请求已取消", code: "client_closed", message: "已取消", requestId: "keep-me", retryable: true },
      499,
      RID,
    );
    expect(out.code).toBe("client_closed");
    expect(out.message).toBe("已取消");
    expect(out.requestId).toBe("keep-me");
    expect(out.retryable).toBe(true);
  });

  it("detail 别名补齐 details，detail 本身保留", () => {
    const issues = [{ path: ["email"], message: "bad" }];
    const out = normalizeErrorBody({ error: "参数无效", detail: issues }, 400, RID);
    expect(out.detail).toBe(issues);
    expect(out.details).toBe(issues);
  });

  it("error 缺席时以 message 补齐兼容字段", () => {
    const out = normalizeErrorBody({ ok: false, reason: "embedding 未启用" }, 503, RID);
    expect(out.message).toBe(defaultMessageForStatus(503));
    expect(out.error).toBe(out.message);
    expect(out.reason).toBe("embedding 未启用"); // 领域字段不丢
    expect(out.retryable).toBe(true);
  });

  it("标准包络输入幂等：归一化不改变任何字段", () => {
    const envelope = buildErrorEnvelope({ status: 404, message: "类目不存在", requestId: RID, retryable: false });
    const out = normalizeErrorBody({ ...envelope }, 404, "other-rid");
    expect(out).toEqual(envelope);
  });

  it("不修改入参对象（返回副本）", () => {
    const input = { error: "参数无效" };
    normalizeErrorBody(input, 400, RID);
    expect(input).toEqual({ error: "参数无效" });
  });

  it("retryable 按状态码推导：429/5xx 为 true，4xx 为 false", () => {
    expect(normalizeErrorBody({ error: "x" }, 429, RID).retryable).toBe(true);
    expect(normalizeErrorBody({ error: "x" }, 500, RID).retryable).toBe(true);
    expect(normalizeErrorBody({ error: "x" }, 403, RID).retryable).toBe(false);
  });
});

describe("buildCompatErrorBody", () => {
  it("error 与 message 同为人话，code 按状态码，detail 双写", () => {
    const body = buildCompatErrorBody({ status: 400, message: "参数无效", requestId: RID, detail: [1] });
    expect(body).toMatchObject({
      ok: false,
      error: "参数无效",
      code: "BAD_REQUEST",
      message: "参数无效",
      requestId: RID,
      retryable: false,
    });
    expect(body.detail).toEqual([1]);
    expect(body.details).toEqual([1]);
  });

  it("无 detail 时不带 detail/details 键", () => {
    const body = buildCompatErrorBody({ status: 404, message: "资源不存在", requestId: RID });
    expect("detail" in body).toBe(false);
    expect("details" in body).toBe(false);
  });
});
