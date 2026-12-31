#!/usr/bin/env node
/**
 * 生成一枚 IndexNow key 并打印配置步骤（W283）。
 *
 * 为什么需要：indexnow.yml 已有每周一 cron，但缺 NAVHUB_INDEXNOW_KEY 时永远走
 * skip 分支（作业绿、0 提交）——「绿但空转」。key 不是从代码里读的，必须有人在
 * GitHub 仓库设置里手工加一个 Actions Secret；本脚本只负责生成与指路，
 * **不写任何文件、不碰 GitHub API、不打印或保存任何已有凭据**。
 *
 * key 口径与 scripts/indexnow-submit.mjs:23 的校验一致：8–128 位 [A-Za-z0-9-]。
 * 站点侧的 /indexnow-key.txt 路由（apps/web-overlay/src/app/indexnow-key.txt/route.ts）
 * 运行时读 NAVHUB_INDEXNOW_KEY 返回 key 本身，无需重新构建；key 文件路由由平台
 * 环境变量提供，与 GitHub Actions Secret 是两处独立配置（见用法输出）。
 *
 * 用法：
 *   node scripts/gen-indexnow-key.mjs
 *   node scripts/gen-indexnow-key.mjs --json     # 只输出 {"key": "..."}，供脚本消费
 *   node scripts/gen-indexnow-key.mjs --help     # 只打印用法，不生成 key
 *
 * 退出码：0 = 生成完成（或 --help）；1 = 生成的 key 格式异常；2 = 参数错误
 * （未知/重复/混用参数一律不生成 key，避免打错参数也把一枚新 key 打进终端/日志）。
 */
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

export const USAGE = [
  "用法：",
  "  node scripts/gen-indexnow-key.mjs            生成一枚 IndexNow key 并打印配置步骤",
  "  node scripts/gen-indexnow-key.mjs --json     只输出 {\"key\": \"...\"}，供脚本消费",
  "  node scripts/gen-indexnow-key.mjs --help     只打印本用法，不生成 key",
].join("\n");

/**
 * 解析命令行参数（纯函数，供测试导入；导入本模块不生成 key）。
 * 只接受无参 / 单个 --json / 单个 --help|-h；其余一律 error，调用方 exit 2。
 */
export function parseArgs(argv) {
  if (argv.length === 0) return { help: false, json: false, error: null };
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    return { help: true, json: false, error: null };
  }
  if (argv.length === 1 && argv[0] === "--json") {
    return { help: false, json: true, error: null };
  }
  const unknown = argv.filter((a) => a !== "--json" && a !== "--help" && a !== "-h");
  if (unknown.length > 0) {
    return { help: false, json: false, error: `未知参数：${unknown.join(" ")}` };
  }
  return { help: false, json: false, error: `参数不能重复或混用：${argv.join(" ")}` };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) {
    console.error(`[gen-indexnow-key] ${opts.error}（未生成 key）`);
    console.error(USAGE);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }

  // 16 字节 → 32 位小写 hex，落在 8–128 位字母数字区间内，无需连字符。
  const key = randomBytes(16).toString("hex");

  if (!/^[A-Za-z0-9-]{8,128}$/.test(key)) {
    console.error("生成的 key 不符合 IndexNow 格式（8–128 位字母数字/连字符）");
    process.exit(1);
  }

  if (opts.json) {
    console.log(JSON.stringify({ key }));
    process.exit(0);
  }

  console.log("IndexNow key 生成完成（本脚本未写文件、未访问 GitHub、未读取任何已有凭据）：");
  console.log("");
  console.log(`  ${key}`);
  console.log("");
  console.log("接下来两步由人在浏览器完成（本脚本不代劳、不碰凭据）：");
  console.log("  1) GitHub 仓库 → Settings → Secrets and variables → Actions → New repository secret");
  console.log("     名称：NAVHUB_INDEXNOW_KEY");
  console.log("     值：上面那串 key");
  console.log("  2) 部署平台（站点运行时）设置环境变量 NAVHUB_INDEXNOW_KEY 为同一串 key，");
  console.log("     使 /indexnow-key.txt 返回它（IndexNow 协议要求 keyLocation 可公开访问）。");
  console.log("     站点根地址走仓库 Variables：NAVHUB_SITE_URL（公开值，非 Secret）。");
  console.log("");
  console.log("配置完成后可手动演练：Actions → IndexNow 全站提交 → Run workflow，勾选 dryRun 只看清单。");
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
