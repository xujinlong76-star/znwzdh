import type { Db } from '../driver.ts'

/** 单 kind 的会话阶段键不依赖 site_id；保留旧点击事件的按站点幂等语义。 */
export async function migrateFirstVisitEvents(db: Db): Promise<void> {
  const sql = `CREATE UNIQUE INDEX IF NOT EXISTS events_first_visit_id_day_uniq
    ON events (kind, event_id, event_day)
    WHERE kind = 'first_visit_navigation' AND event_id IS NOT NULL`
  if (db.dialect === 'pg' && db.pg) await db.pg.query(sql)
  else if (db.sqlite) db.sqlite.exec(sql)
}
