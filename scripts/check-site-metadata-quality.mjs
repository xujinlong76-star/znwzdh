#!/usr/bin/env node
/**
 * 站点元数据自动质检与清洗脚本（P0 数据止血）。
 *
 * 检查项：
 *   1. 实体串台 / 竞品名误植（如 ChatGPT 描述末尾混入 SuperGrok 分层文案）
 *   2. 同条描述内部重复句尾（如 Final Cut Pro 末尾重复 M 系列芯片句子）
 *   3. 共享主域多产品清单（用于验证子产品路径粒度展示）
 *
 * 用法：
 *   node scripts/check-site-metadata-quality.mjs              # 只读扫描并输出报告
 *   node scripts/check-site-metadata-quality.mjs --json       # 输出 JSON 报告
 *   node scripts/check-site-metadata-quality.mjs --fix        # 自动清洗高置信度脏文案（实体串台 + 重复句尾）
 *   node scripts/check-site-metadata-quality.mjs --db <path>  # 指定 sqlite 路径
 */
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 高置信度品牌专属词：若出现在非所属站点的描述中，且不具备集成/对比/聚合语境，则判定为实体串台 */
export const BRAND_LEAK_RULES = [
  {
    needle: "SuperGrok",
    allowedOwners: ["grok", "x.ai", "xai"],
    stripPattern: /[。；;\s]*SuperGrok[^。；;\n]*[。；;]?/g,
  },
  {
    needle: "Claude Pro",
    allowedOwners: ["claude", "anthropic"],
    stripPattern: /[。；;\s]*Claude Pro[^。；;\n]*[。；;]?/g,
  },
  {
    needle: "Cursor Pro",
    allowedOwners: ["cursor"],
    stripPattern: /[。；;\s]*Cursor Pro[^。；;\n]*[。；;]?/g,
  },
  {
    needle: "Perplexity Pro",
    allowedOwners: ["perplexity"],
    stripPattern: /[。；;\s]*Perplexity Pro[^。；;\n]*[。；;]?/g,
  },
  {
    needle: "Gemini Advanced",
    allowedOwners: ["gemini", "google"],
    stripPattern: /[。；;\s]*Gemini Advanced[^。；;\n]*[。；;]?/g,
  },
  {
    needle: "Notion Plus",
    allowedOwners: ["notion"],
    stripPattern: /[。；;\s]*Notion Plus[^。；;\n]*[。；;]?/g,
  },
];

const LEGIT_CONTEXT_RE = /(集成|接入|支持|兼容|对比|替代|类似|提示词|插件|聚合|调用|模型|引用|可见度)/;

/** 检测并清洗单条描述中的实体串台或重复句尾 */
export function auditSiteDescription(site) {
  const issues = [];
  const raw = (site.description || "").trim();
  if (!raw) return { issues, cleaned: raw };

  const titleLower = (site.title || "").toLowerCase();
  const urlLower = (site.url || "").toLowerCase();
  let cleaned = raw;

  // 1. 实体串台检测（按子句校验语境，避免其他句子的“集成/插件”掩盖末尾串台）
  for (const rule of BRAND_LEAK_RULES) {
    if (!cleaned.includes(rule.needle)) continue;
    const isOwner = rule.allowedOwners.some(
      (owner) => titleLower.includes(owner) || urlLower.includes(owner),
    );
    if (isOwner) continue;
    const offendingClauses = cleaned
      .split(/[。；;\n]/)
      .map((s) => s.trim())
      .filter((s) => s.includes(rule.needle));
    const hasUnexplainedLeak = offendingClauses.some((clause) => !LEGIT_CONTEXT_RE.test(clause));
    if (!hasUnexplainedLeak) continue;

    issues.push({
      type: "brand-leak",
      needle: rule.needle,
      detail: `站点「${site.title}」描述中出现非所属品牌词「${rule.needle}」`,
    });
    cleaned = cleaned.replace(rule.stripPattern, "").trim();
    cleaned = cleaned.replace(/[；;，,]+$/, "");
    if (cleaned && !/[。！？.!?]$/.test(cleaned)) {
      cleaned += "。";
    }
  }

  // 2. 同条描述内部重复子句检测（如末尾重复前一句）
  const clauses = cleaned
    .split(/([；;。])/)
    .reduce((acc, part) => {
      if (/^[；;。]$/.test(part) && acc.length > 0) {
        acc[acc.length - 1].punct = part;
      } else if (part.trim()) {
        acc.push({ text: part.trim(), punct: "" });
      }
      return acc;
    }, []);

  if (clauses.length >= 2) {
    const kept = [];
    let removedDup = false;
    for (const c of clauses) {
      const norm = c.text.replace(/[，,、\s]/g, "");
      const isDup =
        norm.length >= 10 &&
        kept.some((prev) => {
          const prevNorm = prev.text.replace(/[，,、\s]/g, "");
          return prevNorm.includes(norm) || norm.includes(prevNorm);
        });
      if (isDup) {
        removedDup = true;
        issues.push({
          type: "self-duplicate-clause",
          detail: `描述内存在重复子句：「${c.text}」`,
        });
      } else {
        kept.push(c);
      }
    }
    if (removedDup) {
      cleaned = kept
        .map((c, idx) => {
          if (idx === kept.length - 1) {
            const p = c.punct && !/[；;]/.test(c.punct) ? c.punct : "。";
            return `${c.text}${p}`;
          }
          return `${c.text}${c.punct || "；"}`;
        })
        .join("");
    }
  }

  return { issues, cleaned };
}

/**
 * 扫描库里存活站点的描述质量：找出描述问题并给出清洗后文本，同时按域名分组找多站点同域。
 * @param dbPath 库路径
 * @param fix 是否修复（默认只扫描）
 * @returns 发现列表与同域分组
 */
export function scanDatabaseQuality(dbPath, { fix = false } = {}) {
  // 库文件不存在必须 fail-closed：--fix 打开不存在的路径会新建空库再报无表，
  // 留下空文件且掩盖路径写错；只读模式虽会抛错，信息也不指向路径问题。
  if (dbPath !== ":memory:" && !existsSync(dbPath)) {
    throw new Error(`数据库文件不存在: ${dbPath}`);
  }
  const db = new DatabaseSync(dbPath, { open: true, readOnly: !fix });
  try {
    const rows = db
      .prepare(
        "SELECT id, title, url, description FROM sites WHERE status='active' AND enabled=1 AND deleted_at IS NULL",
      )
      .all();

    const findings = [];
    const hostGroups = new Map();

    for (const row of rows) {
      const { issues, cleaned } = auditSiteDescription(row);
      if (issues.length > 0) {
        findings.push({
          id: row.id,
          title: row.title,
          url: row.url,
          before: row.description,
          after: cleaned,
          issues,
        });
      }

      try {
        const u = new URL(row.url);
        const host = u.hostname.toLowerCase().replace(/^www\./, "");
        const arr = hostGroups.get(host) || [];
        arr.push({ id: row.id, title: row.title, pathname: u.pathname });
        hostGroups.set(host, arr);
      } catch {
        // ignore invalid url
      }
    }

    const sharedHosts = [...hostGroups.entries()]
      .filter(([, arr]) => arr.length >= 2)
      .sort((a, b) => b[1].length - a[1].length)
      .map(([host, items]) => ({ host, count: items.length, samples: items.slice(0, 5) }));

    let fixedCount = 0;
    if (fix && findings.length > 0) {
      const updateStmt = db.prepare("UPDATE sites SET description = ?, updated_at = ? WHERE id = ?");
      const now = Date.now();
      for (const f of findings) {
        if (f.after && f.after !== f.before) {
          updateStmt.run(f.after, now, f.id);
          fixedCount++;
        }
      }
    }
    // 未修复项：清洗后为空串（整条串台）或与原文相同，--fix 不写库，必须回流退出码，
    // 否则自动化以 exit 0 判清洗完成，脏描述永久漏掉。只读模式下全部 finding 均未修复。
    const unresolvedCount = findings.filter((f) => !f.after || f.after === f.before).length;

    return {
      totalActiveSites: rows.length,
      findingCount: findings.length,
      fixedCount,
      unresolvedCount,
      findings,
      sharedHostCount: sharedHosts.length,
      topSharedHosts: sharedHosts.slice(0, 15),
    };
  } finally {
    db.close();
  }
}

/**
 * 严格解析 CLI 参数（fail-closed）：未知/重复参数、--db 缺值/空值/旗标值一律抛错。
 * 旧解析用 includes/indexOf：`--fix --db` 缺值静默回落默认库并写库、
 * `--db=<path>` 等号形式被忽略扫默认库、`--help`/拼错参数被忽略照常扫库，
 * 自动化会把写错的库当清洗完成。--db 只在完全未传时才用默认路径。
 */
export function parseMetadataQualityArgs(args) {
  const opts = { fix: false, json: false, help: false, dbPath: null };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const eq = arg.startsWith("--db=") ? arg.slice("--db=".length) : null;
    const name = eq !== null ? "--db" : arg;
    if (!["--fix", "--json", "--help", "--db"].includes(name)) {
      throw new Error(`未知参数: ${arg}`);
    }
    if (seen.has(name)) throw new Error(`重复参数: ${name}`);
    seen.add(name);
    if (name === "--db") {
      const value = eq !== null ? eq : args[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("--db 缺少路径值");
      }
      opts.dbPath = resolve(value);
    } else {
      opts[name.slice(2)] = true;
    }
  }
  if (!opts.dbPath) opts.dbPath = resolve(process.cwd(), "data/navhub.db");
  return opts;
}

const isCli =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCli) {
  let opts;
  try {
    opts = parseMetadataQualityArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[site-metadata-quality] ${err.message}`);
    console.error("用法: node scripts/check-site-metadata-quality.mjs [--json] [--fix] [--db <path>]");
    process.exit(2);
  }
  if (opts.help) {
    console.log("用法: node scripts/check-site-metadata-quality.mjs [--json] [--fix] [--db <path>]");
    process.exit(0);
  }
  const { fix, json, dbPath } = opts;

  const report = scanDatabaseQuality(dbPath, { fix });
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `[site-metadata-quality] scanned ${report.totalActiveSites} active sites | findings=${report.findingCount} | fixed=${report.fixedCount} | unresolved=${report.unresolvedCount} | sharedHosts=${report.sharedHostCount}`,
    );
    for (const f of report.findings) {
      console.log(`- [${f.title}] (${f.url})`);
      for (const issue of f.issues) console.log(`    * ${issue.type}: ${issue.detail}`);
      console.log(`    before: ${f.before}`);
      console.log(`    after : ${f.after}`);
    }
  }
  // 只读有 finding 即报警；--fix 后仍有未修复项（需人工补写描述）同样 fail-closed。
  if (report.findingCount > 0 && (!fix || report.unresolvedCount > 0)) {
    process.exitCode = 1;
  }
}
