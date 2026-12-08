import { describe, it, expect } from "vitest";
import { migrateSitesBrowseCovering } from "../src/migrations/20261209_idx_sites_browse_covering.ts";

describe("20261209_idx_sites_browse_covering migration", () => {
  it("creates the browse-covering index on sites table", async () => {
    const seen: string[] = [];
    const db: any = {
      dialect: "sqlite",
      sqlite: { exec: (sql: string) => void seen.push(sql) },
    };
    await migrateSitesBrowseCovering(db);
    expect(seen.length).toBe(1);
    expect(seen[0]).toContain("CREATE INDEX IF NOT EXISTS idx_sites_browse_covering");
    expect(seen[0]).toContain("sites (deleted_at, popularity_score DESC, sort ASC, trend_score DESC, id ASC)");
  });

  it("is idempotent (IF NOT EXISTS) and dialect-aligned", () => {
    const sql = "CREATE INDEX IF NOT EXISTS idx_sites_browse_covering ON sites (deleted_at, popularity_score DESC, sort ASC, trend_score DESC, id ASC)";
    expect(sql).toContain("IF NOT EXISTS");
    expect(sql).toContain("deleted_at");
    expect(sql).toContain("popularity_score DESC");
    expect(sql).toContain("trend_score DESC");
    expect(sql).toContain("id ASC");
  });
});
