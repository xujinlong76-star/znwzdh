import { describe, expect, it } from "vitest";
import {
  JOB_PAYLOAD_KINDS,
  JobPayloadSchemas,
  RunJobInput,
  validateJobPayload,
} from "@navhub/core";
import { JOB_KINDS } from "../src/jobs.ts";

const MINIMAL_PAYLOADS: Record<(typeof JOB_KINDS)[number], Record<string, unknown>> = {
  health_check: {},
  refetch_metadata: { siteId: "site-1" },
  recompute_rank: {},
  reindex: {},
  site_self_healing: { siteId: "site-1" },
  token_audit: {},
  purge_trash: {},
  taxonomy_audit: {},
  data_retention: {},
  plugin_governance: {},
  user_data_audit: {},
  backup_restore: { stagingPath: "backups/restore-plan.json" },
  scheduled_backup: {},
  hotlist_refresh: {},
  daily_brief: {},
  drama_update_check: {},
  drama_calendar_refresh: {},
  drama_rankings_refresh: {},
  drama_unified_refresh: {},
  plugin_url_health: {},
  plugin_seed_sync: {},
  plugin_tap_sync: { tapId: "tap-1" },
  mcp_audit_reconciliation: {},
  // P1-1 1e 新增：CTR 先验聚合无参数（窗口/半衰期是口径常量）
  search_ctr_aggregate: {},
  // P14-B：体检任务最小入队形态（续跑状态由 handler 归一化补齐）
  plugin_audit: { slug: "pack-1", urls: ["https://example.com/1"] },  favorite_ask_backfill: { userId: "user-1" },
  screenshot_capture: {},
  // P14-C2：订阅源每日同步无参数
  tap_sync: {},
  crawl_moderate: {},
  crawl_sources: {},
  // P1-2 线A：采集执行器空 payload = 小时 tick
  crawl_fetch: {},
};

describe("任务 payload 契约", () => {
  it("RunJobInput.kind 枚举与 JOB_KINDS 一一对应", () => {
    expect([...RunJobInput.shape.kind.options].sort()).toEqual([...JOB_KINDS].sort());
  });

  it("Runner、REST/MCP 枚举与按类 schema 一一对应", () => {
    expect([...JOB_PAYLOAD_KINDS].sort()).toEqual([...JOB_KINDS].sort());
    for (const kind of JOB_KINDS) {
      expect(RunJobInput.safeParse({ kind, payload: MINIMAL_PAYLOADS[kind] }).success).toBe(true);
      expect(JobPayloadSchemas[kind]).toBeTruthy();
      expect(validateJobPayload(kind, MINIMAL_PAYLOADS[kind])).toEqual({
        ok: true,
        payload: MINIMAL_PAYLOADS[kind],
      });
    }
  });

  it("缺必填参数时 fail-closed", () => {
    for (const kind of ["refetch_metadata", "site_self_healing", "backup_restore", "plugin_tap_sync"] as const) {
      const result = validateJobPayload(kind, {});
      expect(result.ok).toBe(false);
    }
  });

  it("危险任务的拼错字段不会静默回退到默认参数", () => {
    for (const [kind, payload] of [
      ["purge_trash", { olderThan: 1 }],
      ["data_retention", { applz: true }],
      ["backup_restore", { stagingPath: "plan.json", force: true }],
      ["scheduled_backup", { keepDailz: 1 }],
    ] as const) {
      const result = validateJobPayload(kind, payload);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.issues.length).toBeGreaterThan(0);
    }
  });

  it("未知任务类型返回结构化错误", () => {
    const result = validateJobPayload("not-a-job", {});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.path).toEqual(["kind"]);
  });
});
