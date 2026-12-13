/**
 * 平替召回的双库一致性（sqlite-vec 精确 KNN vs pgvector HNSW）。
 *
 * 背景：线上「同类平替推荐」= `ctx.vectors.search()` 取候选 + 应用层洛伦兹重排；
 * 两个向量实现对外是同一个 `VectorStore` 契约，但度量与索引完全不同：
 *   - sqlite-vec（vec0）默认 L2，实现里换算成相似度 `1 - d²/2`
 *   - pgvector 用 `<=>` 余弦距离，HNSW 近似检索
 * 契约文档明写「各实现必须对外行为一致」，但此前没有任何一条用例把同一批种子
 * 数据同时喂进两库再比对 Top-K——改一处 normalize / 换一个索引类型，SQLite
 * 侧永远绿，线上 PG 侧的次序可能已经变了。
 *
 * 本套件做三件事：
 *   1. 混合类目候选：Top 1 必须完全一致，Top 5 重合度 ≥ 80%（实测期望 100%）
 *   2. 高密度近邻簇（相似度步长 0.005）：近似检索与精确检索 Top 1 仍一致，
 *      Top 5 重合度 ≥ 80%——这里最容易暴露排序稳定性 / 浮点舍入分歧
 *   3. 无向量站点与计数：没 upsert 的站点不凭空出现，两库计数相同
 *
 * 跳过策略（与仓库既有 PG 套件同款，但更硬）：
 *   - 未设 NAVHUB_TEST_DATABASE_URL → 整体 skip（本地默认没有 PG 也能跑绿）
 *   - REQUIRE_PG_TESTS=true 但缺连接串 → 直接抛错，绝不静默放行
 *   - CI 由 scripts/run-pg-suite.mjs 调起（缺 URL 时该入口自己就退出 1）；
 *     本文件在 REQUIRE_PG_TESTS 下二次兜底，防止有人把入口换掉后「假绿」
 *
 * 隔离：向量表独立（parity_vec_test），用例前后 clear / drop，不碰 public 里的
 * sites_vec，因此可以与 rollup / llm-quota 套件共存。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { PgVectorStore, SqliteVecStore } from "../src/vector/index.ts";
import { hashSiteId, type VectorRecord, type VectorStore } from "../src/vector/types.ts";

const DATABASE_URL = process.env.NAVHUB_TEST_DATABASE_URL;
/** 测试向量维度：只验证排序与度量换算，用 8 维就够，避免 1024 维拖慢套件 */
const DIM = 8;
const TABLE = "parity_vec_test";
/** Top-K 门禁：与产品口径一致（Top1 必须一致，Top5 重合 ≥ 80%） */
const TOP_K = 5;
const MIN_OVERLAP = 0.8;

if (!DATABASE_URL && process.env.REQUIRE_PG_TESTS === "true") {
  throw new Error(
    "REQUIRE_PG_TESTS=true 但缺少 NAVHUB_TEST_DATABASE_URL —— pgvector 一致性测试不允许静默跳过。\n" +
      "  本地启动：docker run --rm -d --name navhub-pg -p 5432:5432 \\\n" +
      "    -e POSTGRES_USER=navhub -e POSTGRES_PASSWORD=navhub -e POSTGRES_DB=navhub_test \\\n" +
      "    pgvector/pgvector:pg17\n" +
      "  export NAVHUB_TEST_DATABASE_URL=postgres://navhub:navhub@127.0.0.1:5432/navhub_test",
  );
}

const skip = DATABASE_URL
  ? false
  : "未设置 NAVHUB_TEST_DATABASE_URL（需真实 PostgreSQL + pgvector；CI 由 postgres service 注入）";

/* ------------------------------------------------------------------ *
 * 夹具工具
 * ------------------------------------------------------------------ */

/**
 * 构造与「基准轴 e0」余弦相似度为 `similarity` 的单位向量。
 * 把剩余模长摊到 `spreadAxis`，让同一簇内多个候选取向互不相同，
 * 否则完全共线的向量相似度全等，Top-K 的次序由插入序决定，测不出东西。
 */
function clusterVector(similarity: number, spreadAxis: number): Float32Array {
  const s = Math.max(-1, Math.min(1, similarity));
  const v = new Array<number>(DIM).fill(0);
  v[0] = s;
  if (spreadAxis > 0) {
    // 摊到 1..DIM-1，绝不能落回 0 号轴：否则会覆盖 anchor 分量，
    // 两个候选可能变成同一个向量，簇内次序就退化成插入序
    const idx = ((Math.trunc(spreadAxis) - 1) % (DIM - 1)) + 1;
    v[idx] = Math.sqrt(Math.max(0, 1 - s * s));
  }
  return Float32Array.from(v);
}

function toRecords(rows: Array<{ id: string; vector: Float32Array }>): VectorRecord[] {
  return rows.map((r) => ({ key: hashSiteId(r.id), siteId: r.id, vector: r.vector }));
}

/** Top-K 重合度：分母取实际参与比较的条数，避免结果不足 K 条时把门禁算虚高 */
function parity(a: string[], b: string[], k = TOP_K) {
  const left = a.slice(0, k);
  const right = b.slice(0, k);
  const rightSet = new Set(right);
  const overlap = left.filter((id) => rightSet.has(id)).length;
  const denominator = Math.max(1, Math.min(k, left.length));
  return {
    top1Match: left.length > 0 && right.length > 0 && left[0] === right[0],
    overlap,
    ratio: overlap / denominator,
  };
}

/* ------------------------------------------------------------------ *
 * 套件
 * ------------------------------------------------------------------ */

describe.skipIf(!DATABASE_URL)(`平替召回：sqlite-vec 与 pgvector Top-K 一致（${skip || "已连接 PG"}）`, () => {
  let sqliteDb: Db;
  let pgDb: Db;
  let sqliteVec: VectorStore;
  let pgVec: VectorStore;

  beforeAll(async () => {
    sqliteDb = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    const sqliteVecModule: { load: (db: unknown) => void } = await import("sqlite-vec");
    sqliteVecModule.load(sqliteDb.sqlite as never);
    sqliteVec = new SqliteVecStore({
      db: sqliteDb.sqlite as never,
      gateDb: sqliteDb,
      dim: DIM,
      table: TABLE,
    });

    pgDb = await openDb({ dialect: "pg", databaseUrl: DATABASE_URL });
    pgVec = new PgVectorStore({ db: pgDb.pg as never, dim: DIM, table: TABLE });

    });

  // 每个用例独立一张空表：用例 1 的「距离 0 目标站」若残留，会直接抢走用例 2 的 Top1
  beforeEach(async () => {
    await sqliteVec.clear();
    await pgVec.clear();
  });

  afterAll(async () => {
    await sqliteDb?.close();
    await pgDb?.close();
  });

  /** 同一批记录同时写进两库：任何一条只写进一边，后面的比对都会红在无关处 */
  async function seedBoth(rows: Array<{ id: string; vector: Float32Array }>) {
    const records = toRecords(rows);
    await sqliteVec.upsert(records);
    await pgVec.upsert(records);
    return records;
  }

  it("混合类目候选：Top 1 一致，Top 5 重合度 ≥ 80%，相似度换算一致", async () => {
    // 目标站：落在 e0 轴上
    // 候选：相似度从 0.91 递减到 0.30，跨两类目（类目信息不在向量层，这里只验召回）
    const candidates = [
      { id: "parity-agent-1", sim: 0.91 },
      { id: "parity-agent-2", sim: 0.85 },
      { id: "parity-devtool-1", sim: 0.79 },
      { id: "parity-agent-3", sim: 0.74 },
      { id: "parity-devtool-2", sim: 0.68 },
      { id: "parity-agent-4", sim: 0.55 },
      { id: "parity-noise-1", sim: 0.30 },
    ];
    await seedBoth([
      { id: "parity-target", vector: clusterVector(1, 0) },
      ...candidates.map((c, i) => ({ id: c.id, vector: clusterVector(c.sim, i + 1) })),
    ]);

    const query = clusterVector(1, 0);
    const [sqliteHits, pgHits] = await Promise.all([
      sqliteVec.search(query, TOP_K + 1),
      pgVec.search(query, TOP_K + 1),
    ]);

    const sqliteIds = sqliteHits.map((h) => h.siteId);
    const pgIds = pgHits.map((h) => h.siteId);

    // 目标站自身距离为 0，必然在首位；应用层会把它过滤掉，这里也照做
    const sqliteTop = sqliteIds.filter((id) => id !== "parity-target").slice(0, TOP_K);
    const pgTop = pgIds.filter((id) => id !== "parity-target").slice(0, TOP_K);

    const p = parity(sqliteTop, pgTop);
    expect(p.top1Match, `Top1 不一致：sqlite=${sqliteTop[0]} pg=${pgTop[0]}`).toBe(true);
    expect(p.ratio, `Top5 重合度 ${p.overlap}/${TOP_K} 低于门禁`).toBeGreaterThanOrEqual(MIN_OVERLAP);

    // 相似度必须落在同一把尺子上（两实现各自换算到 1-d 语义）
    const sqliteSim = new Map(sqliteHits.map((h) => [h.siteId, h.similarity]));
    for (const hit of pgHits) {
      const left = sqliteSim.get(hit.siteId);
      expect(left, `${hit.siteId} 只在 PG 侧出现`).toBeDefined();
      expect(Math.abs(left! - hit.similarity)).toBeLessThan(1e-3);
    }

    // 门槛过滤（产品侧 0.45 阈值口径）：两库留下的集合必须相同
    const aboveThreshold = (hits: typeof sqliteHits) =>
      hits
        .filter((h) => h.siteId !== "parity-target" && h.similarity >= 0.45)
        .map((h) => h.siteId)
        .sort();
    expect(aboveThreshold(pgHits)).toEqual(aboveThreshold(sqliteHits));
  });

  it("高密度近邻簇（相似度步长 0.005）：Top 1 一致，Top 5 重合度 ≥ 80%", async () => {
    // 30 个候选挤在 0.940 → 0.795 之间：HNSW 的图剪枝在这种簇里最容易与
    // 精确 KNN 分出不同次序，也最容易因浮点舍入抖动
    const dense = Array.from({ length: 30 }, (_, i) => ({
      id: `parity-dense-${i + 1}`,
      sim: Number((0.94 - i * 0.005).toFixed(3)),
    }));
    await seedBoth([
      { id: "parity-dense-target", vector: clusterVector(1, 0) },
      ...dense.map((d, i) => ({ id: d.id, vector: clusterVector(d.sim, i + 1) })),
    ]);

    const query = clusterVector(1, 0);
    const [sqliteHits, pgHits] = await Promise.all([
      sqliteVec.search(query, TOP_K + 1),
      pgVec.search(query, TOP_K + 1),
    ]);

    const sqliteTop = sqliteHits.map((h) => h.siteId).filter((id) => id !== "parity-dense-target").slice(0, TOP_K);
    const pgTop = pgHits.map((h) => h.siteId).filter((id) => id !== "parity-dense-target").slice(0, TOP_K);

    const p = parity(sqliteTop, pgTop);
    expect(p.top1Match, `Top1 不一致：sqlite=${sqliteTop[0]} pg=${pgTop[0]}`).toBe(true);
    expect(p.ratio, `Top5 重合度 ${p.overlap}/${TOP_K} 低于门禁`).toBeGreaterThanOrEqual(MIN_OVERLAP);

    // 首位必须是最接近的那个候选（0.940），不能是挤进来的其它近邻
    expect(sqliteTop[0]).toBe("parity-dense-1");
    expect(pgTop[0]).toBe("parity-dense-1");
  });

  it("无向量站点：不在任何一侧凭空出现，两库计数一致", async () => {
    // 没有 upsert 过的站点：向量层没有它的坐标，KNN 不可能召回它。
    // 先播两条真向量——否则清表后 count() 是 0 == 0，这条断言等于没测
    await seedBoth([
      { id: "parity-vec-1", vector: clusterVector(0.9, 1) },
      { id: "parity-vec-2", vector: clusterVector(0.6, 2) },
    ]);
    const ghostId = "parity-ghost-no-vector";
    const query = clusterVector(1, 0);

    const [sqliteHits, pgHits] = await Promise.all([
      sqliteVec.search(query, 50),
      pgVec.search(query, 50),
    ]);
    expect(sqliteHits.some((h) => h.siteId === ghostId)).toBe(false);
    expect(pgHits.some((h) => h.siteId === ghostId)).toBe(false);

    // 计数：两库索引到的行数必须相同（= 2），否则说明有一侧写丢了
    const [sqliteCount, pgCount] = await Promise.all([sqliteVec.count(), pgVec.count()]);
    expect(sqliteCount).toBe(2);
    expect(pgCount).toBe(sqliteCount);
  });
});