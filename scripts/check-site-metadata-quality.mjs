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
 *   node scripts/check-site-metadata-quality.mjs --check      # 门禁：findings 与同名异域 dupTitle 超阈值即 exit 1
 *
 * dupTitles 门禁口径（2026-12-15）：同名异域（同一标题、不同域名）是产品多域名
 * 覆盖（如 xmind.com / xmind.cn），不算重复，只报告；**同名同注册域的多个 URL**
 * 才是真重复，纳入 --check 阈值。阈值集中在 DEFAULT_TITLE_DUP_LIMIT，改阈值须改测试。
 */
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** --check 门禁：同名同注册域（真重复）标题组数上限；0 = 不允许真重复。 */
export const DEFAULT_TITLE_DUP_LIMIT = 0;

/** 取 URL 的注册主域（去 www，取最后两段；IP/异常返回整 host），用于判定同名同域真重复。 */
export function registrableHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    const parts = host.split(".");
    // eTLD+1：对常见二级公共后缀（com.cn / org.cn / net.cn / gov.cn / edu.cn / co.uk 等）取最后三段，
    // 否则取最后两段。避免把 internlm.intern-ai.org.cn 与 intern-ai.org.cn 误判成同域。
    const SECOND_LEVEL_SUFFIX = new Set(["com", "org", "net", "gov", "edu", "co", "ac"]);
    if (parts.length >= 3 && SECOND_LEVEL_SUFFIX.has(parts[parts.length - 2])) {
      return parts.slice(-3).join(".");
    }
    return parts.length >= 2 ? parts.slice(-2).join(".") : host;
  } catch {
    return "";
  }
}

/** 从 scanDatabaseQuality 的报告里筛出「同名同注册域」的真重复标题组。 */
export function countTrueDuplicateTitles(report) {
  return (report.duplicateTitleGroups ?? []).filter((g) => {
    const hosts = (g.items ?? []).map((i) => registrableHost(i.url));
    return new Set(hosts).size < hosts.length;
  }).length;
}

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
  const db = new DatabaseSync(dbPath, { open: true, readOnly: !fix });
  try {
    const rows = db
      .prepare(
        "SELECT id, title, url, description FROM sites WHERE status='active' AND enabled=1 AND deleted_at IS NULL",
      )
      .all();

    const findings = [];
    const hostGroups = new Map();
    const titleGroups = new Map();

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

      const normTitle = (row.title || "").replace(/\s+/g, "").toLowerCase();
      if (normTitle.length >= 2) {
        const tArr = titleGroups.get(normTitle) || [];
        tArr.push({ id: row.id, title: row.title, url: row.url });
        titleGroups.set(normTitle, tArr);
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

    const duplicateTitleGroups = [...titleGroups.entries()]
      .filter(([, arr]) => arr.length >= 2)
      .sort((a, b) => b[1].length - a[1].length)
      .map(([normTitle, items]) => ({ normTitle, count: items.length, items }));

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

    return {
      totalActiveSites: rows.length,
      findingCount: findings.length,
      fixedCount,
      findings,
      sharedHostCount: sharedHosts.length,
      topSharedHosts: sharedHosts.slice(0, 15),
      duplicateTitleGroupCount: duplicateTitleGroups.length,
      duplicateTitleGroups: duplicateTitleGroups.slice(0, 30),
    };
  } finally {
    db.close();
  }
}

const isCli =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isCli) {
  const args = process.argv.slice(2);
  const fix = args.includes("--fix");
  const json = args.includes("--json");
  const asCheck = args.includes("--check");
  const dupLimitArg = args.find((a) => a.startsWith("--dup-limit="));
  const dupLimit = dupLimitArg
    ? Number(dupLimitArg.slice("--dup-limit=".length))
    : DEFAULT_TITLE_DUP_LIMIT;
  const dbIdx = args.indexOf("--db");
  const dbPath =
    dbIdx >= 0 && args[dbIdx + 1]
      ? resolve(args[dbIdx + 1])
      : resolve(process.cwd(), "data/navhub.db");

  const report = scanDatabaseQuality(dbPath, { fix });
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `[site-metadata-quality] scanned ${report.totalActiveSites} active sites | findings=${report.findingCount} | fixed=${report.fixedCount} | sharedHosts=${report.sharedHostCount} | dupTitles=${report.duplicateTitleGroupCount}`,
    );
    for (const f of report.findings) {
      console.log(`- [${f.title}] (${f.url})`);
      for (const issue of f.issues) console.log(`    * ${issue.type}: ${issue.detail}`);
      console.log(`    before: ${f.before}`);
      console.log(`    after : ${f.after}`);
    }
  }
  if (!fix && report.findingCount > 0) {
    process.exitCode = 1;
  } else if (asCheck) {
    const trueDups = countTrueDuplicateTitles(report);
    const problems = [];
    if (report.findingCount > 0) problems.push(`描述质检 findings=${report.findingCount} > 0`);
    if (trueDups > dupLimit)
      problems.push(`同名同注册域真重复标题组 ${trueDups} > 上限 ${dupLimit}（同名异域的 ${report.duplicateTitleGroupCount} 组仅报告，不判红）`);
    if (problems.length) {
      console.error("[site-metadata-quality] ❌ 门禁未通过：");
      for (const p of problems) console.error("  - " + p);
      process.exitCode = 1;
    } else {
      console.log(
        `[site-metadata-quality] ✅ 门禁通过：findings=0｜同名异域 dupTitles=${report.duplicateTitleGroupCount}（仅报告）｜同名同域真重复=${trueDups}（上限 ${dupLimit}）`,
      );
    }
  }
}
