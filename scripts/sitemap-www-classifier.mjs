#!/usr/bin/env node
/**
 * sitemap www 确认门分类器 CLI（线7368，照7356修订规格）。
 *
 * 输入通道（7338 §2.1 + 7356 §2.4）：
 * - 值只经 stdin 全部字节进入，禁 argv 传值；argv 只许无值开关 `--absent`。
 * - 变量不存在用 `--absent` 且 stdin 必须为空；空串走 present 通道
 *   （stdin 0 字节、无 `--absent`），两者通道层可区分。
 * - stdin 严格 UTF-8 解码，非法字节不做有损替换、直接归 unparseable。
 * - 分类器不自读 NAVHUB_SITE_URL、不回显输入、不落临时文件/日志。
 *
 * I/O 契约：stdout 原始字节恰为「类别名 + 单个 LF」，stderr 0 字节。
 * 退出码：0=分类成功（含停类），3=误用（--absent 与 stdin 非空同现、
 * 重复 --absent、未知开关；双流 0 字节不输出类别）。inaccessible 的
 * 退出码 2 由通道层（取数包装）负责，本 CLI 不产生。
 *
 * 服务器喂入习语（部署线照此，7356 §2.4.3）：以 ${NAVHUB_SITE_URL+x}
 * 判存在性，只测存在不展开值进 argv；存在时 shell 内建
 * printf '%s' "$NAVHUB_SITE_URL" 管道喂 stdin，分类器侧以
 * env -u NAVHUB_SITE_URL 摘除继承副本；absent 时传 --absent 且 stdin 空。
 */
import { classify } from "./lib/sitemap-www-classifier.mjs";

const args = process.argv.slice(2);
const absentCount = args.filter((a) => a === "--absent").length;
const unknown = args.filter((a) => a !== "--absent");

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const stdinBytes = Buffer.concat(chunks);

if (unknown.length > 0 || absentCount > 1 || (absentCount === 1 && stdinBytes.length > 0)) {
  process.exitCode = 3;
} else if (absentCount === 1) {
  process.stdout.write(`${classify(null)}\n`);
} else {
  let category;
  try {
    const value = new TextDecoder("utf-8", { fatal: true }).decode(stdinBytes);
    category = classify(value);
  } catch {
    category = "unparseable";
  }
  process.stdout.write(`${category}\n`);
}
