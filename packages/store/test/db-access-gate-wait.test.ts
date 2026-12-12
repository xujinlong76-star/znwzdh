/**
 * §6.3 写闸门等待观测测试：DbAccessGate.write 的排队时长计量。
 *
 * 断言口径：
 *  - 直通写也记一笔（count 含零等待，分位数才有诚实分母）；
 *  - 并发写时后到者的等待真实入账（sumMs 覆盖先行者的持有时长）；
 *  - 桶计数之和恒等于 count，排队 gauge 在持有期间为 1、释放后回 0。
 */
import { describe, expect, it } from "vitest";
import { DbAccessGate, WRITE_GATE_WAIT_BUCKETS_S } from "../src/db-access.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("DbAccessGate 写等待观测", () => {
  it("直通写记一笔零等待观测，桶和等于 count", async () => {
    const gate = new DbAccessGate(true);
    await gate.write(async () => "ok");
    const snap = gate.writeWaitSnapshot();
    expect(snap.count).toBe(1);
    expect(snap.buckets.reduce((a, b) => a + b, 0)).toBe(1);
    expect(snap.buckets.length).toBe(WRITE_GATE_WAIT_BUCKETS_S.length + 1);
    expect(snap.queued).toBe(0);
  });

  it("并发写：后到者等待先行者持有时长并入账", async () => {
    const gate = new DbAccessGate(true);
    const first = gate.write(async () => {
      await sleep(150);
      return "first";
    });
    // 让 first 先占住写锁
    await sleep(20);
    const second = gate.write(async () => "second");
    await sleep(20);
    expect(gate.writeWaitSnapshot().queued).toBe(1);

    await expect(first).resolves.toBe("first");
    await expect(second).resolves.toBe("second");

    const snap = gate.writeWaitSnapshot();
    expect(snap.count).toBe(2);
    // second 至少等了 first 剩余的持有时间（150-20=130ms 量级，留调度余量）
    expect(snap.sumMs).toBeGreaterThan(80);
    expect(snap.queued).toBe(0);
    expect(snap.buckets.reduce((a, b) => a + b, 0)).toBe(2);
  });

  it("读直通不计入写等待观测", async () => {
    const gate = new DbAccessGate(true);
    await gate.read(async () => 1);
    expect(gate.writeWaitSnapshot().count).toBe(0);
  });
});
