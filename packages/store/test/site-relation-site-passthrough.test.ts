/**
 * 201 关系平替 r.site status/health 透传守卫（195 §④ 实查不透传的补单）。
 *
 * 背景：169 明示文案的 alternativesUsable 读关系平替 r.site.status/health，
 * 但 getDetailedSiteRelations 全链不下发 site，关系平替恒保守降档、
 * 「仍可正常使用」对主平替路径永不触发。本守卫钉住读时富化：
 * 1. 出边 active 目标：site.status/health 真实下发（巡检事实原样）；
 * 2. 出边 broken 目标：site.status='broken' 如实下发（前端门槛据此剔除）；
 * 3. 无 targetSiteId 的站外行：site=null（未证实，不冒充）；
 * 4. 入边对称反推行：site 为来源站的 status/health；
 * 5. metadata 兜底行（关系表为空）：带 targetSiteId 时同样富化。
 * 只下发 status/health 两字段，不整站透传。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

let db: Db;
let repo: Repository;
let categoryId: string;

beforeEach(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
  const cat = await repo.createCategory({ title: "工具", titleEn: "Tools" });
  categoryId = cat.id;
});

async function makeSite(title: string, url: string, status: "active" | "broken") {
  return repo.createSite({ title, url, categoryId, status });
}

async function setHealth(siteId: string, ok: boolean, httpStatus: number, lastCheckedAt: number) {
  await repo.run(
    "UPDATE sites SET health_ok = ?, http_status = ?, last_checked_at = ?, consecutive_failures = ? WHERE id = ?",
    [ok ? 1 : 0, httpStatus, lastCheckedAt, ok ? 0 : 3, siteId],
  );
}

describe("getDetailedSiteRelations 透传目标站 status/health（201）", () => {
  it("active/broken 目标真实下发、无 targetSiteId 行 site=null", async () => {
    const now = Date.now();
    const source = await makeSite("源站", "https://source.example.com/", "broken");
    const alive = await makeSite("活平替", "https://alive.example.com/", "active");
    const dead = await makeSite("死平替", "https://dead.example.com/", "broken");
    await setHealth(alive.id, true, 200, now);
    await setHealth(dead.id, false, 404, now);

    await repo.setSiteRelations(source.id, [
      { targetSiteId: alive.id, targetTitle: "活平替", targetUrl: alive.url, relationType: "alternative" },
      { targetSiteId: dead.id, targetTitle: "死平替", targetUrl: dead.url, relationType: "alternative" },
      { targetTitle: "站外平替", targetUrl: "https://outside.example.com/", relationType: "alternative" },
    ]);

    const { all } = await repo.getDetailedSiteRelations(source.id);
    const byTitle = new Map(all.map((r) => [r.targetTitle, r]));

    const aliveRel = byTitle.get("活平替");
    expect(aliveRel?.site?.status).toBe("active");
    expect(aliveRel?.site?.health?.ok).toBe(true);
    expect(aliveRel?.site?.health?.httpStatus).toBe(200);
    expect(aliveRel?.site?.health?.lastCheckedAt).toBe(now);
    // 只下发两字段，不整站透传
    expect(Object.keys(aliveRel?.site ?? {}).sort()).toEqual(["health", "status"]);

    const deadRel = byTitle.get("死平替");
    expect(deadRel?.site?.status).toBe("broken");
    expect(deadRel?.site?.health?.ok).toBe(false);
    expect(deadRel?.site?.health?.httpStatus).toBe(404);

    expect(byTitle.get("站外平替")?.site).toBeNull();
  });

  it("入边对称反推行带来源站 status/health", async () => {
    const now = Date.now();
    const peer = await makeSite("对等站", "https://peer.example.com/", "active");
    const self = await makeSite("本站", "https://self.example.com/", "broken");
    await setHealth(peer.id, true, 200, now);
    await repo.setSiteRelations(peer.id, [
      { targetSiteId: self.id, targetTitle: "本站", targetUrl: self.url, relationType: "alternative" },
    ]);

    const { all } = await repo.getDetailedSiteRelations(self.id);
    const inverse = all.find((r) => r.targetSiteId === peer.id);
    expect(inverse?.site?.status).toBe("active");
    expect(inverse?.site?.health?.ok).toBe(true);
    expect(inverse?.site?.health?.lastCheckedAt).toBe(now);
  });

  it("metadata 兜底行带 targetSiteId 时同样富化", async () => {
    const now = Date.now();
    const alive = await makeSite("活平替", "https://alive2.example.com/", "active");
    await setHealth(alive.id, true, 200, now);
    const source = await repo.createSite({
      title: "兜底源站",
      url: "https://fallback.example.com/",
      categoryId,
      status: "broken",
      relations: [
        { targetSiteId: alive.id, targetTitle: "活平替", targetUrl: alive.url, relationType: "alternative" },
        { targetTitle: "站外", targetUrl: "https://out2.example.com/", relationType: "alternative" },
      ],
    });

    const { all } = await repo.getDetailedSiteRelations(source.id);
    const byTitle = new Map(all.map((r) => [r.targetTitle, r]));
    expect(byTitle.get("活平替")?.site?.status).toBe("active");
    expect(byTitle.get("活平替")?.site?.health?.lastCheckedAt).toBe(now);
    expect(byTitle.get("站外")?.site).toBeNull();
  });
});
