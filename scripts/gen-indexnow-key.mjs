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
 */
import { randomBytes } from "node:crypto";

const asJson = process.argv.includes("--json");
// 16 字节 → 32 位小写 hex，落在 8–128 位字母数字区间内，无需连字符。
const key = randomBytes(16).toString("hex");

if (!/^[A-Za-z0-9-]{8,128}$/.test(key)) {
  console.error("生成的 key 不符合 IndexNow 格式（8–128 位字母数字/连字符）");
  process.exit(1);
}

if (asJson) {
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
