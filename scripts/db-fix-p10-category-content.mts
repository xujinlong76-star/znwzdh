/**
 * 一次性数据修复（P1-⑩ 分类计数与内容过期）：把开发库里三行站点改成新文案。
 *
 * 为什么要单独跑一次：seed.ts 对已存在的站点不更新标题/简介/链接（P1-⑦ 同款
 * 原因），所以只改包文件与 navigation.json 不会让已入库的行变过来。
 * 本脚本幂等，可重复跑；只动下面三行的指定字段与 updated_at，不动其它字段与行。
 *
 * 1. 文心一言 → 文心（id c6145d1a）：2025-11-01 App 5.0 改名「文心」，网页版
 *    2026-07-26 并入百度文心网站，老地址 yiyan.baidu.com 会跳到新站。标题与
 *    链接同改，简介本身已写“百度文心”不用动。
 * 2. Google AI Studio（id 7232a73f）：简介里的 Gemini 1.5/2.0 已是两代前的版本
 *    （2026-11 最新是 Gemini 4 家族），改成不写版本号的“最新的 Gemini 模型”，
 *    免得下次再过期。
 * 3. Claude.ai 深度助手（id d8700ddd）：与 Claude（claude.ai）同一产品，只是
 *    对话界面的深链，软删。只置 deleted_at（Claude Code 重复行已有同款先例，
 *    状态保持 active），不硬删行。
 *
 * DeepSeek 图标不用动库：图标由 site-favicon.tsx 的 LOCAL_LOGO_MAP 解析，
 *    已把 chat.deepseek.com/favicon.ico（返回 HTML 壳）改成 www.deepseek.com
 *    的真实 ICO。
 *
 * 用法（仓库根目录）：node scripts/db-fix-p10-category-content.mts [db路径]
 */
import { openDb } from "../packages/store/src/driver.ts";

const dbPath = process.argv[2] || process.env.NAVHUB_SQLITE_PATH || "data/navhub.db";

const db = await openDb({ dialect: "sqlite", sqlitePath: dbPath });
const sqlite = db.sqlite;
const now = Date.now();

async function runWithRetry(label: string, sql: string, params: unknown[]): Promise<number> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const info = sqlite.prepare(sql).run(...params);
      console.log(`[update] ${label} 改动 ${info.changes} 行（第 ${attempt} 次尝试）`);
      return info.changes;
    } catch (err) {
      lastErr = err;
      console.log(`[retry] ${label} 第 ${attempt} 次写入失败：${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`${label} 写入失败，已重试 5 次：${(lastErr as Error).message}`);
}

type SiteRow = { id: string; title: string; url: string; description: string | null; deleted_at: number | null };

function show(id: string, tag: string): SiteRow | undefined {
  const row = sqlite
    .prepare("SELECT id, title, url, description, deleted_at FROM sites WHERE id = ?")
    .get(id) as SiteRow | undefined;
  console.log(`[${tag}] ${id} :: ${row ? JSON.stringify(row) : "(不存在)"}`);
  return row;
}

// 1. 文心一言 → 文心
const wenxinId = "c6145d1a-4414-4f52-aa68-5f55d7199c69";
show(wenxinId, "before");
await runWithRetry(
  "文心改名",
  "UPDATE sites SET title = ?, url = ?, updated_at = ? WHERE id = ? AND (title != ? OR url != ?)",
  ["文心", "https://wenxin.baidu.com/", now, wenxinId, "文心", "https://wenxin.baidu.com/"],
);
show(wenxinId, "after");

// 2. Google AI Studio 简介去版本号
const studioId = "7232a73f-15cf-4575-b3bc-dea405bfeb66";
const studioDesc = "谷歌开发者原型设计环境，可免费试用最新的 Gemini 模型。";
show(studioId, "before");
await runWithRetry(
  "AI Studio 简介",
  "UPDATE sites SET description = ?, updated_at = ? WHERE id = ? AND (description IS NULL OR description != ?)",
  [studioDesc, now, studioId, studioDesc],
);
show(studioId, "after");

// 3. Claude.ai 深度助手软删
const dupId = "d8700ddd-5378-4dc7-a7b2-ddbf395a538b";
show(dupId, "before");
await runWithRetry(
  "Claude 深度助手软删",
  "UPDATE sites SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
  [now, now, dupId],
);
show(dupId, "after");

// 复核：对话助手在架数应为 27（28 − 1 软删）
const count = sqlite
  .prepare(
    "SELECT COUNT(*) AS n FROM sites WHERE category_id = 'reg-chat-assistants' AND status = 'active' AND deleted_at IS NULL",
  )
  .get() as { n: number };
console.log(`[check] 对话助手在架数 = ${count.n}（预期 27）`);

await db.close();
console.log("[done] P1-⑩ 库内修复完成");
