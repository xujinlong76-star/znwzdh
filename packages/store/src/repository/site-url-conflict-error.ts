// 自 sites.ts 抽出（file-line-ratchet 巨型文件止增殖）：纯常量/类型/纯函数，行为不变。
/**
 * 站点去重守卫（2026-12-02 去重 v4）。
 *
 * sites 只有精确 URL 部分唯一索引，www/裸域、http/https、尾斜杠、跟踪参数
 * 变体能绕过它重复入库（实况盘点键相等 22 组）。守卫在写入边界按
 * siteDedupeKey 归一化查冲突：与存量活跃站同键即拒绝，并带回已存在站点
 * 的 id/URL/标题，调用方据此提示「已收录」或转合并。DB 侧另有部分唯一
 * 索引 sites_url_key_uniq 兜底（v4 迁移创建）；本守卫负责给出可读错误，
 * 并在索引未建成的库上继续生效。合法同域多站（不同子域/路径/query、
 * github.io 不同租户）键不同，不受影响。
 */
export class SiteUrlConflictError extends Error {
  readonly existingSiteId: string;
  readonly existingUrl: string;
  readonly existingTitle: string;
  readonly urlKey: string;

  constructor(existing: { id: string; url: string; title: string }, urlKey: string) {
    super(`该站点已收录（与「${existing.title}」${existing.url} 为同一站点）`);
    this.name = "SiteUrlConflictError";
    this.existingSiteId = existing.id;
    this.existingUrl = existing.url;
    this.existingTitle = existing.title;
    this.urlKey = urlKey;
  }
}
