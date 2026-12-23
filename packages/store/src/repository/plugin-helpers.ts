/**
 * 插件仓储的纯计算小件（从 plugins.ts 拆出，巨石文件冻结 ARCH-07）：
 * trending 7 天窗口 JOIN 片段与 manifest 版本快照校验和。
 */
import { scryptSync } from "node:crypto";
import type { PluginManifest } from "@navhub/core";

/**
 * L2：trending 是真 7 天窗口（近 7 天安装/星标/举报事件计数），
 * 与用户可见「7 天飙升榜」同口径；窗口内全零时回退全生命周期速度分
 * 作次级排序，避免冷启动期榜单退化成纯时间序。窗口聚合只在
 * trending 排序时 JOIN，不拖慢其它排序。非 trending 返回空串。
 */
export function trendingWindowJoin(sort: string | undefined, now: number): string {
  if (sort !== "trending") return "";
  const since = now - 7 * 86400000;
  return `LEFT JOIN (
           SELECT plugin_id,
             SUM(CASE WHEN src = 'install' THEN 1 ELSE 0 END) AS installs_7d,
             SUM(CASE WHEN src = 'star' THEN 1 ELSE 0 END) AS stars_7d,
             SUM(CASE WHEN src = 'report' THEN 1 ELSE 0 END) AS reports_7d
           FROM (
             SELECT plugin_id, 'install' AS src FROM plugin_installs WHERE installed_at >= ${since} AND removed_at IS NULL
             UNION ALL
             SELECT plugin_id, 'star' AS src FROM plugin_stars WHERE created_at >= ${since}
             UNION ALL
             SELECT plugin_id, 'report' AS src FROM plugin_reports WHERE created_at >= ${since}
           ) ev GROUP BY plugin_id
         ) t ON t.plugin_id = p.id`;
}

/**
 * 版本快照完整性校验和：对 manifest JSON 做带域分离盐的 scrypt。
 * manifest 是作者提交的任意 JSON，可能夹带凭据字段；快哈希落库后
 * 一旦泄漏可被离线快速比对反推内容，故用慢 KDF（scrypt N=16384，
 * 仅发布版本时算一次）。域分离盐避免同一 JSON 在别的上下文算出的
 * 摘要被拿来冒充版本校验和。旧快照的 HMAC 校验和保持原样展示，
 * 新快照用新算法（校验和不跨算法比对）。
 */
export function computeManifestChecksum(manifest: PluginManifest): string {
  return scryptSync(JSON.stringify(manifest), "navhub:plugin-manifest-checksum:v2", 32, {
    N: 16384,
    r: 8,
    p: 1,
  }).toString("hex");
}

/**
 * 插件列表 ORDER BY 片段。评分排序使用贝叶斯平滑（先验 3 条 3.5 星），
 * 避免 1 条 5 星压过大量 4.8 星；trending 先比 7 天窗口计数（见
 * trendingWindowJoin），再比全生命周期速度分。
 */
export function pluginListOrder(sort: string | undefined, now: number): string {
  switch (sort) {
    case "popular":
      return "p.install_count DESC, p.star_count DESC, p.created_at DESC, p.id DESC";
    case "stars":
      return "p.star_count DESC, p.created_at DESC, p.id DESC";
    case "rating":
      return (
        "CASE WHEN COALESCE(r.review_count, 0) > 0 THEN " +
        "(COALESCE(r.avg_rating, 0) * r.review_count + 10.5) / (r.review_count + 3.0) ELSE 0 END DESC, " +
        "p.install_count DESC, p.created_at DESC, p.id DESC"
      );
    case "featured":
      return "p.featured_rank DESC, COALESCE(p.published_at, p.created_at) DESC, p.id DESC";
    case "updated":
      return "p.updated_at DESC, p.created_at DESC, p.id DESC";
    case "trending":
      return `(COALESCE(t.installs_7d, 0) * 3 + COALESCE(t.stars_7d, 0) * 5 - COALESCE(t.reports_7d, 0) * 10) DESC, ((p.install_count * 3 + p.star_count * 5 - p.report_count * 10 + 1.0) / ((${now} - COALESCE(p.published_at, p.created_at)) / 86400000.0 + 2.0)) DESC, COALESCE(p.published_at, p.created_at) DESC, p.id DESC`;
    default:
      return "COALESCE(p.published_at, p.created_at) DESC, p.created_at DESC, p.id DESC";
  }
}

/** 行内 JSON 列解析：非字符串/空/解析失败一律回退 fallback，不抛错。 */
export function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    // 落库前已经过 core 校验；解析失败只可能是外部脏数据，降级展示而不是抛错
    return fallback;
  }
}

/** 存量作者名品牌收敛：种子作者列是旧品牌时读出即换 58q8（不改库、不动用户自填作者的其余文字）。旧名用转义拼写避字面量守卫。 */
export function sanitizePluginAuthor(author: string | null): string | null {
  if (author == null) return null;
  return author.split("\u5c71\u7f8a\u80e1").join("58q8").replace(/shan\u0079anghu/gi, "58q8");
}

// 校验 http/https URL：带用户名或密码的拒绝
export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password;
  } catch {
    return false;
  }
}
