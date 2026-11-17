/**
 * P0-1 埋点自检：抽 100 行算填充率 + 05-metrics §5.5 四项数据质量自检。
 *
 * 为什么要有它：F1–F6 落库后，「字段在不在」不能靠肉眼抽查——自检起一个临时中枢，
 * 真发 100 次搜索 + 100 条点击，再回读 events 表算数。数字不过线就退出码 1。
 *
 * 口径（与验收一致）：
 *   · F1–F4 填充率 100%（search 行的 resultCount / tookMs / channelsUsed / planner 全有）；
 *   · position 填充率 ≥90%（click 行；浏览点击本来就不带位置，留 5% 缺口）；
 *   · sessionId 填充率 ≥90%（search 与 click 行各算；关遥测与无头请求天然不带，留 8% 缺口）。
 * §5.5 四项（用脚本自己发出的量当分母）：
 *   1. search 行数 vs 发出的搜索数，差距 >5% 说明事件写入在丢；
 *   2. zero_result 行数 vs 发出的零结果搜索数，应一致；
 *   3. click 行里 query 为 NULL 的占比 ≤10%（浏览点击本来就不带 query，超了才查）；
 *   4. position / sessionId 填充率（即上面三条）。
 *
 * 用法（仓库根目录）：node scripts/check-search-telemetry.mts
 * 退出码：0 全过；1 有检查失败；2 脚本自身起不来。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/api/src/server.ts";
import { createContext } from "../apps/api/src/context.ts";
import { loadConfig } from "../apps/api/src/config.ts";
import { signIdentity } from "../apps/api/src/identity-signature.ts";

const SECRET = "check-secret-please-rotate";
const OFF_USER = "github:u-check-off";
const SESSION = "sess-check-1";
const N_SEARCH = 100;
const N_ZERO = 10;
const N_CLICK = 100;

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubCheck/0.1" },
  corsOrigins: ["*"],
};

const failures: string[] = [];
function check(name: string, ok: boolean, detail: string) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}：${detail}`);
  if (!ok) failures.push(name);
}
function parseMeta(row: { meta: string | null }): Record<string, unknown> {
  if (!row.meta) return {};
  try {
    return JSON.parse(row.meta) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const dir = mkdtempSync(join(tmpdir(), "navhub-check-telemetry-"));
// 自检只关心 PASS/FAIL 行：Fastify 的逐请求日志会淹没输出，
// 这里按 server.ts 的 NAVHUB_LOG_LEVEL 口径静音（只影响本进程）。
process.env.NAVHUB_LOG_LEVEL = "silent";
let app: Awaited<ReturnType<typeof buildServer>> | null = null;
try {
  const ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "check.db"), identitySecret: SECRET }));
  app = await buildServer(ctx);
  await app.ready();
  const port = Number((await app.listen({ port: 0, host: "127.0.0.1" })).match(/:(\d+)$/)?.[1] ?? 0);
  if (!port) throw new Error("中枢没拿到监听端口");
  const api = `http://127.0.0.1:${port}`;

  // 种子：90 个可命中站点 + 1 个点击目标（查询与标题同词，避免分词漂移）
  const cat = await ctx.repo.createCategory({ title: "自检" });
  const siteIds: string[] = [];
  for (let i = 1; i <= 90; i++) {
    const site = await ctx.repo.createSite({
      url: `https://check-${i}.example.com`,
      title: `验收站 ${String(i).padStart(3, "0")}号`,
      categoryId: cat.id,
    });
    siteIds.push(site.id);
  }
  await ctx.repo.updateUserSettings(OFF_USER, { telemetryEnabled: false });
  const offHeaders = {
    "x-navhub-user-id": OFF_USER,
    "x-navhub-identity-signature": signIdentity(SECRET, OFF_USER),
    "x-navhub-session-id": SESSION,
  };

  // 100 次搜索：92 次带会话头（同意者）、3 次无头（SSR 之类拿不到键的请求）、
  // 5 次关遥测（带头但服务端须剥掉）；其中 10 次是零结果查询。
  let issuedZero = 0;
  let hitSearches = 0;
  for (let i = 1; i <= N_SEARCH; i++) {
    const isZero = i > N_SEARCH - N_ZERO;
    const q = isZero ? `zzz-一定搜不到-${i}` : `验收站 ${String(i).padStart(3, "0")}号`;
    const headers: Record<string, string> =
      i <= 92 ? { "x-navhub-session-id": SESSION } : i <= 95 ? {} : offHeaders;
    const res = await fetch(`${api}/api/search?q=${encodeURIComponent(q)}`, { headers });
    if (!res.ok) throw new Error(`搜索 ${q} 返回 ${res.status}`);
    const body = (await res.json()) as { hits: unknown[] };
    if (!isZero && body.hits.length > 0) hitSearches++;
    if (isZero) issuedZero++;
  }

  // 100 条点击：95 条搜索点击（带位置 + 会话 + 查询词）、5 条浏览点击（只带会话）
  for (let i = 1; i <= N_CLICK; i++) {
    const isSearchClick = i <= 95;
    const res = await fetch(`${api}/api/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "click",
        siteId: siteIds[i % siteIds.length],
        ...(isSearchClick ? { query: "验收站 001号", position: (i % 10) + 1 } : {}),
        sessionId: SESSION,
        eventId: `evt-check-${i}`,
      }),
    });
    if (!res.ok) throw new Error(`点击 ${i} 返回 ${res.status}`);
  }

  type MetaRow = { meta: string | null; identity: string | null; query: string | null };
  const searchRows = (await ctx.repo.raw("SELECT meta, identity, query FROM events WHERE kind = 'search'")) as MetaRow[];
  const zeroRows = (await ctx.repo.raw("SELECT meta FROM events WHERE kind = 'zero_result'")) as Array<{ meta: string | null }>;
  const clickRows = (await ctx.repo.raw("SELECT meta, query FROM events WHERE kind = 'click'")) as MetaRow[];

  // §5.5-1：search 行数 vs 发出的搜索数
  const gapPct = Math.abs(searchRows.length - N_SEARCH) / N_SEARCH;
  check("search 行不丢", gapPct <= 0.05, `${searchRows.length}/${N_SEARCH} 行，差距 ${(gapPct * 100).toFixed(1)}%`);
  // §5.5-2：zero_result 行数 vs 零结果搜索数
  check("zero_result 行一致", zeroRows.length === issuedZero, `${zeroRows.length}/${issuedZero} 行`);
  // 命中搜索真命中（种子/分词漂了会先在这里露馅，而不是在填充率里背锅）
  check("命中搜索真返回结果", hitSearches >= 81, `${hitSearches}/90 次命中查询返回了结果`);

  // F1–F4：search 行 100%
  const f = (pred: (m: Record<string, unknown>) => boolean) =>
    searchRows.length > 0 && searchRows.every((r) => pred(parseMeta(r)));
  check("F1 resultCount 填充率 100%", f((m) => typeof m.resultCount === "number"), "逐行有数值");
  check("F2 tookMs 填充率 100%", f((m) => typeof m.tookMs === "number" && (m.tookMs as number) >= 0), "逐行有数值");
  // F3：零结果行的 channelsUsed 是 []（没有哪路召回东西）——这是诚实值，不是缺失；
  // 填充率只要求「字段在且是列表」，有结果的行再另查「列表非空」。
  check("F3 channelsUsed 填充率 100%", f((m) => Array.isArray(m.channelsUsed)), "逐行有列表");
  check(
    "F3 有结果的行通道非空",
    searchRows
      .filter((r) => typeof parseMeta(r).resultCount === "number" && (parseMeta(r).resultCount as number) > 0)
      .every((r) => (parseMeta(r).channelsUsed as unknown[]).length > 0),
    "有命中必有通道",
  );
  check(
    "F4 planner 填充率 100%",
    f((m) => m.planner === "early-exit" || m.planner === "full"),
    "逐行是 early-exit/full",
  );

  // F6：search 与 click 行的 sessionId 填充率 ≥90%
  const searchSessionFill = searchRows.filter((r) => typeof parseMeta(r).sessionId === "string").length / Math.max(1, searchRows.length);
  check("F6 sessionId 填充率（search）≥90%", searchSessionFill >= 0.9, `${(searchSessionFill * 100).toFixed(1)}%`);
  const clickSessionFill = clickRows.filter((r) => typeof parseMeta(r).sessionId === "string").length / Math.max(1, clickRows.length);
  check("F6 sessionId 填充率（click）≥90%", clickSessionFill >= 0.9, `${(clickSessionFill * 100).toFixed(1)}%`);
  // F5：click 行的 position 填充率 ≥90%
  const positionFill = clickRows.filter((r) => typeof parseMeta(r).position === "number").length / Math.max(1, clickRows.length);
  check("F5 position 填充率（click）≥90%", positionFill >= 0.9, `${(positionFill * 100).toFixed(1)}%`);
  // §5.5-3：click 行 query 为 NULL 的占比 ≤10%（浏览点击本来就不带 query）
  const nullQueryShare = clickRows.filter((r) => r.query === null).length / Math.max(1, clickRows.length);
  check("click 行 query 为 NULL 占比 ≤10%", nullQueryShare <= 0.1, `${(nullQueryShare * 100).toFixed(1)}%`);
  // 遥测闸门：关遥测的 5 次搜索行里没有 sessionId（分母是「同意者」）
  const offRows = searchRows.filter((r) => r.identity === null && typeof parseMeta(r).sessionId !== "string");
  check("关遥测的搜索不留会话键", offRows.length === 8, `无会话键行 ${offRows.length} 行（3 次无头 + 5 次关遥测）`);

  await app.close();
  await ctx.close();
} catch (err) {
  console.error("[check-search-telemetry] 脚本自身失败：", err);
  process.exit(2);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`[check-search-telemetry] ${failures.length} 项未过：${failures.join("、")}`);
  process.exit(1);
}
console.log("[check-search-telemetry] 全过");
