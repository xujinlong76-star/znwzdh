#!/usr/bin/env node
/**
 * 撤防账（CI 作业内的一步）：点名「本作业里没跑成的门禁」和「是谁挡住它的」。
 *
 * 为什么这一步必须存在：GitHub 默认条件 = 上一步红 ⇒ 后面每一步 skipped，
 * 而 skipped 不判红。作业结论因此只说明「没新增红」，不说明「门禁判过没有」
 * （2026-10-29→30 的实际失效：首屏预算常驻红，把紧跟其后的 ISR 路由门禁整步跳过
 * 连着几天，而每轮结论都写成「前端只有预算问题」）。
 *
 * 只报不拦（rc 恒 0）：判红会把「一次根因多处红」请回来，那正是 CASCADE_RULES
 * 花两轮压下去的东西。要拦的是**接线**（check-ci-gate 第 7 项：删掉这一步 / 改掉 id /
 * 把 always() 换成默认条件 ⇒ 本地 verify 红），不是运行结果。
 * 想在本地拿非零退出做一次性核对：`--strict`。
 *
 * 全绿同样要出账（2026-10-30 补）：账只在作业里打一行 stdout，读的人得先进那条日志。
 * 两条机器可读通道的实测边界（run 41010267114）：`/actions/jobs/{id}/logs` 用
 * redirect:"manual" 接签名 URL 读得到正文；`/actions/jobs/{id}/summary` 仍 404（要 actions:read）；
 * 而同一轮 13 个作业的 `/check-runs/{id}/annotations` 返回 0 条，尽管日志里 ::notice / ::warning
 * 的正文都打出来了。所以绿色路径也发一条 ::notice（UI 注解面板用）并写 Step Summary（人在聚合页看），
 * 机器核对读日志。notice 级被归因层显式排除，不会冒充判红原因。
 *
 * 用法（CI 内）：
 *   - name: 撤防账
 *     id: defused-gates
 *     if: ${{ always() }}
 *     env: { NAVHUB_STEP_CONCLUSIONS: "${{ toJSON(steps) }}" }
 *     run: node scripts/ci-defused-gates.mjs --job test-web
 *
 * 为什么读 steps 上下文而不是 REST API：本仓库的工作流权限是
 * `permissions: contents: read`，作业内的 GITHUB_TOKEN 拿不到 actions:read ⇒
 * 自己 `/actions/jobs/{id}/logs` 会 403，也没有别的接口能给出逐步结论。
 * 在作业内算完 ⇒ 不扩权限、不需要 token，且当场就能写进 Step Summary 和注解。
 * （外面用 PAT 读日志是另一回事：那条要 redirect:"manual"，见上面的实测边界。）
 */
import { appendFileSync } from "node:fs";
import { defusedEntryFor, findDefused, typeTrustNoteText } from "./lib/ci-defused.mjs";

const TOTAL_LABEL = {
  skipped: "被跳过",
  cancelled: "被取消",
  // 中性措辞：GitHub 的 steps 上下文对「没跑成的步骤」到底留不留条目，两种实现都有过实例，
  // 首轮 CI 的读数会给出答案——留条目就是「被跳过」，不留就是这一条。两种都算撤防，不许漏报。
  absent: "没出现在读数里（被整步跳过，或 id 被改名/删除）",
};

// 解析命令行参数：--job/--strict；未知参数忽略
function parseArgs(argv) {
  const opts = { job: "", strict: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--job") opts.job = String(argv[i + 1] ?? "").trim();
    else if (arg.startsWith("--job=")) opts.job = arg.slice(6).trim();
    else if (arg === "--strict") opts.strict = true;
  }
  return opts;
}

// 从 NAVHUB_STEP_CONCLUSIONS 环境变量读步骤结论映射；未设置或解析失败返回 { error }
function readConclusions() {
  const raw = String(process.env.NAVHUB_STEP_CONCLUSIONS ?? "").trim();
  if (!raw) return { error: "NAVHUB_STEP_CONCLUSIONS 未设置（那一步没把 toJSON(steps) 传进来）" };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: "NAVHUB_STEP_CONCLUSIONS 不是 steps 映射对象" };
    }
    return { value: parsed };
  } catch (error) {
    return { error: `NAVHUB_STEP_CONCLUSIONS 解析不了：${error.message}` };
  }
}

/**
 * 入口：按撤防登记表核对指定 CI 作业的门禁结论，输出撤防账；未登记或读不到结论时只警告不判红（返回 0）。
 * 只读检查，不改登记表。
 */
function main() {
  const opts = parseArgs(process.argv.slice(2));
  const label = "[撤防账]";
  if (!opts.job) {
    console.error(`${label} 缺少 --job <作业名>：登记表按作业登记，不能猜`);
    return 0;
  }
  const entry = defusedEntryFor(opts.job);
  if (!entry) {
    console.log(`::warning title=CI 门禁撤防::作业 ${opts.job} 没有撤防登记表（scripts/lib/ci-defused.mjs 的 DEFUSED_GATES）——这一步在跑一件没人记账的事`);
    console.error(`${label} 作业 ${opts.job} 未登记。登记表里没有它 ⇒ 这道作业的撤防仍然无声。`);
    return 0;
  }
  const read = readConclusions();
  if (read.error) {
    // 读不到结论时不许静默通过：那等于账没出、看起来像出了
    console.log(`::warning title=CI 门禁撤防::${opts.job}：${read.error}`);
    console.error(`${label} ${read.error} ⇒ 撤防账失效（不是「没有撤防」）`);
    return 0;
  }

  // 分片号（U-21）：工作流在矩阵作业的读数步骤上以 env 传 NAVHUB_MATRIX_SHARD
  //（与 NAVHUB_STEP_CONCLUSIONS 同一步、同种传参）；非矩阵作业不传 ⇒ 不过滤，
  // 行为与旧版一致。
  const shard = process.env.NAVHUB_MATRIX_SHARD;
  const { defused, failed, blocker, notApplicable } = findDefused({
    entry,
    conclusions: read.value,
    shard,
  });
  // 总数只数本分片适用的门禁：分片 2 上 quarantine-e2e 不适用，账是「1 道全部跑过」，
  // 不是「2 道里 1 道没跑成」——总数不跟着扣，读侧的厚度棘轮会把它误判成账变薄。
  const notApplicableIds = new Set((notApplicable ?? []).map((d) => d.id));
  const applicableGates = (entry.gates ?? []).filter((g) => !notApplicableIds.has(g.id));
  const gateTotal = applicableGates.length;
  const shardNote =
    (notApplicable ?? []).length > 0
      ? `（分片 ${shard} 不适用：${(notApplicable ?? []).map((d) => d.id).join("、")}）`
      : "";
  const summaryPath = String(process.env.GITHUB_STEP_SUMMARY ?? "").trim();
  const envTotal = (entry.env ?? []).length;
  // 软门禁必须在这行里说破：`全部跑过` 只说明「这一步执行了」，
  // 而带 continue-on-error 的那道红了也不会出现在 failed 里——不写这句，
  // 「3 道全部跑过」会被读成「后端 lint 过了」，而它其实可能正带着几十条告警。
  const softTotal = (entry.gates ?? []).filter((g) => g.soft).length;
  const softNote = softTotal > 0 ? `（软门禁 ${softTotal} 道：红了不判红、也不挡路）` : "";
  // 可信度声明（run132）：`N 道门禁全部跑过` 说的是「判过」，而它推不出「类型过」——
  // 有的作业只 vendor / next start 前端产物，全仓唯一的整前端 tsc 在 test-web 的 web-typecheck。
  // 2026-10-30 直证（adf13b3a / d544274e）：同 commit 前端门禁 =failure（8 条 error TS）时，
  // 线上 ISR 抽查、镜像冒烟、E2E 两个分片、覆盖层检查全部 success。
  // 2026-11-09：ignoreBuildErrors 关闭后，自己跑整前端 build 的作业已从登记表摘掉声明。
  // 一个作业看不到兄弟作业的结论（steps 上下文只有本作业的步骤，而 needs 要改工作流——不在范围内），
  // 所以这里只把「本作业的绿不含类型判定」说死，跨作业的连带标注交给 explain-ci-failure --defused。
  const trustNote = entry.typeTrust && !entry.typeTrust.self ? `｜${typeTrustNoteText(entry.typeTrust)}` : "";
  if (defused.length === 0) {
    const head = `${gateTotal} 道门禁全部跑过`;
    const redNote = failed.length > 0 ? `（其中 ${failed.length} 道判红，见那一步自己）` : "";
    console.log(`${label} ${opts.job}：${head}${shardNote}${redNote}${softNote}${trustNote}`);
    // 全绿也要留痕：没有这一行，「跑过且全绿」和「根本没接线」在跨轮视角是同一种形状
    // （2026-10-30 直证：tip 2ca11031 那一轮 13 个作业的注解池总数为 0）。
    // Step Summary 单独不够：`/actions/jobs/{id}/summary` 实测 404（要 actions:read），
    // 而同一轮的 `/actions/jobs/{id}/logs` 用 redirect:"manual" 接签名 URL 是读得到的
    // （run 41010267114 直证）⇒ 日志才是可机器读的那条，注解这轮 REST 返回 0 条。
    // ::notice 仍然发：归因层（ci-attribution 的 usableAnnotations）显式排除 notice 级，
    // 它不会冒充判红原因；本仓的先例是 check-isr-live 的「限流豁免四阶段成立」。
    console.log(
      `::notice title=CI 门禁撤防::${opts.job} ${head}${shardNote}${redNote}${softNote}${trustNote}（在册准备步骤 ${envTotal} 个）`,
    );
    if (summaryPath) {
      appendFileSync(
        summaryPath,
        [
          `### 撤防账 · ${opts.job}`,
          "",
          `**${head}**${shardNote}${redNote}${softNote}——跑过的门禁 id：${applicableGates.map((g) => `\`${g.id}\``).join("、")}；在册准备步骤 ${envTotal} 个。`,
          "",
          "作业结论只说明「没新增红」；这一行才说明「门禁真的判过」。",
          ...(trustNote ? ["", `>${trustNote.slice(1)}。同 commit 的类型判定若判红，本页的绿仍不蕴含类型过。`] : []),
          "",
        ].join("\n"),
        "utf8",
      );
    }
    return 0;
  }

  const gateNames = defused.map((d) => d.id).join("、");
  // 「几道门禁没跑成」只能数 kind==='gate'：准备步骤（install / vendor / 装浏览器）也在
  // defused 里，把它们算进门禁数会把账读成「门禁红了」，而它们本来就不是判定。
  const gateDefused = defused.filter((d) => d.kind === "gate");
  const envDefused = defused.filter((d) => d.kind === "env");
  const head = `${gateTotal} 道门禁里 ${gateDefused.length} 道没跑成`;
  const envNote =
    envDefused.length > 0 ? `（另有 ${envDefused.length} 个准备步骤没跑成：${envDefused.map((d) => d.label).join("、")}）` : "";
  const blockerText = blocker
    ? blocker.id
      ? `根因：${blocker.label}（id: ${blocker.id}）${blocker.kind === "cancelled" ? "被取消" : "判红"}——默认条件下排在它后面的每一步都会被跳过`
      : `根因读不出来：${blocker.label}`
    : "根因读不出来";
  console.log(`${label} ${opts.job}：${head}${shardNote}${envNote}${trustNote}`);
  for (const d of defused) {
    const note = d.note ? `｜${d.note}` : "";
    console.log(`  · ${d.label}（id: ${d.id}）— ${TOTAL_LABEL[d.outcome] ?? d.outcome}${note}`);
  }
  console.log(`  ${blockerText}`);
  console.log(
    `::warning title=CI 门禁撤防::${opts.job} ${head}${shardNote}${envNote}；没跑成的步骤 id：${gateNames}；${blockerText}${trustNote}`,
  );

  if (summaryPath) {
    const rows = defused
      .map((d) => `| ${d.label} | \`${d.id}\` | ${TOTAL_LABEL[d.outcome] ?? d.outcome} | ${d.note ?? "—"} |`)
      .join("\n");
    appendFileSync(
      summaryPath,
      [
        `### 撤防账 · ${opts.job}`,
        "",
        `**${head}**${shardNote}${envNote}。skipped 不判红，所以作业结论里看不见它们。`,
        "",
        "| 门禁 | 步骤 id | 状态 | 备注 |",
        "| --- | --- | --- | --- |",
        rows,
        "",
        `- ${blockerText}`,
        ...(trustNote ? ["", `>${trustNote.slice(1)}。`] : []),
        "",
      ].join("\n"),
      "utf8",
    );
  }

  if (opts.strict) {
    console.error(`${label} --strict：把撤防当失败看待（CI 故意不开这个开关，开了就是多处红）`);
    return 1;
  }
  return 0;
}

process.exitCode = main();
