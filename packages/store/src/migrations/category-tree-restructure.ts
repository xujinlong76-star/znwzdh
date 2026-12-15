/**
 * 2026-12-02 分类树结构调整（William 点选「拆胖叶+新建叶+清空根」）。
 *
 * 内容四步，全部幂等、双守卫：
 * 1. 确保 4 个新叶存在（MCP 生态 / AI PPT / 影音与自建服务 / CRM 与企业管理）：
 *    按 slug 查，缺失才建（id=reg-<slug>，sort 插到锚点叶之后并顺延同段后续叶）；
 *    实况库已由 API 先行建行（UUID id），此处按 slug 命中即跳过，绝不重复建。
 * 2. 114 站类别迁移（数据见 category-tree-restructure-data.ts）：URL + 原分类
 *    双守卫，站不在原分类（已被别线改过或软删）即跳过，不覆盖同期改动；
 *    sub_category_id 若指向原分类一并清空。
 * 3. 47 叶按安置表改父级（2026-12-07 补，数据见 CATEGORY_TREE_LEAF_MOVES）：
 *    被并根的叶子先搬到合并根下（parent_id + anchor 前缀一并改），
 *    否则第 4 步的删根守卫会被子类挡住、恒不命中（DP-05）。
 *    只搬仍挂在被并根下的叶子；目标根不在库里、或叶子已被人改到别处的，
 *    跳过不强搬（删根守卫继续拦住旧根，留待播种收敛）。
 * 4. 删除 5 个空根（运维与安全/数据与分析/学术科研/公共服务/游戏电竞）——
 *    顺序与回滚相反：回滚先补根、再搬叶（见 rollbackCategoryTreeRestructure）：
 *    逐个复核 0 子类、0 站点引用、0 related_categories 引用、0 category_remaps
 *    引用，全部为 0 才删；任一不为 0 跳过该根（不强删、不搬站）。
 *
 * 与实况的关系：实况库已于 2026-12-02 先行落地同一清单（快照
 * data/backups/pre-category-tree-1202.db），本迁移在实况重跑时新叶已存在、
 * 114 站守卫全部不命中、5 根已删——零改动。旧库（改动前播种）升级时本迁移
 * 把库带到与注册表（packages/core/src/category-registry.ts 14 根 242 叶）一致。
 *
 * 全效依赖：分类深审迁移 20261202_category_audit_fixes（PR #297）先合入——
 * 本迁移的原分类守卫按深审落地后的类别写；无 #297 的库里少数站守卫不命中
 * 跳过，不会误迁（深审迁移合入后需人工复核未命中清单）。
 *
 * 回滚：rollbackCategoryTreeRestructure 反向迁移站点、删空新叶、补回 5 根行、
 * 再把 47 叶搬回原根（DS-06：旧回滚缺反向搬叶，回滚后叶子仍挂合并根）；
 * 实况回滚以整库快照为准（停服务后覆盖 data/navhub.db 再重启）。
 */
import type { Db } from "../driver.ts";
import { toPgSql } from "../repository/dialect.ts";
import {
  CATEGORY_TREE_LEAF_MOVES,
  CATEGORY_TREE_MOVE_PAIRS,
  CATEGORY_TREE_REMOVED_ROOT_SLUGS,
} from "./category-tree-restructure-data.ts";

interface NewLeafSpec {
  slug: string;
  title: string;
  titleEn: string;
  description: string;
  altLabels: readonly string[];
  parentSlug: string;
  /** 新叶排在此叶之后（与注册表声明序一致） */
  sortAfterSlug: string;
}

const NEW_LEAVES: readonly NewLeafSpec[] = [
  {
    slug: "mcp-ecosystem",
    title: "MCP 生态",
    titleEn: "MCP Ecosystem",
    description: "MCP 服务器、客户端、SDK 与注册表生态",
    altLabels: ["Model Context Protocol", "MCP 服务器", "MCP 工具"],
    parentSlug: "ai-tools",
    sortAfterSlug: "agents-and-automation",
  },
  {
    slug: "ai-ppt",
    title: "AI PPT",
    titleEn: "AI PPT",
    description: "AI 生成演示文稿与幻灯片工具",
    altLabels: ["AI 演示", "AI 幻灯片", "智能 PPT"],
    parentSlug: "ai-tools",
    sortAfterSlug: "ai-writing-office",
  },
  {
    // 「家庭影音与自建服务」9 视觉单位超类目标题上限 7（taxonomy-rules），
    // 注册标题取合规名「影音与自建服务」，长名走 altLabels 解析。
    slug: "home-media-and-self-hosted",
    title: "影音与自建服务",
    titleEn: "Home Media & Self-Hosted",
    description: "自建影音服务器、媒体库与家庭流媒体服务",
    altLabels: ["家庭影音与自建服务", "家庭影音", "媒体服务器", "NAS 影音"],
    parentSlug: "entertainment",
    sortAfterSlug: "long-video",
  },
  {
    slug: "crm-and-enterprise-management",
    title: "CRM 与企业管理",
    titleEn: "CRM & Enterprise Management",
    description: "CRM、ERP 与企业客户管理平台",
    altLabels: ["客户关系管理", "CRM 系统", "企业管理软件"],
    parentSlug: "office-productivity",
    sortAfterSlug: "office-suites",
  },
];

/** 回滚时补回的 5 个根行（历史注册表数据；叶子在库里早已挂合并根，根行本身为空壳）。 */
const REMOVED_ROOTS: ReadonlyArray<{
  slug: string;
  title: string;
  titleEn: string;
  description: string;
  altLabels: readonly string[];
  sort: number;
}> = [
  { slug: "devops-and-security", title: "运维与安全", titleEn: "DevOps & Security", description: "监控、CI/CD、网关与应用安全", altLabels: ["运维", "DevOps"], sort: 4 },
  { slug: "data-and-analytics", title: "数据与分析", titleEn: "Data & Analytics", description: "BI、数据可视化与产品分析", altLabels: ["数据分析"], sort: 8 },
  { slug: "academic-research", title: "学术科研", titleEn: "Academic Research", description: "文献检索、论文写作与科研管理", altLabels: ["学术", "科研"], sort: 10 },
  { slug: "gaming-and-esports", title: "游戏电竞", titleEn: "Gaming & Esports", description: "游戏平台、电竞赛事与游戏资讯", altLabels: ["游戏"], sort: 16 },
  { slug: "public-services", title: "公共服务", titleEn: "Public Services", description: "政务办事、社保医保与公共服务", altLabels: ["政务", "民生"], sort: 18 },
];

type Row = Record<string, unknown>;

function helpers(db: Db) {
  const isSqlite = db.dialect !== "pg" && !!db.sqlite;
  const read = async (sql: string, params: unknown[] = []): Promise<Row[]> => {
    if (isSqlite) {
      const maybe = db.sqlite!.prepare(sql).all(...params) as unknown;
      return (maybe && typeof (maybe as Promise<unknown>).then === "function"
        ? await maybe
        : maybe) as Row[];
    }
    if (!db.pg) throw new Error("[category-tree] PG 方言缺少 pg 连接");
    return (await db.pg.query(toPgSql(sql), params)).rows as Row[];
  };
  const write = async (sql: string, params: unknown[] = []): Promise<void> => {
    if (isSqlite) {
      const maybe = db.sqlite!.prepare(sql).run(...params) as unknown;
      if (maybe && typeof (maybe as Promise<unknown>).then === "function") await maybe;
      return;
    }
    if (!db.pg) throw new Error("[category-tree] PG 方言缺少 pg 连接");
    await db.pg.query(toPgSql(sql), params);
  };
  return { read, write, isSqlite };
}

async function categoryBySlug(
  read: (sql: string, params?: unknown[]) => Promise<Row[]>,
  slug: string,
): Promise<Row | null> {
  const rows = await read(
    "SELECT id, anchor, parent_id, sort FROM categories WHERE slug = ? LIMIT 1",
    [slug],
  );
  return rows[0] ?? null;
}

async function ensureNewLeaf(
  db: Db,
  spec: NewLeafSpec,
  now: number,
): Promise<void> {
  const { read, write } = helpers(db);
  if (await categoryBySlug(read, spec.slug)) return;
  const parent = await categoryBySlug(read, spec.parentSlug);
  if (!parent) {
    // 全新空库：迁移在播种前运行，类目表为空。跳过建叶——随后注册表播种
    // （seedCategoryRegistry）会按新注册表把根与新叶一并建齐。
    return;
  }
  const anchorSibling = await categoryBySlug(read, spec.sortAfterSlug);
  const parentId = String(parent.id);
  const newSort = anchorSibling ? Number(anchorSibling.sort) + 1 : 0;
  if (anchorSibling) {
    await write(
      "UPDATE categories SET sort = sort + 1, updated_at = ? WHERE parent_id = ? AND sort >= ?",
      [now, parentId, newSort],
    );
  }
  const id = `reg-${spec.slug}`;
  await write(
    `INSERT INTO categories
       (id, anchor, parent_id, title, title_en, slug, description, icon, enabled, sort, source, alt_labels, related_categories, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, 'registry', ?, '[]', ?, ?)`,
    [
      id,
      `${String(parent.anchor)}/${id}`,
      parentId,
      spec.title,
      spec.titleEn,
      spec.slug,
      spec.description,
      newSort,
      JSON.stringify(spec.altLabels),
      now,
      now,
    ],
  );
}

async function moveSites(
  db: Db,
  pairs: readonly { from: string; to: string; urls: readonly string[] }[],
  now: number,
): Promise<void> {
  const { read, write } = helpers(db);
  for (const pair of pairs) {
    const from = await categoryBySlug(read, pair.from);
    const to = await categoryBySlug(read, pair.to);
    if (!from || !to) continue;
    const placeholders = pair.urls.map(() => "?").join(", ");
    await write(
      `UPDATE sites
          SET category_id = ?,
              sub_category_id = CASE WHEN sub_category_id = ? THEN NULL ELSE sub_category_id END,
              updated_at = ?
        WHERE url IN (${placeholders})
          AND category_id = ?
          AND deleted_at IS NULL`,
      [String(to.id), String(from.id), now, ...pair.urls, String(from.id)],
    );
  }
}

async function tableExists(db: Db, table: string): Promise<boolean> {
  const { read, isSqlite } = helpers(db);
  const rows = isSqlite
    ? await read("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [table])
    : await read(
        "SELECT table_name FROM information_schema.tables WHERE table_name = ?",
        [table],
      );
  return rows.length > 0;
}

/**
 * 47 叶按安置表改父级（2026-12-07 补，DP-05 的死结解法）。
 *
 * 不先搬叶，deleteEmptyRoot 的 0 子类守卫对 5 个被并根恒不命中、静默跳过，
 * 迁移永远到不了 14 根。守卫口径：
 * - 叶子行不存在 → 跳过（新库：播种会按新注册表直接建在合并根下）；
 * - 目标根行不存在 → 跳过（删根守卫继续拦住旧根，留待播种收敛）；
 * - 叶子已在目标根下 → 跳过（幂等）；
 * - 叶子父级不是安置表的 from 根 → 跳过（已被人改到别处，不强行搬回）。
 * parent_id 与 anchor 前缀一并改（anchor 是物化路径 `reg-父/reg-叶`，
 * 只改 parent_id 会让子树路径查询断裂）；叶子名下的后代行（若有人工
 * 子类）anchor 前缀同步改写。sort 不动（由 category-sort-backfill 统一回填）。
 */
async function moveLeavesToMergedRoots(
  db: Db,
  moves: readonly { leaf: string; from: string; to: string }[],
  now: number,
): Promise<void> {
  const { read, write } = helpers(db);
  for (const move of moves) {
    const leaf = await categoryBySlug(read, move.leaf);
    if (!leaf) continue;
    const parent = await categoryBySlug(read, move.to);
    if (!parent) continue;
    const parentId = String(parent.id);
    if (String(leaf.parent_id) === parentId) continue;
    const from = await categoryBySlug(read, move.from);
    if (!from || String(leaf.parent_id) !== String(from.id)) continue;
    const oldAnchor = String(leaf.anchor);
    const newAnchor = `${String(parent.anchor)}/${String(leaf.id)}`;
    await write(
      "UPDATE categories SET parent_id = ?, anchor = ?, updated_at = ? WHERE id = ?",
      [parentId, newAnchor, now, String(leaf.id)],
    );
    await write(
      "UPDATE categories SET anchor = ? || SUBSTR(anchor, ?), updated_at = ? WHERE anchor LIKE ?",
      [newAnchor, oldAnchor.length + 1, now, `${oldAnchor}/%`],
    );
  }
}

async function deleteEmptyRoot(db: Db, slug: string): Promise<void> {
  const { read, write } = helpers(db);
  const root = await categoryBySlug(read, slug);
  if (!root) return;
  const id = String(root.id);
  const guards: string[] = [
    "NOT EXISTS (SELECT 1 FROM categories c WHERE c.parent_id = categories.id)",
    "NOT EXISTS (SELECT 1 FROM sites s WHERE s.category_id = categories.id OR s.sub_category_id = categories.id)",
    "NOT EXISTS (SELECT 1 FROM categories c2 WHERE c2.related_categories LIKE ?)",
  ];
  const params: unknown[] = [`%"${id}"%`];
  if (await tableExists(db, "category_remaps")) {
    guards.push(
      "NOT EXISTS (SELECT 1 FROM category_remaps r WHERE r.old_id = categories.id OR r.new_leaf_id = categories.id)",
    );
  }
  await write(
    `DELETE FROM categories WHERE id = ? AND ${guards.join(" AND ")}`,
    [id, ...params],
  );
}

export async function migrateCategoryTreeRestructure(db: Db): Promise<void> {
  const now = Date.now();
  for (const spec of NEW_LEAVES) await ensureNewLeaf(db, spec, now);
  await moveSites(db, CATEGORY_TREE_MOVE_PAIRS, now);
  await moveLeavesToMergedRoots(db, CATEGORY_TREE_LEAF_MOVES, now);
  for (const slug of CATEGORY_TREE_REMOVED_ROOT_SLUGS) await deleteEmptyRoot(db, slug);
}

/** 回滚：反向迁移站点（to→from 同守卫）、删空新叶、补回 5 根行、47 叶搬回原根（DS-06）。实况回滚以整库快照为准。 */
export async function rollbackCategoryTreeRestructure(db: Db): Promise<void> {
  const now = Date.now();
  const { read, write } = helpers(db);
  const reversed = CATEGORY_TREE_MOVE_PAIRS.map((p) => ({
    from: p.to,
    to: p.from,
    urls: p.urls,
  }));
  await moveSites(db, reversed, now);
  for (const spec of NEW_LEAVES) {
    const leaf = await categoryBySlug(read, spec.slug);
    if (!leaf) continue;
    await write(
      `DELETE FROM categories WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM categories c WHERE c.parent_id = categories.id)
         AND NOT EXISTS (SELECT 1 FROM sites s WHERE s.category_id = categories.id OR s.sub_category_id = categories.id)`,
      [String(leaf.id)],
    );
  }
  // DS-06：先补回 5 根行，再把 47 叶搬回原根——moveLeavesToMergedRoots 要求
  // 目标根行存在，顺序反了会全部跳过。旧回滚缺这一步，回滚后叶子仍挂合并根、
  // 被补回的 5 根是空壳，树处于“正向一半 + 回滚一半”的混合态。
  for (const root of REMOVED_ROOTS) {
    if (await categoryBySlug(read, root.slug)) continue;
    const id = `reg-${root.slug}`;
    await write(
      `INSERT INTO categories
         (id, anchor, parent_id, title, title_en, slug, description, icon, enabled, sort, source, alt_labels, related_categories, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, NULL, 1, ?, 'registry', ?, '[]', ?, ?)`,
      [
        id,
        id,
        root.title,
        root.titleEn,
        root.slug,
        root.description,
        root.sort,
        JSON.stringify(root.altLabels),
        now,
        now,
      ],
    );
  }
  const reversedMoves = CATEGORY_TREE_LEAF_MOVES.map((m) => ({ leaf: m.leaf, from: m.to, to: m.from }));
  await moveLeavesToMergedRoots(db, reversedMoves, now);
}
