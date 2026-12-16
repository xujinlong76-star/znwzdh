import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  upsertSiteDiscoveryCandidate,
  getSiteDiscoveryCandidateForUpdate,
  getSiteDiscoveryCandidate,
  listSiteDiscoveryCandidates,
  countSiteDiscoveryCandidates,
  reviewSiteDiscoveryCandidate,
  expireStaleDiscoveryCandidates,
  DISCOVERY_CANDIDATE_TTL_MS,
} from "../src/repository/discovery-candidates.ts";

/** W331：discovery-candidates.ts 覆盖清偿（36%→高），行为级断言全链路。 */
describe("站点发现候选队列", () => {
  let db: Db;
  let repo: Repository;
  beforeEach(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });
  afterEach(async () => { await db.close(); });

  const input = (over: Record<string, unknown> = {}) => ({
    id: "cand-1", url: "https://a.example.com/x", canonicalUrl: "https://a.example.com/x",
    title: "A", source: "sitemap", tags: ["t1"], evidence: { k: 1 }, confidence: 0.5, now: 1000,
    ...over,
  });

  it("upsert 新建返回完整字段（含 tags/evidence 反序列化）", async () => {
    const c = await upsertSiteDiscoveryCandidate(repo, input());
    expect(c).toMatchObject({
      id: "cand-1", canonicalUrl: "https://a.example.com/x", title: "A", status: "pending",
      discoveredAt: 1000, lastSeenAt: 1000, tags: ["t1"], evidence: { k: 1 }, confidence: 0.5,
    });
    expect(c.reviewedAt).toBeNull();
  });

  it("同 canonical_url 再采：更新 last_seen/evidence，保留 discovered_at，不全字段覆盖", async () => {
    await upsertSiteDiscoveryCandidate(repo, input());
    const c2 = await upsertSiteDiscoveryCandidate(repo, input({ id: "cand-2", title: "B", evidence: { k: 2 }, confidence: 0.9, now: 2000 }));
    expect(c2.id).toBe("cand-1"); // ON CONFLICT 走更新，id 不变
    expect(c2.discoveredAt).toBe(1000);
    expect(c2.lastSeenAt).toBe(2000);
    expect(c2.evidence).toEqual({ k: 2 });
    expect(c2.confidence).toBe(0.9);
    expect(c2.title).toBe("A"); // 非空 title 不被覆盖
  });

  it("已审核记录再采：证据/置信度/标题不被覆盖", async () => {
    await upsertSiteDiscoveryCandidate(repo, input());
    await reviewSiteDiscoveryCandidate(repo, { id: "cand-1", status: "approved", reviewer: "u", now: 1500 });
    const c = await upsertSiteDiscoveryCandidate(repo, input({ id: "cand-3", title: "C", evidence: { k: 3 }, confidence: 0.1, now: 3000 }));
    expect(c.status).toBe("approved");
    expect(c.title).toBe("A");
    expect(c.evidence).toEqual({ k: 1 });
    expect(c.confidence).toBe(0.5);
    expect(c.lastSeenAt).toBe(3000);
  });

  it("空 title/description 的 pending 记录会被后续采集补齐", async () => {
    await upsertSiteDiscoveryCandidate(repo, input({ title: null, description: null }));
    const c = await upsertSiteDiscoveryCandidate(repo, input({ title: "Filled", description: "D" }));
    expect(c.title).toBe("Filled");
    expect(c.description).toBe("D");
  });

  it("get / getForUpdate / list 排序（pending 优先）/ count 过滤", async () => {
    await upsertSiteDiscoveryCandidate(repo, input({ id: "p1", canonicalUrl: "u1", discoveredAt: 1000, now: 1000 }));
    await upsertSiteDiscoveryCandidate(repo, input({ id: "a1", canonicalUrl: "u2", now: 2000 }));
    await reviewSiteDiscoveryCandidate(repo, { id: "a1", status: "approved", reviewer: "u", now: 2500 });
    expect((await getSiteDiscoveryCandidate(repo, "p1"))!.status).toBe("pending");
    expect((await getSiteDiscoveryCandidateForUpdate(repo, "missing"))).toBeNull();
    expect((await getSiteDiscoveryCandidateForUpdate(repo, "p1"))!.id).toBe("p1");
    const list = await listSiteDiscoveryCandidates(repo);
    expect(list[0]!.status).toBe("pending"); // pending 排前
    expect(await listSiteDiscoveryCandidates(repo, { status: "approved" })).toHaveLength(1);
    expect(await countSiteDiscoveryCandidates(repo)).toBe(2);
    expect(await countSiteDiscoveryCandidates(repo, "rejected")).toBe(0);
  });

  it("review 只允许 pending：approved/rejected 幂等，重复审核不再改", async () => {
    await upsertSiteDiscoveryCandidate(repo, input());
    const approved = await reviewSiteDiscoveryCandidate(repo, { id: "cand-1", status: "approved", reviewer: "admin", siteId: "site-1", now: 2000 });
    expect(approved).toMatchObject({ status: "approved", reviewedBy: "admin", siteId: "site-1", reviewedAt: 2000 });
    const again = await reviewSiteDiscoveryCandidate(repo, { id: "cand-1", status: "rejected", reviewer: "x", rejectionReason: "r", now: 3000 });
    expect(again!.status).toBe("approved"); // 审核不可逆
    expect(again!.reviewedBy).toBe("admin");
    await upsertSiteDiscoveryCandidate(repo, input({ id: "c2", canonicalUrl: "u2" }));
    expect(await reviewSiteDiscoveryCandidate(repo, { id: "c2", status: "rejected", reviewer: "admin", rejectionReason: "bad", now: 100 })).toMatchObject({ status: "rejected", rejectionReason: "bad" });
  });

  it("PG 方言 getForUpdate 带 FOR UPDATE（mock 记录 SQL）", async () => {
    const sqls: string[] = [];
    const fakeRepo = {
      db: { dialect: "pg" },
      raw: async (sql: string) => { sqls.push(sql); return []; },
    } as unknown as Repository;
    expect(await getSiteDiscoveryCandidateForUpdate(fakeRepo, "x")).toBeNull();
    expect(sqls[0]).toContain("FOR UPDATE");
    const sqls2: string[] = [];
    const fakeSqlite = { db: { dialect: "sqlite" }, raw: async (sql: string) => { sqls2.push(sql); return []; } } as unknown as Repository;
    await getSiteDiscoveryCandidateForUpdate(fakeSqlite, "x");
    expect(sqls2[0]).not.toContain("FOR UPDATE");
  });
});

describe("采集候选 TTL（DS-14）", () => {
  let db: Db;
  let repo: Repository;
  beforeEach(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });
  afterEach(async () => { await db.close(); });

  const input = (over: Record<string, unknown> = {}) => ({
    id: "cand-ttl-1", url: "https://ttl.example.com/x", canonicalUrl: "https://ttl.example.com/x",
    title: "TTL", source: "sitemap", tags: [], evidence: {}, confidence: 0.5, now: 1000,
    ...over,
  });

  it("过期 pending 归档为 rejected（带原因与 system:ttl），新鲜与已审核的不动", async () => {
    const now = 1000 + 91 * 86_400_000;
    await upsertSiteDiscoveryCandidate(repo, input({ id: "old", now: 1000 }));
    await upsertSiteDiscoveryCandidate(repo, input({ id: "fresh", url: "https://ttl.example.com/y", canonicalUrl: "https://ttl.example.com/y", now: now - 1000 }));
    await upsertSiteDiscoveryCandidate(repo, input({ id: "reviewed", url: "https://ttl.example.com/z", canonicalUrl: "https://ttl.example.com/z", now: 1000 }));
    await reviewSiteDiscoveryCandidate(repo, { id: "reviewed", status: "approved", reviewer: "u", now: 1500 });
    const n = await expireStaleDiscoveryCandidates(repo, { now });
    expect(n).toBe(1);
    expect(await getSiteDiscoveryCandidate(repo, "old")).toMatchObject({
      status: "rejected", rejectionReason: "expired-unreviewed", reviewedBy: "system:ttl",
    });
    expect((await getSiteDiscoveryCandidate(repo, "fresh"))!.status).toBe("pending");
    expect((await getSiteDiscoveryCandidate(repo, "reviewed"))!.status).toBe("approved");
  });

  it("无过期候选返回 0；默认阈值为 90 天", async () => {
    expect(DISCOVERY_CANDIDATE_TTL_MS).toBe(90 * 86_400_000);
    await upsertSiteDiscoveryCandidate(repo, input({ now: 1000 }));
    expect(await expireStaleDiscoveryCandidates(repo, { now: 1000 + 89 * 86_400_000 })).toBe(0);
    expect(await expireStaleDiscoveryCandidates(repo, { now: 1000 + 91 * 86_400_000 })).toBe(1);
  });

  it("G4 契约：候选入库与审核（未发布）不直接向 sites 表写行", async () => {
    const sitesCount = async () =>
      Number((await repo.raw("SELECT COUNT(*) AS n FROM sites"))[0]?.n ?? 0);
    const before = await sitesCount();

    // 采集入库候选：只落 site_discovery_candidates，不写正式 sites
    const c = await upsertSiteDiscoveryCandidate(repo, input({ now: 1000 }));
    expect(await sitesCount()).toBe(before);
    expect((await listSiteDiscoveryCandidates(repo)).some((x) => x.id === c.id)).toBe(true);

    // 人工审核通过（只改候选状态）：仍未写正式 sites
    await reviewSiteDiscoveryCandidate(repo, { id: c.id, status: "approved", reviewer: "admin", now: 2000 });
    expect(await sitesCount()).toBe(before);
  });
});
