import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

/**
 * 328 登记 ISSUE 守卫：图谱 ext- 节点 id 旧实现是
 * `ext-<base64url(targetUrl) 前 12 字符>`，12 个 base64 字符只编码
 * 前 9 字节（"https://g"），同 scheme + 同 host 首字母的站外目标
 * id 完全相同，在 nodesMap/edgeKey 里碰撞合并成一个节点、丢边丢标题。
 * 修后 ext- id 须按完整 targetUrl 唯一且确定（同 url 同 id、异 url 异 id），
 * 且保留 ext- 前缀（relations 路由按前缀分流 ext 边）。
 */
describe("getSiteKnowledgeGraph ext- 节点 id 唯一性", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("同 host 首字母的多个站外目标不碰撞合并，同 url 仍合并为一节点", async () => {
    const cat = await repo.createCategory({ title: "ext-id 守卫类目" });
    const center = await repo.createSite({
      url: "https://ext-id-center.example.com",
      title: "ext-id 中心站",
      categoryId: cat.id,
    });
    // 目标均未建站：关系行 target_site_id 为 NULL，图谱走 ext- 节点。
    // 前四条同为 https://g 开头（旧 id 全同），第五条与第一条同 url 异类型。
    await repo.setSiteRelations(center.id, [
      { targetTitle: "Google 镜像", targetUrl: "https://google.example.com", relationType: "alternative" },
      { targetTitle: "GitHub 镜像", targetUrl: "https://github.example.com", relationType: "alternative" },
      { targetTitle: "GitLab 镜像", targetUrl: "https://gitlab.example.com", relationType: "alternative" },
      { targetTitle: "Google 地图", targetUrl: "https://google.example.com/maps", relationType: "alternative" },
      { targetTitle: "Google 镜像", targetUrl: "https://google.example.com", relationType: "related" },
    ]);

    const graph = await repo.getSiteKnowledgeGraph(center.id, 50);
    expect(graph).not.toBeNull();
    const extNodes = graph!.nodes.filter((n) => n.id.startsWith("ext-"));
    // 4 个不同 url = 4 个 ext 节点，不因同首字母合并
    expect(extNodes.map((n) => n.url).sort()).toEqual([
      "https://github.example.com",
      "https://gitlab.example.com",
      "https://google.example.com",
      "https://google.example.com/maps",
    ]);
    expect(new Set(extNodes.map((n) => n.id)).size).toBe(4);
    // 标题随各自 url 保留，不被首个碰撞节点吞掉
    const titleByUrl = new Map(extNodes.map((n) => [n.url, n.title]));
    expect(titleByUrl.get("https://github.example.com")).toBe("GitHub 镜像");
    expect(titleByUrl.get("https://gitlab.example.com")).toBe("GitLab 镜像");
    expect(titleByUrl.get("https://google.example.com/maps")).toBe("Google 地图");
    // 5 条边全保留；同 url 的 alternative/related 两边指向同一 ext 节点
    expect(graph!.edges.length).toBe(5);
    const nodeById = new Map(graph!.nodes.map((n) => [n.id, n]));
    for (const edge of graph!.edges) expect(nodeById.has(edge.target)).toBe(true);
    const googleEdges = graph!.edges.filter(
      (e) => nodeById.get(e.target)?.url === "https://google.example.com",
    );
    expect(googleEdges.map((e) => e.relationType).sort()).toEqual(["alternative", "related"]);
    expect(new Set(googleEdges.map((e) => e.target)).size).toBe(1);

    // 确定性：再次生成图谱，ext id 逐 url 不变（前端/缓存按 id 对齐节点）
    const again = await repo.getSiteKnowledgeGraph(center.id, 50);
    const idByUrl = (g: typeof graph) =>
      new Map(g!.nodes.filter((n) => n.id.startsWith("ext-")).map((n) => [n.url, n.id]));
    expect(idByUrl(again)).toEqual(idByUrl(graph));
  });
});
