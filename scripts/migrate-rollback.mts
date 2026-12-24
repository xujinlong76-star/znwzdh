/**
 * 回滚一次已登记的版本化迁移（DS-06）。
 *
 * 之前两个回滚函数只有定义、没有任何 runner / CLI / 管理端入口调用——
 * “可回滚”只是注释里的说法。本脚本是唯一的运维入口（与
 * scripts/db-apply-migrations.mts 同款 SQLite 开库方式）。
 *
 * 用法：node scripts/migrate-rollback.mts <version> --confirm [db路径]
 *
 * 行为：
 *   1. 按 MIGRATION_ROLLBACKS 登记查版本，未登记即拒绝（不接受手工改库/改台账）；
 *   2. 执行回滚函数；成功后注销该版本的台账行——下次 openDb 会重新执行
 *      该版本的前向迁移（回滚 + 重跑 = 可重入的修复循环）；
 *   3. 没有 --confirm 时只打印会做什么、不写库。
 *
 * 安全：只跑 SQLite（与 db-apply-migrations.mts 同口径）；PG 库的回滚请走
 * 同名登记的函数另行接线，不要拿本脚本直接指 PG 文件。
 */
import { openDb } from "../packages/store/src/driver.ts";
import { MIGRATION_ROLLBACKS, rollbackMigration } from "../packages/store/src/migrations/schema-migrations.ts";

const version = process.argv[2];
const extraArgs = process.argv.slice(3);
const confirm = extraArgs.includes("--confirm");
// --confirm 是开关，不是数据库路径；支持它放在 dbPath 前后两种位置。
const dbPath = extraArgs.find((arg) => arg !== "--confirm") || process.env.NAVHUB_SQLITE_PATH || "data/navhub.db";

if (!version || version.startsWith("--")) {
  console.error("用法：node scripts/migrate-rollback.mts <version> --confirm [db路径]");
  console.error("可回滚版本：" + Object.keys(MIGRATION_ROLLBACKS).join(", "));
  process.exit(2);
}
const entry = MIGRATION_ROLLBACKS[version];
if (!entry) {
  console.error(`版本 ${version} 没有登记的回滚函数（可用：${Object.keys(MIGRATION_ROLLBACKS).join(", ") || "无"}）`);
  process.exit(1);
}
console.log(`[rollback] 版本：${version}（${entry.note}）`);
console.log(`[rollback] 数据库：${dbPath}`);
if (!confirm) {
  console.log("[rollback] dry-run：未加 --confirm，不写库。确认后重跑本命令。");
  process.exit(0);
}

const db = await openDb({ dialect: "sqlite", sqlitePath: dbPath });
try {
  const result = await rollbackMigration(db, version);
  console.log(`[rollback] 完成：${JSON.stringify(result ?? null)}；台账行已注销，下次启动将重跑该版本的前向迁移。`);
} finally {
  await db.close();
}
