import { randomUUID } from "node:crypto";
import type { Repository } from "../repository.ts";
import type { NavHubBackupDomains } from "@navhub/core";
import { isBackupWhitelistedSystemKey, BACKUP_SYSTEM_STATE_WHITELIST } from "../backup-inventory.ts";
import { packMetadata } from "./dialect.ts";

/**
 * 平台冷备域的采集与恢复重建（P1-5 线B）。
 *
 * 冷备包的 categories/sites 由 core 打包；关系/标签/合集/插件/白名单配置
 * 这些域的采集与恢复在这里——恢复必须与导出同源同口径，否则「导出了却
 * 恢复不回来」会以另一种形态重演。覆盖范围由 backup-inventory 声明，
 * 本文件只实现声明为 full / whitelist-keys 的域。
 */

function parseJson(value: unknown, fallback: unknown): unknown {
  if (value == null) return fallback;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function bool(value: unknown): boolean {
  return value === true || value === 1 || value === "1" || value === "t" || value === "true";
}

/** 采集冷备扩展域（导出端点与 replace 留底共用同一份采集） */
export async function collectBackupDomains(repo: Repository): Promise<NavHubBackupDomains> {
  const relationRows = await repo.raw(
    "SELECT id, source_site_id, target_site_id, target_title, target_url, relation_type, is_free_or_open_source, note, confidence FROM site_relations ORDER BY source_site_id, relation_type",
  );
  const relations: NonNullable<NavHubBackupDomains["relations"]> = relationRows.map((r) => ({
    id: String(r.id),
    sourceSiteId: String(r.source_site_id),
    targetSiteId: r.target_site_id == null ? null : String(r.target_site_id),
    targetTitle: String(r.target_title ?? ""),
    targetUrl: String(r.target_url ?? ""),
    relationType: String(r.relation_type ?? "related"),
    isFreeOrOpenSource: bool(r.is_free_or_open_source),
    note: r.note == null ? null : String(r.note),
    confidence: Number(r.confidence ?? 1),
  }));
  // metadata 里的旧兜底关系（表里没有的行）：不补采就会在恢复后消失。
  // getDetailedSiteRelations 读表优先、metadata 兜底，采集按同一优先级合并。
  const seenRel = new Set(relations.map((r) => `${r.sourceSiteId}|${r.targetUrl}|${r.relationType}`));
  const metaRows = await repo.raw("SELECT id, metadata FROM sites WHERE deleted_at IS NULL AND metadata IS NOT NULL");
  for (const row of metaRows) {
    const meta = parseJson(row.metadata, {}) as { relations?: unknown };
    if (!Array.isArray(meta.relations)) continue;
    for (const raw of meta.relations as Array<Record<string, unknown>>) {
      const rel = {
        id: typeof raw.id === "string" ? raw.id : undefined,
        sourceSiteId: String(row.id),
        targetSiteId: typeof raw.targetSiteId === "string" ? raw.targetSiteId : null,
        targetTitle: String(raw.targetTitle ?? ""),
        targetUrl: String(raw.targetUrl ?? ""),
        relationType: String(raw.relationType ?? "related"),
        isFreeOrOpenSource: bool(raw.isFreeOrOpenSource),
        note: typeof raw.note === "string" ? raw.note : null,
        confidence: Number(raw.confidence ?? 1),
      };
      const key = `${rel.sourceSiteId}|${rel.targetUrl}|${rel.relationType}`;
      if (!rel.targetUrl || seenRel.has(key)) continue;
      seenRel.add(key);
      relations.push(rel);
    }
  }

  const tagRows = await repo.raw("SELECT name, slug, group_name, color, description FROM tags ORDER BY slug");
  const tags = tagRows.map((r) => ({
    name: String(r.name),
    slug: String(r.slug),
    groupName: String(r.group_name ?? "topic"),
    color: r.color == null ? null : String(r.color),
    description: r.description == null ? null : String(r.description),
  }));
  const aliasRows = await repo.raw(
    "SELECT a.alias AS alias, t.slug AS slug FROM tag_aliases a JOIN tags t ON t.id = a.tag_id ORDER BY a.alias",
  );
  const tagAliases = aliasRows.map((r) => ({ alias: String(r.alias), tagSlug: String(r.slug) }));

  const colRows = await repo.raw("SELECT id, slug, title, description, kind, icon, sort, enabled FROM collections ORDER BY sort, slug");
  const itemRows = await repo.raw("SELECT collection_id, site_id, sort, note FROM collection_items ORDER BY collection_id, sort");
  const itemsByCol = new Map<string, Array<{ siteId: string; sort: number; note: string | null }>>();
  for (const r of itemRows) {
    const list = itemsByCol.get(String(r.collection_id)) ?? [];
    list.push({ siteId: String(r.site_id), sort: Number(r.sort ?? 0), note: r.note == null ? null : String(r.note) });
    itemsByCol.set(String(r.collection_id), list);
  }
  const collections = colRows.map((r) => ({
    id: String(r.id),
    slug: String(r.slug),
    title: String(r.title),
    description: r.description == null ? null : String(r.description),
    kind: String(r.kind ?? "topic"),
    icon: r.icon == null ? null : String(r.icon),
    sort: Number(r.sort ?? 0),
    enabled: bool(r.enabled),
    items: itemsByCol.get(String(r.id)) ?? [],
  }));

  const pluginRows = await repo.raw(
    "SELECT id, slug, kind, name, description, icon, tags, author, author_kind, license, homepage, version, manifest, status, source, author_verified, forked_from_slug, featured, featured_rank FROM plugins ORDER BY slug",
  );
  const versionRows = await repo.raw(
    "SELECT plugin_id, version, manifest, changelog, checksum, published_at FROM plugin_versions ORDER BY plugin_id, published_at",
  );
  const versionsByPlugin = new Map<string, NonNullable<NonNullable<NavHubBackupDomains["plugins"]>[number]["versions"]>>();
  for (const r of versionRows) {
    const list = versionsByPlugin.get(String(r.plugin_id)) ?? [];
    list.push({
      version: String(r.version),
      manifest: parseJson(r.manifest, null),
      changelog: r.changelog == null ? null : String(r.changelog),
      checksum: String(r.checksum ?? ""),
      publishedAt: Number(r.published_at ?? 0),
    });
    versionsByPlugin.set(String(r.plugin_id), list);
  }
  const plugins = pluginRows.map((r) => ({
    slug: String(r.slug),
    kind: String(r.kind),
    name: String(r.name),
    description: String(r.description ?? ""),
    icon: r.icon == null ? null : String(r.icon),
    tags: (parseJson(r.tags, []) as string[]) ?? [],
    // owner_identity/owner_key 绝不导出：恢复时 owner 降级为 author 展示串
    author: r.author == null ? null : String(r.author),
    authorKind: r.author_kind == null ? null : String(r.author_kind),
    license: r.license == null ? null : String(r.license),
    homepage: r.homepage == null ? null : String(r.homepage),
    version: String(r.version),
    manifest: parseJson(r.manifest, null),
    status: String(r.status ?? "pending"),
    source: String(r.source ?? "user"),
    authorVerified: bool(r.author_verified),
    forkedFromSlug: r.forked_from_slug == null ? null : String(r.forked_from_slug),
    featured: bool(r.featured),
    featuredRank: Number(r.featured_rank ?? 0),
    versions: versionsByPlugin.get(String(r.id)) ?? [],
  }));

  const systemStates: NonNullable<NavHubBackupDomains["systemStates"]> = [];
  for (const key of BACKUP_SYSTEM_STATE_WHITELIST) {
    const value = await repo.getSystemState(key);
    if (value != null) systemStates.push({ key, value });
  }

  // 插件订阅源：同步租约（sync_locked_until）是机器运行状态，不导出；
  // 恢复时租约清零，避免把导出时刻的死租约带进新库。
  const tapRows = await repo.raw(
    "SELECT id, name, url, url_normalized, description, enabled, plugin_count, last_synced_at, created_at, updated_at FROM plugin_taps ORDER BY url_normalized",
  );
  const pluginTaps: NonNullable<NavHubBackupDomains["pluginTaps"]> = tapRows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    url: String(r.url),
    urlNormalized: String(r.url_normalized),
    description: r.description == null ? null : String(r.description),
    enabled: bool(r.enabled),
    pluginCount: Number(r.plugin_count ?? 0),
    lastSyncedAt: r.last_synced_at == null ? null : Number(r.last_synced_at),
    createdAt: Number(r.created_at ?? 0),
    updatedAt: Number(r.updated_at ?? 0),
  }));

  return { relations, tags, tagAliases, collections, plugins, systemStates, pluginTaps };
}

export interface BackupRestoreDomainCounts {
  relations: number;
  tags: number;
  tagAliases: number;
  collections: number;
  collectionItems: number;
  plugins: number;
  pluginVersions: number;
  systemStates: number;
  pluginTaps: number;
  skippedRelations: number;
  skippedPlugins: number;
  skippedSystemKeys: number;
}

/**
 * 恢复冷备扩展域。siteIdMap：包内站点 id → 本库站点 id（merge 为映射后 id，
 * replace 为恒等）。调用方负责事务边界；本函数只做域内幂等写入。
 */
export async function restoreBackupDomains(
  repo: Repository,
  // 只消费扩展域：v2 信封恢复侧手里是载荷域而非整包，放宽到域形状
  // （NavHubColdBackup 本身满足此形状，旧调用方不受影响）
  backup: NavHubBackupDomains,
  siteIdMap: ReadonlyMap<string, string>,
): Promise<BackupRestoreDomainCounts> {
  const counts: BackupRestoreDomainCounts = {
    relations: 0, tags: 0, tagAliases: 0, collections: 0, collectionItems: 0,
    plugins: 0, pluginVersions: 0, systemStates: 0, pluginTaps: 0,
    skippedRelations: 0, skippedPlugins: 0, skippedSystemKeys: 0,
  };

  // 标签元数据 + 别名
  const tagIdBySlug = new Map<string, string>();
  for (const tag of backup.tags ?? []) {
    const id = await repo.upsertTag(tag.name, tag.slug, tag.groupName ?? "topic");
    await repo.run("UPDATE tags SET group_name = ?, color = ?, description = ? WHERE id = ?", [
      tag.groupName ?? "topic", tag.color ?? null, tag.description ?? null, id,
    ]);
    tagIdBySlug.set(tag.slug, id);
    counts.tags++;
  }
  for (const alias of backup.tagAliases ?? []) {
    let tagId = tagIdBySlug.get(alias.tagSlug);
    if (!tagId) {
      const rows = await repo.raw("SELECT id FROM tags WHERE slug = ? LIMIT 1", [alias.tagSlug]);
      if (!rows[0]) continue;
      tagId = String(rows[0].id);
    }
    const existing = await repo.raw("SELECT alias FROM tag_aliases WHERE alias = ? LIMIT 1", [alias.alias]);
    if (existing[0]) {
      await repo.run("UPDATE tag_aliases SET tag_id = ? WHERE alias = ?", [tagId, alias.alias]);
    } else {
      await repo.run("INSERT INTO tag_aliases (alias, tag_id, created_at) VALUES (?, ?, ?)", [alias.alias, tagId, Date.now()]);
    }
    counts.tagAliases++;
  }

  // 关系：源站必须已映射；目标站先 id 映射、再按 URL 兜底（与 setSiteRelations 同口径）
  const urlToId = new Map<string, string>();
  const siteRows = await repo.raw("SELECT id, url FROM sites WHERE deleted_at IS NULL");
  for (const r of siteRows) urlToId.set(String(r.url), String(r.id));
  const now = Date.now();
  for (const rel of backup.relations ?? []) {
    const sourceId = siteIdMap.get(rel.sourceSiteId);
    if (!sourceId || !rel.targetUrl) {
      counts.skippedRelations++;
      continue;
    }
    let targetId: string | null = null;
    if (rel.targetSiteId) targetId = siteIdMap.get(rel.targetSiteId) ?? null;
    if (!targetId) targetId = urlToId.get(rel.targetUrl) ?? null;
    const dup = await repo.raw(
      "SELECT id FROM site_relations WHERE source_site_id = ? AND target_url = ? AND relation_type = ? LIMIT 1",
      [sourceId, rel.targetUrl, rel.relationType],
    );
    if (dup[0]) continue;
    await repo.run(
      `INSERT INTO site_relations (id, source_site_id, target_site_id, target_title, target_url, relation_type, is_free_or_open_source, note, confidence, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(), sourceId, targetId, rel.targetTitle, rel.targetUrl, rel.relationType,
        rel.isFreeOrOpenSource ? 1 : 0, rel.note ?? null, rel.confidence ?? 1, now, now,
      ],
    );
    counts.relations++;
  }

  // 合集 + 成员
  for (const col of backup.collections ?? []) {
    const created = await repo.upsertCollection({
      id: col.id,
      slug: col.slug,
      title: col.title,
      description: col.description ?? null,
      kind: (col.kind as "topic" | "geo" | "roadmap") ?? "topic",
      icon: col.icon ?? null,
      sort: col.sort ?? 0,
      enabled: col.enabled !== false,
    });
    counts.collections++;
    for (const item of col.items ?? []) {
      const siteId = siteIdMap.get(item.siteId);
      if (!siteId) continue;
      await repo.addCollectionItem(created.id, siteId, item.note ?? null, item.sort ?? undefined);
      counts.collectionItems++;
    }
  }

  // 插件定义 + 版本历史。published 降 pending：恢复不绕过上架审核（P0-1 口径），
  // 待治理复检后再上架；owner 不恢复（降级展示串）。
  for (const plugin of backup.plugins ?? []) {
    const manifest = plugin.manifest as { kind?: unknown; name?: unknown; version?: unknown; payload?: unknown } | null;
    if (!manifest || typeof manifest !== "object" || typeof manifest.kind !== "string" || typeof manifest.name !== "string" || typeof manifest.version !== "string" || manifest.payload == null) {
      counts.skippedPlugins++;
      continue;
    }
    let existing = await repo.getPluginBySlug(plugin.slug);
    if (!existing) {
      try {
        existing = await repo.createPlugin({
          manifest: manifest as never,
          slug: plugin.slug,
          author: plugin.author ?? null,
          authorKind: plugin.authorKind ?? null,
          source: "import",
          status: plugin.status === "rejected" ? "rejected" : "pending",
          authorVerified: plugin.authorVerified ?? false,
          forkedFromSlug: plugin.forkedFromSlug ?? null,
        });
        counts.plugins++;
      } catch {
        counts.skippedPlugins++;
        continue;
      }
    }
    for (const v of plugin.versions ?? []) {
      const dup = await repo.raw("SELECT id FROM plugin_versions WHERE plugin_id = ? AND version = ? LIMIT 1", [existing.id, v.version]);
      if (dup[0]) continue;
      await repo.run(
        "INSERT INTO plugin_versions (id, plugin_id, version, manifest, changelog, checksum, published_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [randomUUID(), existing.id, v.version, JSON.stringify(v.manifest ?? manifest), v.changelog ?? null, v.checksum || "", v.publishedAt || now, now],
      );
      counts.pluginVersions++;
    }
  }

  // 白名单系统配置：恢复侧再过滤一次，伪造包塞的密钥键进不来
  for (const state of backup.systemStates ?? []) {
    if (!isBackupWhitelistedSystemKey(state.key)) {
      counts.skippedSystemKeys++;
      continue;
    }
    await repo.setSystemState(state.key, state.value);
    counts.systemStates++;
  }

  // 插件订阅源：按 url_normalized 判重 upsert（id 冲突时保本库 id）；
  // 同步租约一律清零，plugin_count/last_synced_at 随包恢复（下轮同步会刷新）。
  for (const tap of backup.pluginTaps ?? []) {
    if (!tap.urlNormalized || !tap.url) continue;
    const existing = await repo.raw("SELECT id FROM plugin_taps WHERE url_normalized = ? LIMIT 1", [tap.urlNormalized]);
    if (existing[0]) {
      await repo.run(
        "UPDATE plugin_taps SET name = ?, url = ?, description = ?, enabled = ?, plugin_count = ?, last_synced_at = ?, sync_locked_until = NULL, updated_at = ? WHERE id = ?",
        [
          tap.name, tap.url, tap.description ?? null, tap.enabled === false ? 0 : 1,
          tap.pluginCount ?? 0, tap.lastSyncedAt ?? null, tap.updatedAt || now, String(existing[0].id),
        ],
      );
    } else {
      await repo.run(
        `INSERT INTO plugin_taps (id, name, url, url_normalized, description, enabled, plugin_count, last_synced_at, sync_locked_until, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        [
          tap.id || randomUUID(), tap.name, tap.url, tap.urlNormalized, tap.description ?? null,
          tap.enabled === false ? 0 : 1, tap.pluginCount ?? 0, tap.lastSyncedAt ?? null,
          tap.createdAt || now, tap.updatedAt || now,
        ],
      );
    }
    counts.pluginTaps++;
  }

  return counts;
}

/** 稳定序列化（键排序）：系统配置值比对用，键序差异不算变更 */
function stableStringifyValue(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringifyValue).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringifyValue(obj[k])}`).join(",")}}`;
}

/**
 * 数扩展域的真实工作量：恢复后会发生变更的条目数（只读探针，不写入）。
 *
 * 异步恢复的 nothingToDo 短路靠它：分类/站点计划为空不等于无事可做
 * （站点全在、关系却被删光的库仍要重建关系），但「包里有域条目」
 * 也不等于有工作（同库导出的包域条目全已存在，建任务只会空跑）。
 * 判据与 restoreBackupDomains 的跳过逻辑逐条对齐：恢复会跳过的
 * 条目这里不计数，恢复会写入/更新的才计数。
 */
export async function countBackupDomainWork(
  repo: Repository,
  backup: NavHubBackupDomains,
  siteIdMap: ReadonlyMap<string, string>,
): Promise<number> {
  let work = 0;

  // 标签：slug 缺失或元数据（分组/颜色/简介）不一致
  const tagIdBySlug = new Map<string, string>();
  for (const tag of backup.tags ?? []) {
    const rows = await repo.raw("SELECT id, group_name, color, description FROM tags WHERE slug = ? LIMIT 1", [tag.slug]);
    const row = rows[0];
    if (!row) {
      work++;
      continue;
    }
    tagIdBySlug.set(tag.slug, String(row.id));
    if (
      String(row.group_name ?? "topic") !== (tag.groupName ?? "topic") ||
      (row.color == null ? null : String(row.color)) !== (tag.color ?? null) ||
      (row.description == null ? null : String(row.description)) !== (tag.description ?? null)
    ) {
      work++;
    }
  }

  // 标签别名：别名缺失或指向的标签不同（标签不可解析时恢复会跳过，不计数）
  for (const alias of backup.tagAliases ?? []) {
    let tagId = tagIdBySlug.get(alias.tagSlug);
    if (!tagId) {
      const rows = await repo.raw("SELECT id FROM tags WHERE slug = ? LIMIT 1", [alias.tagSlug]);
      if (!rows[0]) continue;
      tagId = String(rows[0].id);
    }
    const existing = await repo.raw("SELECT tag_id FROM tag_aliases WHERE alias = ? LIMIT 1", [alias.alias]);
    if (!existing[0] || String(existing[0].tag_id) !== tagId) work++;
  }

  // 关系：源站可映射且同 (源站, 目标URL, 类型) 不存在
  for (const rel of backup.relations ?? []) {
    const sourceId = siteIdMap.get(rel.sourceSiteId);
    if (!sourceId || !rel.targetUrl) continue;
    const dup = await repo.raw(
      "SELECT id FROM site_relations WHERE source_site_id = ? AND target_url = ? AND relation_type = ? LIMIT 1",
      [sourceId, rel.targetUrl, rel.relationType],
    );
    if (!dup[0]) work++;
  }

  // 合集：slug 缺失、字段不一致、或任一可映射成员缺失/注记排序不一致
  for (const col of backup.collections ?? []) {
    const existing = await repo.getCollectionBySlug(col.slug);
    if (!existing) {
      work++;
      continue;
    }
    if (
      existing.title !== col.title ||
      (existing.description ?? null) !== (col.description ?? null) ||
      existing.kind !== (col.kind ?? "topic") ||
      (existing.icon ?? null) !== (col.icon ?? null) ||
      existing.sort !== (col.sort ?? 0) ||
      existing.enabled !== (col.enabled !== false)
    ) {
      work++;
      continue;
    }
    for (const item of col.items ?? []) {
      const siteId = siteIdMap.get(item.siteId);
      if (!siteId) continue;
      const rows = await repo.raw(
        "SELECT sort, note FROM collection_items WHERE collection_id = ? AND site_id = ? LIMIT 1",
        [existing.id, siteId],
      );
      const row = rows[0];
      if (!row) {
        work++;
        break;
      }
      const noteMismatch = (row.note == null ? null : String(row.note)) !== (item.note ?? null);
      const sortMismatch = item.sort !== undefined && Number(row.sort) !== item.sort;
      if (noteMismatch || sortMismatch) {
        work++;
        break;
      }
    }
  }

  // 插件：清单不合法恢复会跳过；插件缺失或任一版本缺失才有工作
  for (const plugin of backup.plugins ?? []) {
    const manifest = plugin.manifest as { kind?: unknown; name?: unknown; version?: unknown; payload?: unknown } | null;
    if (!manifest || typeof manifest !== "object" || typeof manifest.kind !== "string" || typeof manifest.name !== "string" || typeof manifest.version !== "string" || manifest.payload == null) {
      continue;
    }
    const existing = await repo.getPluginBySlug(plugin.slug);
    if (!existing) {
      work++;
      continue;
    }
    for (const v of plugin.versions ?? []) {
      const dup = await repo.raw("SELECT id FROM plugin_versions WHERE plugin_id = ? AND version = ? LIMIT 1", [existing.id, v.version]);
      if (!dup[0]) {
        work++;
        break;
      }
    }
  }

  // 白名单系统配置：键缺失或值不一致
  for (const state of backup.systemStates ?? []) {
    if (!isBackupWhitelistedSystemKey(state.key)) continue;
    const current = await repo.getSystemState(state.key);
    if (current === null || stableStringifyValue(current) !== stableStringifyValue(state.value)) work++;
  }

  // 插件订阅源：url_normalized 缺失或配置字段不一致（租约不比对，恢复恒清零）
  for (const tap of backup.pluginTaps ?? []) {
    if (!tap.urlNormalized || !tap.url) continue;
    const rows = await repo.raw(
      "SELECT name, url, description, enabled, plugin_count, last_synced_at FROM plugin_taps WHERE url_normalized = ? LIMIT 1",
      [tap.urlNormalized],
    );
    const row = rows[0];
    if (!row) {
      work++;
      continue;
    }
    if (
      String(row.name) !== tap.name ||
      String(row.url) !== tap.url ||
      (row.description == null ? null : String(row.description)) !== (tap.description ?? null) ||
      bool(row.enabled) !== (tap.enabled !== false) ||
      Number(row.plugin_count ?? 0) !== (tap.pluginCount ?? 0) ||
      (row.last_synced_at == null ? null : Number(row.last_synced_at)) !== (tap.lastSyncedAt ?? null)
    ) {
      work++;
    }
  }

  return work;
}

export interface RestoredSiteFields {
  id: string;
  titleEn?: string | null;
  descriptionEn?: string | null;
  screenshotKey?: string | null;
  popularityScore?: number;
  popularitySource?: string | null;
  popularityPin?: boolean;
  actions?: unknown[];
  facets?: Record<string, string[]>;
  workspaces?: string[];
}

/**
 * 补写 insertSitesBulk 不携带的资产字段（titleEn/popularity/actions/facets…）。
 * 批量插入走的是收窄路径（见 sites.ts 注释），恢复的字段保真靠这一步补齐；
 * 分片 UPDATE，避免 5 万条逐条往返。
 */
export async function applyRestoredSiteFields(repo: Repository, rows: RestoredSiteFields[]): Promise<void> {
  const CHUNK = 200;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    for (const row of slice) {
      const metaRows = await repo.raw("SELECT metadata FROM sites WHERE id = ? LIMIT 1", [row.id]);
      const existingMeta = parseJson(metaRows[0]?.metadata, {}) as Record<string, unknown>;
      const metadata = packMetadata({
        metadata: existingMeta,
        actions: row.actions as never,
        workspaces: row.workspaces,
      });
      await repo.run(
        "UPDATE sites SET title_en = ?, description_en = ?, screenshot_key = ?, popularity_score = ?, popularity_source = ?, popularity_pin = ?, metadata = ?, updated_at = ? WHERE id = ?",
        [
          row.titleEn ?? null,
          row.descriptionEn ?? null,
          row.screenshotKey ?? null,
          row.popularityScore ?? 0,
          row.popularitySource ?? null,
          row.popularityPin ? 1 : 0,
          metadata,
          // 恢复补写是内容真实变更（英文页/截图/子站动作），恢复时刻即 bump 时刻。
          Date.now(),
          row.id,
        ],
      );
      if (row.facets && Object.keys(row.facets).length > 0) {
        await repo.setSiteFacets(row.id, row.facets);
      }
    }
  }
}

/**
 * 恢复分类（幂等按 id；父链由计划层拓扑排序保证父先建）。
 * enabled=false 的类目 createCategory 恒建为启用，建后补写停用态。
 */
export async function restoreBackupCategories(
  repo: Repository,
  categories: Array<{
    id: string;
    title: string;
    slug?: string;
    description?: string | null;
    sort?: number;
    targetParentId: string | null;
    titleEn?: string | null;
    icon?: string | null;
    enabled?: boolean;
    altLabels?: string[];
    relatedCategories?: string[];
    source?: string | null;
  }>,
): Promise<number> {
  let created = 0;
  const existingIds = new Set((await repo.listCategories()).map((c) => c.id));
  const seenInPackage = new Set<string>();
  for (const cat of categories) {
    // 同包内重复 id 是损坏包（id 即身份）：抛错让整次恢复回滚（409 契约）；
    // 调用前已存在的 id 才跳过（异步续跑/重试幂等）。
    if (seenInPackage.has(cat.id)) throw new Error(`备份包内分类主键 id 重复：${cat.id}`);
    seenInPackage.add(cat.id);
    if (existingIds.has(cat.id)) continue;
    const input = {
      id: cat.id,
      title: cat.title,
      titleEn: cat.titleEn ?? null,
      slug: cat.slug ?? null,
      parentId: cat.targetParentId,
      icon: cat.icon ?? null,
      description: cat.description ?? null,
      sort: cat.sort ?? 0,
      source: cat.source ?? null,
      altLabels: cat.altLabels ?? [],
      relatedCategories: cat.relatedCategories ?? [],
    };
    try {
      await repo.createCategory(input);
    } catch (err) {
      // merge 时包内 slug 可能与本库异名类目撞名：slug 是 URL 资产不该让整次
      // 恢复失败，降级为自动生成 slug（类目 id 与层级保真优先于 slug 原样）
      if (!/slug/.test(String((err as Error)?.message ?? ""))) throw err;
      await repo.createCategory({ ...input, slug: null });
    }
    existingIds.add(cat.id);
    created++;
    if (cat.enabled === false) {
      await repo.run(`UPDATE categories SET enabled = ${repo.db.dialect === "pg" ? "FALSE" : "0"} WHERE id = ?`, [cat.id]);
    }
  }
  return created;
}

/** replace 清空平台内容域（调用方负责事务与留底；无 FK 约束，顺序按引用方向） */
export async function clearPlatformDomain(repo: Repository): Promise<void> {
  const tables = [
    "collection_items",
    "collections",
    "site_relations",
    "site_facets",
    "site_tags",
    "site_archives",
    // 自愈提案证据绑定旧探活状态：站点重建后证据失效，随 health_checks 一并清
    "site_healing_proposals",
    "health_checks",
    "site_radar",
    "site_id_aliases",
    "embeddings",
    "sites",
    "categories",
    "tag_aliases",
    "tags",
    "plugin_versions",
    "plugin_embeddings",
    "plugins",
  ];
  for (const table of tables) {
    await repo.run(`DELETE FROM ${table}`);
  }
  // system_states 只清白名单键：非白名单键（密钥信封等）不属于平台内容域替换范围
  for (const key of BACKUP_SYSTEM_STATE_WHITELIST) {
    await repo.run("DELETE FROM system_states WHERE key = ?", [key]);
  }
}

/** 平台域现量计数（replace dryRun 的 wouldDelete 与留底核对用） */
export async function countPlatformDomain(repo: Repository): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of ["categories", "sites", "site_relations", "tags", "collections", "plugins"]) {
    const rows = await repo.raw(`SELECT COUNT(*) AS n FROM ${table}`);
    out[table] = Number(rows[0]?.n ?? 0);
  }
  return out;
}
