/**
 * 任务调度面板：**拉取失败不许渲染成「暂无匹配任务记录」**，
 * SSE 解析失败也不许继续宣称「实时推流已就绪」。
 *
 * 改前（`admin/jobs/page.tsx`）三处都在把失败说成事实：
 *
 *   1. `load()` 失败只 `console.error` → `jobs` 保持 `[]`，
 *      页面渲染「暂无匹配任务记录」：中枢挂了看起来像「没有任务」。
 *   2. `enqueue()` 失败只 `console.error` → 点「触发」后列表毫无变化，
 *      用户只能以为按钮坏了（同一个页面的「取消 / 重试」是会 alert 的）。
 *   3. SSE 事件解析失败被「忽略格式解析抖动」→ 徽标一直是绿色
 *      「SSE 实时推流已就绪」，而列表悄悄停止更新。
 *
 * 这个文件用源码守卫把这些行为钉住（状态机本身在 telemetry-status.test.ts 里测）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const ROOT = overlayRoot();
const JOBS = "src/app/admin/jobs/page.tsx";

function raw(): string {
  return readFileSync(join(ROOT, JOBS), "utf8");
}

/** 剥注释但保留行列位置（注释里正当地写着「不许退回」的反例） */
function code(): string {
  const noBlock = raw().replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  return noBlock
    .split(/\r?\n/)
    .map((line) => (line.trim().startsWith("//") ? " ".repeat(line.length) : line))
    .join("\n");
}

describe("拉取失败：不能显示成「暂无匹配任务记录」", () => {
  it("失败被记下来了（既有错误、也有清除）", () => {
    const src = code();
    expect(src).toContain("setLoadError(err)");
    expect(src).toContain("setLoadError(null)");
    expect(src).toContain("const degradeNotice = loadError ? describeDegrade(loadError) : null");
  });

  it("失败态排在「暂无」前面 —— 否则故障还是会被说成「没有任务」", () => {
    const src = code();
    const failureAt = src.indexOf("filteredJobs.length === 0 && degradeNotice");
    const emptyAt = src.indexOf("暂无匹配任务记录");
    expect(failureAt).toBeGreaterThan(-1);
    expect(emptyAt).toBeGreaterThan(-1);
    expect(failureAt).toBeLessThan(emptyAt);
  });

  it("失败态给出真实原因与重试入口，而不是「暂无」那套文案", () => {
    const src = code();
    const failureAt = src.indexOf("filteredJobs.length === 0 && degradeNotice");
    const failureBlock = src.slice(failureAt, src.indexOf("暂无匹配任务记录"));
    expect(failureBlock).toContain("degradeNotice.message");
    expect(failureBlock).toContain("没能取到任务列表");
    expect(failureBlock).toContain("重试");
    expect(failureBlock).not.toContain("暂无");
  });

  it("刷新失败但列表还有内容时，明说这是旧数据", () => {
    const src = code();
    expect(src).toContain("degradeNotice && jobs.length > 0");
    expect(src).toContain("本次刷新失败，下面是上一次成功获取的任务列表。");
  });
});

describe("SSE 解析失败：不许再说「实时推流已就绪」", () => {
  it("解析失败会计数，成功会清零", () => {
    const src = code();
    expect(src.match(/setSseParseFailures\(\(n\) => n \+ 1\)/g) || []).toHaveLength(1);
    expect(src.match(/setSseParseFailures\(0\)/g) || []).toHaveLength(1);
    // 回归保护：那个 catch 不许再退回「忽略格式解析抖动」式的空块
    expect(src).not.toMatch(/catch\s*\{\s*\}/);
  });

  it("徽标状态来自共享状态机，且「已就绪」只在 live 时出现", () => {
    const src = code();
    expect(src).toContain("telemetryState(sseConnected ? 'connected' : 'connecting', sseParseFailures)");
    const liveAt = src.indexOf("jobTelemetry === 'live'");
    const readyAt = src.indexOf("SSE 实时推流已就绪");
    expect(liveAt).toBeGreaterThan(-1);
    expect(readyAt).toBeGreaterThan(liveAt);
    // 旧的写法（只看连接与否就报「已就绪」）必须消失
    expect(src).not.toContain("sseConnected ? 'SSE 实时推流已就绪'");
  });

  it("解析失败时徽标要说出条数，并说明轮询仍在兜底", () => {
    const src = raw();
    expect(src).toContain("SSE 消息解析失败（${sseParseFailures} 条）· 轮询兜底");
    expect(src).toContain("20 秒轮询仍在兜底");
  });
});

describe("入队失败：不能毫无反馈", () => {
  it("触发任务失败会告诉用户（与同页面的取消 / 重试一致）", () => {
    const src = code();
    // 2026-11-29：页面反馈从阻塞式 alert 改为 useToast（Toaster 已挂在 admin/layout.tsx）。
    // 守的是「失败必须有可见反馈」这条行为，不是某个具体 API：
    // 三个动作（入队 / 取消 / 重试）各自都要抛出一条 destructive toast 并带原因。
    expect(src).toContain("title: '触发任务失败'");
    expect(src).toContain("title: '取消任务失败'");
    expect(src).toContain("title: '重试任务失败'");
    // 失败原因不许丢：三条都必须把 err 的 message 作为 description 交出去
    expect((src.match(/description: err instanceof Error \? err\.message : String\(err\)/g) || []).length)
      .toBeGreaterThanOrEqual(3);
    // 旧写法必须真的消失（防止有人把 alert 留在旁边并行两套反馈）
    expect(src).not.toContain("alert('触发任务失败: '");
  });
});

describe("admin/jobs 快捷入队覆盖全部 JOB_KINDS", () => {
  const EXPECTED_KINDS = [
    "health_check", "refetch_metadata", "recompute_rank", "reindex", "site_self_healing",
    "token_audit", "purge_trash", "taxonomy_audit", "data_retention", "plugin_governance",
    "user_data_audit", "backup_restore", "scheduled_backup", "hotlist_refresh", "daily_brief",
    "drama_update_check", "drama_calendar_refresh", "drama_rankings_refresh", "drama_unified_refresh",
    "plugin_url_health", "mcp_audit_reconciliation",
    // 合并 main 新增四 kind（断言按合并后新行为改写，守卫语义不变：全部 kind 有入口）
    "search_ctr_aggregate", "screenshot_capture", "crawl_fetch", "tap_sync",
    // 第 33 轮 F3：plugin_seed_sync 空 payload 可手动触发，补入口（断言按新行为改写，
    // 守卫语义不变：全部可裸入队 kind 有入口；plugin_tap_sync/crawl_moderate 需上下文
    // 参数，页面注释登记有意排除）。
    // 第 34 轮 F5：plugin_audit 入口移除——裸入队缺 slug/urls 必 400 且通用面已
    // 拒绝该 kind，体检走专用面 POST /api/plugins/url-health/jobs（断言按新行为
    // 改写，守卫语义不变：入口必须真的能触发成功）。
    // 第 34 轮 R3：favorite_ask_backfill 入口移除——裸入队缺 userId 必 400，
    // 该 kind 由问答检索自动入队（断言按新行为改写，语义同上）。
    "plugin_seed_sync",
  ] as const;

  /** 取 KIND_CONFIG 的键（真实任务入口，不靠文本 grep 命中注释） */
  function kindEntries(): string[] {
    const src = code();
    const start = src.indexOf("const KIND_CONFIG");
    const body = src.slice(start, src.indexOf("const STATUS_MAP", start));
    return [...body.matchAll(/^  ([a-z_]+): \{$/gm)].map((m) => m[1]);
  }

  it("26 个可裸入队 kind 全部有入口（KIND_CONFIG 覆盖全部可裸入队 kind）", () => {
    const keys = kindEntries();
    expect(keys).toEqual([...EXPECTED_KINDS]);
    expect(keys).toHaveLength(26);
  });

  it("backup_restore 不裸入队，改走冷备恢复向导", () => {
    const src = code();
    expect(src).toContain("if (kind === 'backup_restore')");
    expect(src).toContain("'/admin/data/restore'");
    // 判据必须是「拦截发生在裸 POST 之前」这件事本身，不是某个标识符的出现：
    // MANUAL_ONLY_KINDS 只活在后端 jobs.ts，前端页面里它只出现在注释中，
    // 而 code() 会剥掉注释 —— 断言它等于断言注释，永远不可能通过。
    const guardAt = src.indexOf("if (kind === 'backup_restore')");
    const postAt = src.indexOf("hubSend('/api/hub/jobs', 'POST'");
    expect(guardAt).toBeGreaterThan(-1);
    expect(postAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(postAt);
    // 拦截必须真的 return，否则会穿到下面的 setEnqueuing 走正常入队
    const guardBlock = src.slice(guardAt, postAt);
    expect(guardBlock).toContain("return");
  });

  it("每个入口都经统一 enqueue 走 POST /api/hub/jobs（页面按钮真的能触发）", () => {
    const src = code();
    expect(src).toContain("onClick={() => void enqueue(kind)}");
    expect(src).toContain("hubSend('/api/hub/jobs', 'POST'");
  });

  it("admin 档入口的请求体必带 confirm:true（与后端 jobEnqueueScope 同名单）", () => {
    // 后端 admin 档名单（jobs.ts jobEnqueueScope）：backup_restore（走恢复
    // 向导重定向）、purge_trash、scheduled_backup、plugin_seed_sync、
    // plugin_tap_sync（无入口）、tap_sync；data_retention 仅 apply:true 时
    // admin 档（applyRetention 单独带 confirm）。页面 needsConfirm 必须
    // 精确覆盖 KIND_CONFIG 内的 admin 档入口，漏一个点下去必 400。
    const src = code();
    const start = src.indexOf("const needsConfirm");
    expect(start).toBeGreaterThan(-1);
    const line = src.slice(start, src.indexOf("\n", start));
    const confirmed = [...line.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(confirmed).toEqual(["plugin_seed_sync", "purge_trash", "scheduled_backup", "tap_sync"]);
    const applyAt = src.indexOf("const applyRetention");
    expect(src.slice(applyAt, applyAt + 1200)).toContain("confirm: true");
  });
});

describe("守卫不是空跑", () => {
  it("确实读到了真实页面源码", () => {
    // P1-1 分层：页面能否装载由 e2e/admin-jobs.spec.ts 断言；这里只需证明
    // 读到的是真实页面而不是空文件/占位（不锁「至少 12000 字符」——拆组件会误红）。
    const src = raw();
    expect(src.length).toBeGreaterThan(2000);
    expect(src).toContain("任务调度与自动化中心");
    expect(src).toMatch(/role="status"/);
  });
});
