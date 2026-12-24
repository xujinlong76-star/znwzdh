/**
 * 守卫4（156 §5.4）：reason_code 新版本迁移。
 * 存量库（submission_reviews 无 reason_code 列）跑迁移后列存在、旧行可读；
 * 重复跑幂等；fresh 库 openDb 后列存在且版本记账。
 * 旧代码无此迁移函数/版本，本文件必红（import 失败）。
 */
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { tableColumns } from "../src/migrate.ts";
import {
  SUBMISSION_REASON_CODE_VERSION,
  migrateSubmissionReasonCode,
} from "../src/migrations/submission-reason-code.ts";

describe("submission_reviews.reason_code 迁移", () => {
  it("fresh 库：openDb 后列存在且版本已记账", async () => {
    const db: Db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    const cols = await tableColumns(db, "submission_reviews");
    expect(cols?.has("reason_code")).toBe(true);
    const repo = new Repository(db);
    const rows = await repo.raw(
      "SELECT version FROM _schema_migrations WHERE version = ?",
      [SUBMISSION_REASON_CODE_VERSION],
    );
    expect(rows.length).toBe(1);
  });

  it("存量库：无列旧行跑迁移补列、旧行可读、重复跑幂等", async () => {
    const db: Db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    const repo = new Repository(db);
    const cat = await repo.createCategory({ title: "迁移类" });
    const site = await repo.createSite({
      url: "https://reason-mig.example/", title: "Mig",
      categoryId: cat.id, status: "archived", source: "submission",
    });
    // 模拟存量：先写旧行，再把列去掉回到迁移前形态
    await repo.recordSubmissionReview({
      siteId: site.id, reviewStatus: "rejected", reason: "旧说明", reviewerNote: null,
    });
    await repo.run("ALTER TABLE submission_reviews DROP COLUMN reason_code");
    expect((await tableColumns(db, "submission_reviews"))?.has("reason_code")).toBe(false);

    await migrateSubmissionReasonCode(db);
    expect((await tableColumns(db, "submission_reviews"))?.has("reason_code")).toBe(true);
    const rows = await repo.raw(
      "SELECT review_status, reason, reason_code FROM submission_reviews WHERE site_id = ?",
      [site.id],
    );
    expect(rows.length).toBe(1);
    expect(String((rows[0] as { reason: unknown }).reason)).toBe("旧说明");
    expect((rows[0] as { reason_code: unknown }).reason_code ?? null).toBeNull();

    // 幂等：再跑不抛错、数据不变
    await migrateSubmissionReasonCode(db);
    const again = await repo.raw(
      "SELECT COUNT(*) AS c FROM submission_reviews WHERE site_id = ?", [site.id],
    );
    expect(Number((again[0] as { c: unknown }).c)).toBe(1);
  });
});
