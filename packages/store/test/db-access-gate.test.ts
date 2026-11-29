import { describe, expect, it } from "vitest";
import { DbAccessGate } from "../src/db-access.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("DbAccessGate 读写锁状态机", () => {
  it("写锁唤醒排队读后，读协程内部嵌套 read() 不会自锁死锁", async () => {
    const gate = new DbAccessGate(true);
    const writeStarted = deferred();
    const releaseWrite = deferred();

    const writer = gate.write(async () => {
      writeStarted.resolve();
      await releaseWrite.promise;
    });
    await writeStarted.promise;

    const reader = gate.read(async () => {
      const inner = await gate.read(async () => "nested-ok");
      return `outer:${inner}`;
    });

    releaseWrite.resolve();
    await writer;
    await expect(reader).resolves.toBe("outer:nested-ok");
  });

  it("快路径异步 read() 在 await 期间，写操作必须等待其完成", async () => {
    const gate = new DbAccessGate(true);
    const readStarted = deferred();
    const releaseRead = deferred();
    let writeRan = false;

    const reader = gate.read(async () => {
      readStarted.resolve();
      await releaseRead.promise;
      return "read-done";
    });
    await readStarted.promise;

    const writer = gate.write(async () => {
      writeRan = true;
      return "write-done";
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(writeRan).toBe(false);

    releaseRead.resolve();
    await expect(reader).resolves.toBe("read-done");
    await expect(writer).resolves.toBe("write-done");
    expect(writeRan).toBe(true);
  });

  it("读等待写结束后若有第二个写者排队，保持写者优先", async () => {
    const gate = new DbAccessGate(true);
    const order: string[] = [];
    const w1Started = deferred();
    const releaseW1 = deferred();

    const w1 = gate.write(async () => {
      order.push("w1");
      w1Started.resolve();
      await releaseW1.promise;
    });
    await w1Started.promise;

    const r1 = gate.read(async () => {
      order.push("r1");
    });
    const w2 = gate.write(async () => {
      order.push("w2");
    });

    releaseW1.resolve();
    await Promise.all([w1, r1, w2]);
    expect(order).toEqual(["w1", "w2", "r1"]);
  });
});
