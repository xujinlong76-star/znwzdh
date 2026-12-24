/**
 * CRDT 409 重放与体积/钳制共享函数（P1-3 3e）。
 * 服务端路由与 Web 客户端共用这组纯函数：口径只此一处，防两端漂移。
 */
import { describe, expect, it } from "vitest";
import {
  clampCrdtOperation,
  clampCrdtTimestamp,
  CRDT_OP_PAYLOAD_MAX_BYTES,
  crdtPayloadBytes,
  planCrdtReplay,
  type CRDTOperation,
} from "../src/crdt-sync.ts";

const NOW = 1_800_000_000_000;

function op(id: string, timestamp: number, payload: unknown = { isPinned: true }): CRDTOperation {
  return { id, type: "SET_CATEGORY_PIN", entityId: "cat-1", payload, timestamp, clientId: "c1" };
}

describe("clampCrdtTimestamp", () => {
  it("未来时间戳钳到 now+5min", () => {
    expect(clampCrdtTimestamp(NOW + 365 * 24 * 3600 * 1000, NOW)).toBe(NOW + 5 * 60 * 1000);
  });

  it("过旧时间戳钳到 now−30d", () => {
    expect(clampCrdtTimestamp(NOW - 90 * 24 * 3600 * 1000, NOW)).toBe(NOW - 30 * 24 * 3600 * 1000);
  });

  it("窗口内原样保留（含边界）", () => {
    expect(clampCrdtTimestamp(NOW - 60_000, NOW)).toBe(NOW - 60_000);
    expect(clampCrdtTimestamp(NOW + 5 * 60 * 1000, NOW)).toBe(NOW + 5 * 60 * 1000);
    expect(clampCrdtTimestamp(NOW - 30 * 24 * 3600 * 1000, NOW)).toBe(NOW - 30 * 24 * 3600 * 1000);
  });

  it("非有限数回退 now（不把 NaN 带进 LWW 比较）", () => {
    expect(clampCrdtTimestamp(Number.NaN, NOW)).toBe(NOW);
    expect(clampCrdtTimestamp(Number.POSITIVE_INFINITY, NOW)).toBe(NOW);
  });
});

describe("clampCrdtOperation", () => {
  it("钳 op.timestamp 并报告 clamped，id/clientId 不变", () => {
    const r = clampCrdtOperation(op("op1", NOW + 10_000_000), NOW);
    expect(r.clamped).toBe(true);
    expect(r.op.timestamp).toBe(NOW + 5 * 60 * 1000);
    expect(r.op.id).toBe("op1");
    expect(r.op.clientId).toBe("c1");
  });

  it("视频断点 payload.updatedAt 同钳（它也是 LWW 键）", () => {
    const video = op("opv", NOW, { title: "t", updatedAt: NOW + 10_000_000 });
    video.type = "UPSERT_VIDEO_PROGRESS";
    const r = clampCrdtOperation(video, NOW);
    expect(r.clamped).toBe(true);
    expect((r.op.payload as { updatedAt: number }).updatedAt).toBe(NOW + 5 * 60 * 1000);
    expect(r.op.timestamp).toBe(NOW);
  });

  it("窗口内 op 返回原对象（引用相等，调用方可据此跳过重写）", () => {
    const original = op("op2", NOW - 1000);
    const r = clampCrdtOperation(original, NOW);
    expect(r.clamped).toBe(false);
    expect(r.op).toBe(original);
  });
});

describe("crdtPayloadBytes", () => {
  it("按 JSON UTF-8 字节数计（中文多字节不低估）", () => {
    expect(crdtPayloadBytes({ a: 1 })).toBe(Buffer.byteLength('{"a":1}', "utf8"));
    expect(crdtPayloadBytes("中文")).toBe(Buffer.byteLength('"中文"', "utf8"));
  });

  it("上限常量为 16KB，100KB payload 明确超限", () => {
    expect(CRDT_OP_PAYLOAD_MAX_BYTES).toBe(16_384);
    expect(crdtPayloadBytes({ blob: "x".repeat(100_000) })).toBeGreaterThan(CRDT_OP_PAYLOAD_MAX_BYTES);
  });

  it("不可序列化 payload 返回 Infinity（按超限显式拒绝，不落 500）", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(crdtPayloadBytes(circular)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("planCrdtReplay", () => {
  it("只重推服务端还没有的 op，保持原序", () => {
    const pending = [op("a", NOW), op("b", NOW), op("c", NOW)];
    const server = [op("b", NOW), op("z", NOW)];
    expect(planCrdtReplay(pending, server).map((o) => o.id)).toEqual(["a", "c"]);
  });

  it("服务端已全有 → 空计划（客户端据此判定同步完成）", () => {
    const pending = [op("a", NOW)];
    expect(planCrdtReplay(pending, [op("a", NOW)])).toEqual([]);
  });

  it("服务端为空 → 全部重推", () => {
    const pending = [op("a", NOW), op("b", NOW)];
    expect(planCrdtReplay(pending, []).map((o) => o.id)).toEqual(["a", "b"]);
  });
});
