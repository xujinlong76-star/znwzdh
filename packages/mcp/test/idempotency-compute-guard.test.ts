/**
 * DS-13：withIdempotency 的 compute() 在事务内执行，只靠约定保证 DB-only。
 *
 * 一旦某个 handler 把 fetch / LLM / 向量调用写进 compute，PG 死锁重试会重放
 * 外部调用（重复发请求 / 重复扣费 / 重复写外部系统），SQLite 下长网络调用会
 * 占着 BEGIN IMMEDIATE 写锁。类型系统拦不住这种回归，所以这里静态钉住：
 * 扫描全部 keyed handler 的 compute 回调体，断言其中没有任何外部 IO 调用。
 *
 * 新增 keyed handler 评审 checklist：
 *   1. compute 体内只允许 ctx.repo.*（DB 读写）与纯计算；
 *   2. 网络准备（查重、LLM 富化）走事务外的 prepare；
 *   3. 向量 / embedding / 外部写走提交后的 afterCommit；
 *   4. compute 间接调用的 repo 方法本身也必须是 DB-only（本测试只扫回调字面
 *      体，间接调用靠 #505 审计方法复核：逐一追查被调函数定义）。
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HANDLERS_DIR = new URL("../src/handlers/", import.meta.url).pathname;

/** 事务内一旦出现，PG 死锁重试会重放、SQLite 会占写锁。 */
const BANNED_TOKENS = [
  "fetch(",
  "vectors.",
  "indexSite(",
  "pluginOps",
  "guardedFetch",
  "enrichUrl(",
  "resolveLlm",
  "embedding",
  "axios",
  "sendMail",
];

/**
 * 抠出源码里每个 withIdempotency(key, async () => {...}) 的回调体（花括号配对）。
 * @param source 处理器源码
 * @returns 回调体源码列表
 */
function extractComputeBodies(source: string): string[] {
  const bodies: string[] = [];
  const marker = "withIdempotency(";
  let from = 0;
  for (;;) {
    const call = source.indexOf(marker, from);
    if (call === -1) break;
    // 回调紧跟调用点（withIdempotency(key, async () => {…)）：超过 120 字符
    // 还没出现 async () => {，说明这处只是注释/提及，跳过不误判。
    const arrow = source.indexOf("async () => {", call);
    if (arrow === -1 || arrow - call > 120) {
      from = call + marker.length;
      continue;
    }
    const open = source.indexOf("{", arrow);
    let depth = 0;
    let closed = -1;
    for (let i = open; i < source.length; i++) {
      if (source[i] === "{") depth++;
      else if (source[i] === "}") {
        depth--;
        if (depth === 0) {
          closed = i;
          break;
        }
      }
    }
    if (closed === -1) break;
    bodies.push(source.slice(open, closed + 1));
    from = closed + 1;
  }
  return bodies;
}

describe("DS-13：幂等 compute() 护栏（只允许 DB 写）", () => {
  it("全部 keyed handler 的 compute 回调体内无 fetch / 向量 / embedding 调用", () => {
    const files = readdirSync(HANDLERS_DIR)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => join(HANDLERS_DIR, name));
    // 注：handlers.ts 只有 makeWithIdempotency 工厂（无调用点），不在扫描范围；
    // 若未来新增调用点文件，只需放进 handlers/ 目录即自动纳入扫描。
    expect(files.length).toBeGreaterThan(0);

    let total = 0;
    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      const bodies = extractComputeBodies(source);
      total += bodies.length;
      bodies.forEach((body, index) => {
        for (const token of BANNED_TOKENS) {
          if (body.includes(token)) {
            violations.push(`${file}#compute${index + 1}: 含禁用调用 ${token}`);
          }
        }
        // compute 必须经 repo 写库：空回调或纯计算回调都是可疑的（应走无键分支）。
        expect(body.includes("ctx.repo."), `${file}#compute${index + 1}: compute 体内应有 ctx.repo.* 调用`).toBe(true);
      });
    }
    // 当前 5 处（sites ×3、plugins ×2）：少于这个数说明提取逻辑失效或回调被
    // 移出扫描范围，测试必须先红，而不是静默通过。
    expect(total).toBeGreaterThanOrEqual(5);
    expect(violations).toEqual([]);
  });
});
