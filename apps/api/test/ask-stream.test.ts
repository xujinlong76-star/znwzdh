/**
 * 问问我的收藏：增量分段流式（P1-1 线A 1a）。
 *
 * 锁的是「段级校验后才下发」的流式口径：
 *  - 扫描器在完整 JSON 到齐之前就能凑齐第一段并完成单段校验；
 *  - 候选外 citation 的段永不下发（增量帧里也不出现）；
 *  - 字符串内花括号/转义/跨 chunk 边界不误判段边界；
 *  - 畸形 JSON 让扫描器停增量，流尾全量解析仍是权威 done；
 *  - 路由层慢速桩：首段帧在 done 之前到达，且已校验。
 */
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCopilotFrame } from "@navhub/core";
import {
  createAskSegmentScanner,
  parseAskModelOutput,
  validateAskSegment,
  type AskCandidate,
} from "../src/ask.ts";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { resetSystemLlmConfig, saveSystemLlmConfig } from "../src/llm-config.ts";

function candidate(over: Partial<AskCandidate> & { siteId: string }): AskCandidate {
  return {
    title: "未命名站点",
    url: "https://example.com",
    description: null,
    note: null,
    tags: [],
    folderId: null,
    createdAt: 1000,
    ...over,
  };
}

const CANDIDATES: AskCandidate[] = [
  candidate({ siteId: "ppt", title: "PPT 大师在线制作", url: "https://ppt.example.com" }),
  candidate({ siteId: "slides", title: "免费幻灯片模板站", url: "https://slides.example.com" }),
];

describe("validateAskSegment 单段校验", () => {
  it("候选内引用保留、候选外删除并计数", () => {
    const r = validateAskSegment(
      { text: "用 PPT 大师做汇报。", citations: ["ppt", "outside", "ppt"] },
      CANDIDATES,
    );
    expect(r.segment).toEqual({ text: "用 PPT 大师做汇报。", citations: ["ppt"] });
    expect(r.droppedCitations).toBe(1);
  });

  it("引用删光后整段删除（segment 为 null）", () => {
    const r = validateAskSegment({ text: "编造的结论。", citations: ["outside"] }, CANDIDATES);
    expect(r.segment).toBeNull();
    expect(r.droppedCitations).toBe(1);
  });

  it("正文外链降级为纯文本并计数", () => {
    const r = validateAskSegment(
      { text: "去 [这个站](https://evil.example.com) 看看。", citations: ["ppt"] },
      CANDIDATES,
    );
    expect(r.segment?.text).not.toContain("https://evil.example.com");
    expect(r.unverifiedLinks).toBe(1);
  });

  it("与全量解析口径一致：逐段校验拼出的答案等于 parseAskModelOutput", () => {
    const raw = JSON.stringify({
      answer: [
        { text: "第一句。", citations: ["ppt"] },
        { text: "坏引用句。", citations: ["nope"] },
        { text: "第二句。", citations: ["slides", "ppt"] },
      ],
    });
    const full = parseAskModelOutput(raw, CANDIDATES);
    const perSegment = (JSON.parse(raw).answer as unknown[])
      .map((item) => validateAskSegment(item, CANDIDATES).segment)
      .filter((s) => s !== null);
    expect(perSegment).toEqual(full?.answer);
  });
});

describe("createAskSegmentScanner 增量扫描", () => {
  it("完整 JSON 到齐之前就下发第一段", () => {
    const scanner = createAskSegmentScanner(CANDIDATES);
    const first = scanner.push('{"answer":[{"text":"用 PPT 大师做汇报。","citations":["ppt"]}');
    expect(first).toEqual([{ text: "用 PPT 大师做汇报。", citations: ["ppt"] }]);
    expect(scanner.failed).toBe(false);
    const rest = scanner.push(',{"text":"模板去模板站。","citations":["slides"]}]}');
    expect(rest).toEqual([{ text: "模板去模板站。", citations: ["slides"] }]);
  });

  it("候选外 citation 的段不下发，后续合法段照常下发", () => {
    const scanner = createAskSegmentScanner(CANDIDATES);
    const out = scanner.push(
      '{"answer":[{"text":"坏引用结论。","citations":["outside"]},{"text":"好结论。","citations":["ppt"]}]}',
    );
    expect(out).toEqual([{ text: "好结论。", citations: ["ppt"] }]);
  });

  it("字符串内花括号与转义引号不误判段边界，跨 chunk 切分安全", () => {
    const doc = JSON.stringify({
      answer: [
        { text: '含 {花括号} 与 "引号" 的结论。', citations: ["ppt"] },
        { text: "第二句。", citations: ["slides"] },
      ],
    });
    const scanner = createAskSegmentScanner(CANDIDATES);
    const emitted: unknown[] = [];
    // 逐字符喂入：任何边界切分都不该丢段或误发
    for (const ch of doc) emitted.push(...scanner.push(ch));
    expect(emitted).toEqual([
      { text: '含 {花括号} 与 "引号" 的结论。', citations: ["ppt"] },
      { text: "第二句。", citations: ["slides"] },
    ]);
    expect(scanner.failed).toBe(false);
  });

  it("markdown 代码块前缀可容忍", () => {
    const scanner = createAskSegmentScanner(CANDIDATES);
    const out = scanner.push('```json\n{"answer":[{"text":"结论。","citations":["ppt"]}]}\n```');
    expect(out).toEqual([{ text: "结论。", citations: ["ppt"] }]);
  });

  it("畸形段对象让扫描器停增量（failed），不再下发任何段", () => {
    const scanner = createAskSegmentScanner(CANDIDATES);
    const out = scanner.push('{"answer":[{"text":"结论。","citations":["ppt"]},{bad json},');
    expect(out).toEqual([{ text: "结论。", citations: ["ppt"] }]);
    expect(scanner.failed).toBe(true);
    const after = scanner.push('{"text":"第二句。","citations":["slides"]}]}');
    expect(after).toEqual([]);
  });

  it("最多下发 6 段（与全量解析上限一致）", () => {
    const scanner = createAskSegmentScanner(CANDIDATES);
    const segs = Array.from({ length: 9 }, (_, i) => ({
      text: `第${i + 1}句。`,
      citations: ["ppt"],
    }));
    const out = scanner.push(JSON.stringify({ answer: segs }));
    expect(out).toHaveLength(6);
  });
});

/* ------------------------------------------------------------------ *
 * 路由层：慢速桩证明首段在生成完成前到达
 * ------------------------------------------------------------------ */

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let pptSiteId = "";
let slidesSiteId = "";
let hub: Server;
const USER = "stream-user";
const userHeaders = { "x-navhub-user-id": USER };

const sseChunk = (text: string) =>
  "data: " +
  JSON.stringify({
    id: "chatcmpl-ask-stream",
    object: "chat.completion.chunk",
    created: 1,
    model: "fake-ask",
    choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
  }) +
  "\n\n";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-ask-stream-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  (ctx as { embedding: unknown }).embedding = null;
  app = await buildServer(ctx);
  await app.ready();

  const office = await ctx.repo.createCategory({ title: "效率办公", slug: "office" });
  const ppt = await ctx.repo.createSite({
    url: "https://ppt.example.com",
    title: "PPT 大师在线制作",
    description: "在线做 PPT 的演示文稿工具",
    categoryId: office.id,
    tags: ["PPT"],
  });
  pptSiteId = ppt.id;
  const slides = await ctx.repo.createSite({
    url: "https://slides.example.com",
    title: "免费幻灯片模板站",
    description: "PPT 模板下载",
    categoryId: office.id,
    tags: ["模板"],
  });
  slidesSiteId = slides.id;
  for (const [siteId, note] of [
    [pptSiteId, "汇报必备"],
    [slidesSiteId, null],
  ] as const) {
    await ctx.repo.addFavorite({ userId: USER, siteId, note, tags: ["PPT"] });
  }
  // 补到 5 条收藏开问
  for (let i = 0; i < 3; i += 1) {
    const extra = await ctx.repo.createSite({
      url: `https://extra-${i}.example.com`,
      title: `PPT 工具 ${i}`,
      description: "PPT 相关工具",
      categoryId: office.id,
      tags: ["PPT"],
    });
    await ctx.repo.addFavorite({ userId: USER, siteId: extra.id, tags: ["PPT"] });
  }

  hub = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      // 第一段完整 + 坏引用段完整 + 第二段未完，然后停顿——首段必须在停顿期间到达
      res.write(
        sseChunk(
          `{"answer":[{"text":"用 PPT 大师做汇报演示。","citations":["${pptSiteId}"]},{"text":"坏引用结论不该出场。","citations":["outside-id"]},`,
        ),
      );
      setTimeout(() => {
        res.write(sseChunk(`{"text":"模板去免费幻灯片模板站找。","citations":["${slidesSiteId}"]}]}`));
        res.end("data: [DONE]\n\n");
      }, 500);
    });
    req.resume();
  });
  await new Promise<void>((r) => hub.listen(0, "127.0.0.1", r));
  const port = (hub.address() as { port: number }).port;
  await saveSystemLlmConfig(
    ctx,
    {
      enabled: true,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "fake-ask",
      apiKey: "test-key",
      timeoutMs: 5000,
      thinking: false,
      allowPrivateNetwork: true,
    },
    "test",
  );
});

afterAll(async () => {
  await resetSystemLlmConfig(ctx, "test").catch(() => {});
  await app.close().catch(() => {});
  await new Promise<void>((r) => hub.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/ask 增量分段下发", () => {
  it("首段帧在生成完成前到达且引用已校验；坏引用段永不下发；done 与全量解析一致", async () => {
    // 真 HTTP + 流式读取：记录首段帧与 done 帧的到达时刻，慢速桩停顿 500ms，
    // 首段必须在停顿期间（done 之前至少 200ms）到达，证明不是攒齐了才下发。
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const res = await fetch(`${address}/api/ask`, {
      method: "POST",
      headers: { ...userHeaders, "content-type": "application/json" },
      body: JSON.stringify({ question: "做 PPT 用什么" }),
    });
    expect(res.ok).toBe(true);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const frames: Array<NonNullable<ReturnType<typeof parseCopilotFrame>>> = [];
    let firstSegmentAt = 0;
    let doneAt = 0;
    const startedAt = Date.now();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf("\n\n");
      while (idx >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const dataLine = block.split("\n").find((l) => l.startsWith("data:"));
        if (dataLine) {
          const frame = parseCopilotFrame(dataLine.slice(5).trim());
          if (frame) {
            frames.push(frame);
            if (frame.type === "segment" && firstSegmentAt === 0) firstSegmentAt = Date.now() - startedAt;
            if (frame.type === "done") doneAt = Date.now() - startedAt;
          }
        }
        idx = buffer.indexOf("\n\n");
      }
    }
    expect(firstSegmentAt).toBeGreaterThan(0);
    expect(doneAt - firstSegmentAt).toBeGreaterThanOrEqual(200);
    const types = frames.map((f) => f.type);
    expect(types).toContain("segment");
    expect(types.indexOf("segment")).toBeLessThan(types.indexOf("done"));

    const segmentFrames = frames.filter((f) => f.type === "segment");
    const segmentTexts = segmentFrames.map(
      (f) => (f as { segment?: { text?: string } }).segment?.text ?? "",
    );
    expect(segmentTexts).toContain("用 PPT 大师做汇报演示。");
    expect(segmentTexts.join("")).not.toContain("坏引用结论");
    // 每段帧的引用只出候选集
    for (const f of segmentFrames) {
      const seg = (f as { segment?: { citations?: string[] } }).segment;
      for (const id of seg?.citations ?? []) {
        expect([pptSiteId, slidesSiteId]).toContain(id);
      }
    }

    const done = frames.find((f) => f.type === "done") as unknown as {
      ok: boolean;
      answer: Array<{ text: string; citations: string[] }>;
      droppedSegments: number;
    };
    expect(done.ok).toBe(true);
    expect(done.answer.map((s) => s.text)).toEqual([
      "用 PPT 大师做汇报演示。",
      "模板去免费幻灯片模板站找。",
    ]);
    expect(done.droppedSegments).toBeGreaterThanOrEqual(1);
    // 增量段与 done 终稿一致（done 校准不推翻已下发的合法段）
    expect(segmentTexts).toEqual(done.answer.map((s) => s.text));
  });
});
