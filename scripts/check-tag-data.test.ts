/**
 * check-tag-data.mjs 守卫（W444 接线配套）。
 *
 * 覆盖三条护栏：零标签站点、超长标签（CJK>6）、单卡标签包含关系；
 * 断言占导出纯函数 auditTags，不钉具体站点数据（数据在变）。
 * 每种违规都能「改坏即红」——夹具构造脏站点，auditTags 必须逐类报出。
 */
import { describe, expect, it } from "vitest";
import { auditTags } from "./check-tag-data.mjs";

const doc = (items) => ({
  navigationItems: [{ title: "根", subCategories: [{ title: "子类", items }] }],
});

describe("auditTags 三类护栏", () => {
  it("干净数据零违规", () => {
    const r = auditTags(
      doc([
        { title: "A", tags: ["AI", "开源", "免费"] },
        { title: "B", tags: ["效率工具"] },
      ]),
    );
    expect(r.total).toBe(2);
    expect(r.zeroTag).toEqual([]);
    expect(r.overlong).toEqual([]);
    expect(r.contained).toEqual([]);
  });

  it("零标签站点被抓出（缺失数组与空数组都算）", () => {
    const r = auditTags(doc([{ title: "空", tags: [] }, { title: "缺" }]));
    expect(r.zeroTag.map((z) => z.title).sort()).toEqual(["空", "缺"]);
    expect(r.zeroTag[0].path).toBe("根 / 子类");
  });

  it("超长标签（>6 汉字）被抓出，英文缩写不算", () => {
    const r = auditTags(
      doc([{ title: "X", tags: ["大模型对话助手", "RAG", "MCP"] }]),
    );
    expect(r.overlong).toHaveLength(1);
    expect(r.overlong[0].tag).toBe("大模型对话助手");
    expect(r.overlong[0].cjk).toBe(7);
  });

  it("恰好 6 汉字不判超长（阈值边界）", () => {
    const r = auditTags(doc([{ title: "X", tags: ["智能助手工具"] }])); // 正好 6 汉字
    expect(r.overlong).toEqual([]);
    const over = auditTags(doc([{ title: "X", tags: ["智能助手工具箱"] }])); // 7 汉字 >6
    expect(over.overlong).toHaveLength(1);
  });

  it("单卡标签互相包含被抓出（大小写不敏感）", () => {
    const r = auditTags(doc([{ title: "东财", tags: ["免费额度", "免费"] }]));
    expect(r.contained).toHaveLength(1);
    expect([r.contained[0].a, r.contained[0].b].sort()).toEqual(["免费", "免费额度"]);
  });

  it("不同站点之间的标签包含不误报（只在单卡内判）", () => {
    const r = auditTags(
      doc([{ title: "A", tags: ["免费"] }, { title: "B", tags: ["免费额度"] }]),
    );
    expect(r.contained).toEqual([]);
  });
});
