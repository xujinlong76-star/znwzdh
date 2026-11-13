/**
 * 一次性数据修复（P1-⑦ 合集文案外泄）：把开发库里两个合集的简介改成用户语言，
 * 与 apps/api/src/seed-data.json 的新文案保持一致。
 *
 * 为什么要单独跑一次：seed.ts 对已存在的合集只补空站点、不更新简介，
 * 所以只改 seed 文件不会让已入库的文案变过来。本脚本幂等，可重复跑；
 * 只动这两个 slug 的 description 与 updated_at，不动其它字段与行。
 *
 * 用法：node scripts/db-fix-collection-descriptions.mts [db路径]
 */
import { openDb } from "../packages/store/src/driver.ts";

const dbPath = process.argv[2] || process.env.NAVHUB_SQLITE_PATH || "data/navhub.db";

const FIXES: Array<{ slug: string; description: string }> = [
  { slug: "open-source-alternatives", description: "全部免费开源：不花钱的平替工具，对标热门付费产品。" },
  { slug: "editors-picks", description: "编辑人工精选：跨领域挑出来的好站，按热度排序。" },
];

const db = await openDb({ dialect: "sqlite", sqlitePath: dbPath });
const sqlite = db.sqlite;
for (const fix of FIXES) {
  const before = sqlite
    .prepare("SELECT description FROM collections WHERE slug = ?")
    .get(fix.slug) as { description: string | null } | undefined;
  if (!before) {
    console.log(`[skip] ${fix.slug} 不存在`);
    continue;
  }
  console.log(`[before] ${fix.slug} :: ${before.description ?? "(null)"}`);
  if (before.description === fix.description) {
    console.log(`[ok] ${fix.slug} 已是新文案，无需修改`);
    continue;
  }
  let done = false;
  for (let attempt = 1; attempt <= 5 && !done; attempt++) {
    try {
      const info = sqlite
        .prepare(
          "UPDATE collections SET description = ?, updated_at = ? WHERE slug = ? AND (description IS NULL OR description != ?)",
        )
        .run(fix.description, Date.now(), fix.slug, fix.description);
      console.log(`[update] ${fix.slug} 改动 ${info.changes} 行（第 ${attempt} 次尝试）`);
      done = true;
    } catch (err) {
      console.log(`[retry] ${fix.slug} 第 ${attempt} 次写入失败：${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!done) throw new Error(`${fix.slug} 写入失败，已重试 5 次`);
  const after = sqlite
    .prepare("SELECT description FROM collections WHERE slug = ?")
    .get(fix.slug) as { description: string };
  console.log(`[after] ${fix.slug} :: ${after.description}`);
}
await db.close();
console.log("[done] 合集简介修复完成");
