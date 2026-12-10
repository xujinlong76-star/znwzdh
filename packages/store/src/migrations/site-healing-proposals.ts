/**
 * 死链修复提案表（P1-2 线C，2026-12-06）。
 *
 * 背景：自愈提案此前每次现算（audit/report、audit/scan、recipes /heal 三处
 * 各算一遍 runAutonomousHealing），无落库、无去重、无状态：运营 dismiss 只能
 * 靠 archive 站点消掉条目，broken 站每轮重复出现；waybackFallbackUrl 是无
 * timestamp 时拼出的通配链接，恒为真值字符串，autoResolvable 近乎恒真。
 *
 * 本表把提案变成有状态的实体：
 * - kind 三形态：wayback（真快照）/ replacement（已探活平替）/ archive（无
 *   快照无平替，建议归档）；证据（快照时间戳/探活档位/连续失败快照/诊断）
 *   进 evidence_json，通配 wayback URL 不得进证据（生成侧守卫）。
 * - status：pending（活跃，待运营裁决）/ adopted（已采纳）/ dismissed
 *   （运营驳回）/ expired（站点已恢复或证据失效）。
 * - 部分唯一索引保证每站至多一条 pending 提案：生成侧 upsert 语义的底座，
 *   也是「broken 首次转态入队 + 每日 sweep」防重复生成的硬约束。
 *
 * 口径纪律：提案只到「生成 + 运营可见」；写 sites 仍走 audit/apply 的写前
 * 验证（p0a-r），提案证据与 apply 实查双保险。表按 site_id 归属、属治理
 * 数据（与 health_checks 同列 data-inventory 豁免），不随账号注销处理；
 * 站点物理删除（purgeSite）时按 site_id 级联清理（见 purgeSite）。
 */
export async function migrateSiteHealingProposals(db: {
  dialect: string;
  sqlite?: { exec: (sql: string) => void };
  pg?: { query: (sql: string) => Promise<unknown> };
}): Promise<void> {
  const time = db.dialect === "pg" ? "BIGINT" : "INTEGER";
  const stmts = [
    `CREATE TABLE IF NOT EXISTS site_healing_proposals (
      id TEXT PRIMARY KEY,
      site_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('wayback','replacement','archive')),
      target_url TEXT,
      target_title TEXT,
      evidence_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','adopted','dismissed','expired')),
      created_at ${time} NOT NULL,
      updated_at ${time} NOT NULL,
      resolved_at ${time},
      resolved_by TEXT
    )`,
    // 每站至多一条活跃（pending）提案：生成侧 upsert 的硬约束底座
    "CREATE UNIQUE INDEX IF NOT EXISTS site_healing_proposals_active_idx ON site_healing_proposals(site_id) WHERE status = 'pending'",
    "CREATE INDEX IF NOT EXISTS site_healing_proposals_status_idx ON site_healing_proposals(status, created_at)",
    "CREATE INDEX IF NOT EXISTS site_healing_proposals_site_idx ON site_healing_proposals(site_id, created_at DESC)",
  ];
  for (const sql of stmts) {
    if (db.dialect === "pg" && db.pg) {
      await db.pg.query(sql);
    } else if (db.sqlite) {
      db.sqlite.exec(sql);
    }
  }
}
