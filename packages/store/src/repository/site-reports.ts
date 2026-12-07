/**
 * 站点纠错上报仓储（Round 3 SQL 收口）：
 * 封装 site_reports 表的增查改，避免路由层拼接直连 SQL。
 */
import type { Repository } from "../repository.ts";
import type { DbRow } from "../driver.ts";

export interface SiteReportRow {
  id: string;
  site_id: string;
  kinds: string;
  detail: string;
  contact: string | null;
  source: string;
  status: string;
  created_at: number;
}

/** DbRow（列值 unknown）→ SiteReportRow：按列语义逐个收窄，不整表断言。 */
function toSiteReportRow(row: DbRow): SiteReportRow {
  return {
    id: String(row.id),
    site_id: String(row.site_id),
    kinds: String(row.kinds ?? "[]"),
    detail: String(row.detail ?? ""),
    contact: row.contact == null ? null : String(row.contact),
    source: String(row.source ?? ""),
    status: String(row.status ?? "open"),
    created_at: Number(row.created_at ?? 0),
  };
}

export async function insertSiteReport(
  repo: Repository,
  input: {
    id: string;
    siteId: string;
    kindsJson: string;
    detail: string;
    contact: string | null;
    source: string;
    status?: string;
    createdAt?: number;
  },
): Promise<void> {
  await repo.run(
    "INSERT INTO site_reports (id, site_id, kinds, detail, contact, source, status, created_at) VALUES (?,?,?,?,?,?,?,?)",
    [
      input.id,
      input.siteId,
      input.kindsJson,
      input.detail,
      input.contact,
      input.source,
      input.status ?? "open",
      input.createdAt ?? Date.now(),
    ],
  );
}

export async function listSiteReports(
  repo: Repository,
  options: { status?: string; limit: number; offset: number },
): Promise<{ items: SiteReportRow[]; total: number }> {
  const filterStatus = options.status && options.status !== "all" ? options.status : null;
  const where = filterStatus ? "WHERE status = ?" : "";
  const params = filterStatus ? [filterStatus] : [];
  const totalRows = await repo.raw(
    `SELECT COUNT(*) AS n FROM site_reports ${where}`,
    params,
  );
  const items = (await repo.raw(
    `SELECT * FROM site_reports ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
    [...params, options.limit, options.offset],
  )).map(toSiteReportRow);
  return { items, total: Number(totalRows[0]?.n ?? 0) };
}

export async function getSiteReportById(
  repo: Repository,
  id: string,
): Promise<SiteReportRow | null> {
  const rows = (await repo.raw(
    "SELECT * FROM site_reports WHERE id = ?",
    [id],
  )).map(toSiteReportRow);
  return rows[0] ?? null;
}

export async function updateSiteReportStatus(
  repo: Repository,
  id: string,
  status: string,
): Promise<void> {
  await repo.run("UPDATE site_reports SET status = ? WHERE id = ?", [status, id]);
}
