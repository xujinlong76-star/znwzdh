import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

describe("基于共享标签发现相似站点 (listSimilarSitesByTags)", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("按共享存活标签数降序返回相似站点", async () => {
    const cat = await repo.createCategory({ title: "前端开发" });
    const target = await repo.createSite({
      url: "https://react.test",
      title: "React",
      categoryId: cat.id,
      tags: ["框架", "UI", "JavaScript", "前端"],
      status: "active",
    });

    // 共享 3 个标签 (框架, UI, JavaScript)
    const vue = await repo.createSite({
      url: "https://vue.test",
      title: "Vue",
      categoryId: cat.id,
      tags: ["框架", "UI", "JavaScript"],
      status: "active",
    });

    // 共享 1 个标签 (JavaScript)
    const lodash = await repo.createSite({
      url: "https://lodash.test",
      title: "Lodash",
      categoryId: cat.id,
      tags: ["JavaScript", "工具库"],
      status: "active",
    });

    // 共享 0 个标签
    await repo.createSite({
      url: "https://python.test",
      title: "Python",
      categoryId: cat.id,
      tags: ["后端", "人工智能"],
      status: "active",
    });

    const similar = await repo.listSimilarSitesByTags(target.id, 6);
    expect(similar.length).toBe(2);
    expect(similar[0]!.id).toBe(vue.id);
    expect(similar[1]!.id).toBe(lodash.id);
  });

  it("排除自身，并且不计入 broken / 软删除站点", async () => {
    const cat = await repo.createCategory({ title: "后端开发" });
    const target = await repo.createSite({
      url: "https://fastapi.test",
      title: "FastAPI",
      categoryId: cat.id,
      tags: ["Python", "API", "后端"],
      status: "active",
    });

    const flaskBroken = await repo.createSite({
      url: "https://flask.test",
      title: "Flask",
      categoryId: cat.id,
      tags: ["Python", "API"],
      status: "broken",
    });

    const django = await repo.createSite({
      url: "https://django.test",
      title: "Django",
      categoryId: cat.id,
      tags: ["Python", "后端"],
      status: "active",
    });

    const similar = await repo.listSimilarSitesByTags(target.id, 6);
    const ids = similar.map((s) => s.id);
    expect(ids).not.toContain(target.id);
    expect(ids).not.toContain(flaskBroken.id);
    expect(ids).toContain(django.id);
  });

  it("同类池收窄：单泛标签异类不入选，须共享≥2具体标签或≥1具体标签且同分类", async () => {
    const catA = await repo.createCategory({ title: "翻译工具收窄" });
    const catB = await repo.createCategory({ title: "视频工具收窄" });
    const target = await repo.createSite({
      url: "https://narrow-target.test",
      title: "NarrowTarget",
      categoryId: catA.id,
      tags: ["机器翻译收窄", "词典收窄", "免费"],
      status: "active",
    });
    // 仅共享 1 个泛标签（免费）且异类：旧逻辑入选，新逻辑不入选
    const genericOnly = await repo.createSite({
      url: "https://narrow-generic.test",
      title: "GenericOnly",
      categoryId: catB.id,
      tags: ["免费", "视频剪辑收窄"],
      status: "active",
    });
    // 仅共享 1 个具体标签且异类：不入选
    const oneSpecificOtherCat = await repo.createSite({
      url: "https://narrow-one-other.test",
      title: "OneSpecificOtherCat",
      categoryId: catB.id,
      tags: ["机器翻译收窄"],
      status: "active",
    });
    // 共享 2 个具体标签、异类：入选
    const twoSpecificOtherCat = await repo.createSite({
      url: "https://narrow-two-other.test",
      title: "TwoSpecificOtherCat",
      categoryId: catB.id,
      tags: ["机器翻译收窄", "词典收窄"],
      status: "active",
    });
    // 共享 1 个具体标签、同分类：入选
    const oneSpecificSameCat = await repo.createSite({
      url: "https://narrow-one-same.test",
      title: "OneSpecificSameCat",
      categoryId: catA.id,
      tags: ["词典收窄"],
      status: "active",
    });
    // 仅共享泛标签、同分类：泛标签不计入选门槛（同分类补位由详情页合并层负责）
    const genericSameCat = await repo.createSite({
      url: "https://narrow-generic-same.test",
      title: "GenericSameCat",
      categoryId: catA.id,
      tags: ["免费"],
      status: "active",
    });

    const ids = (await repo.listSimilarSitesByTags(target.id, 6)).map((s) => s.id);
    expect(ids).not.toContain(genericOnly.id);
    expect(ids).not.toContain(oneSpecificOtherCat.id);
    expect(ids).not.toContain(genericSameCat.id);
    expect(ids).toContain(twoSpecificOtherCat.id);
    expect(ids).toContain(oneSpecificSameCat.id);
  });

  it("泛标签降权：具体标签权重高于多个泛标签堆叠", async () => {
    const cat = await repo.createCategory({ title: "降权分类" });
    const target = await repo.createSite({
      url: "https://weight-target.test",
      title: "WeightTarget",
      categoryId: cat.id,
      tags: ["降权甲", "降权乙", "免费", "中文", "在线"],
      status: "active",
    });
    // 共享 2 个具体标签
    const specific = await repo.createSite({
      url: "https://weight-specific.test",
      title: "WeightSpecific",
      categoryId: cat.id,
      tags: ["降权甲", "降权乙"],
      status: "active",
    });
    // 共享 1 个具体 + 3 个泛标签：旧逻辑按总数 4 排第一，降权后应排在 specific 之后
    const genericStack = await repo.createSite({
      url: "https://weight-generic.test",
      title: "WeightGenericStack",
      categoryId: cat.id,
      tags: ["降权甲", "免费", "中文", "在线"],
      status: "active",
    });

    const similar = await repo.listSimilarSitesByTags(target.id, 6);
    const ids = similar.map((s) => s.id);
    expect(ids).toContain(specific.id);
    expect(ids).toContain(genericStack.id);
    expect(ids.indexOf(specific.id)).toBeLessThan(ids.indexOf(genericStack.id));
  });

  it("重复行不互推：同域名候选排除，候选间同域名只留一", async () => {
    const cat = await repo.createCategory({ title: "去重分类" });
    const target = await repo.createSite({
      url: "https://duprow.test/translator",
      title: "DupRow",
      categoryId: cat.id,
      tags: ["去重翻译", "去重词典"],
      status: "active",
    });
    // 同域名重复行（deepl / deepl-2 型）：共享全部标签也不得互推
    const dup = await repo.createSite({
      url: "https://duprow.test/zh",
      title: "DupRowCopy",
      categoryId: cat.id,
      tags: ["去重翻译", "去重词典"],
      status: "active",
    });
    // 候选间同域名两行：只留排名靠前一条
    const candA = await repo.createSite({
      url: "https://canddup.test/a",
      title: "CandDupA",
      categoryId: cat.id,
      tags: ["去重翻译", "去重词典"],
      status: "active",
    });
    const candB = await repo.createSite({
      url: "https://www.canddup.test/b",
      title: "CandDupB",
      categoryId: cat.id,
      tags: ["去重翻译", "去重词典"],
      status: "active",
    });

    const ids = (await repo.listSimilarSitesByTags(target.id, 6)).map((s) => s.id);
    expect(ids).not.toContain(dup.id);
    expect(ids.filter((id) => id === candA.id || id === candB.id)).toHaveLength(1);
  });

  it("无标签或无重合标签站点返回空数组", async () => {
    const cat = await repo.createCategory({ title: "独立分类" });
    const isolated = await repo.createSite({
      url: "https://isolated.test",
      title: "Isolated",
      categoryId: cat.id,
      tags: ["罕见独立标签12345"],
      status: "active",
    });

    const similar = await repo.listSimilarSitesByTags(isolated.id, 6);
    expect(similar).toEqual([]);
  });
});
