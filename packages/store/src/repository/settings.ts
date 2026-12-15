/**
 * 用户中心设置。
 *
 * 包含核心个性化开关与扩展导航/隐私/交互偏好：
 *  - personalizationEnabled：搜索结果是否注入个性化画像（关闭后 search 路由不再读画像）
 *  - favoriteSignalCutoff：用户「清理收藏信号」的时间水位，早于它的收藏不再参与画像
 *  - defaultSearchEngine：默认搜索引擎（internal / google / bing / duckduckgo / github / perplexity）
 *  - openLinksInNewTab：点击导航站点卡片是否默认在新标签页打开
 *  - cardDensity：站点卡片展示密度（comfortable / compact / minimal）
 *  - speculativeZeroRttEnabled：是否启用搜索框 0-RTT 推测意图即时计算卡片
 *  - daypartSceneEnabled：是否开启早/中/晚全天候时段智能场景流推荐
 *  - spotlightShortcut：全局唤醒搜索框快捷键偏好（mod+k / slash / both）
 *  - searchHistoryEnabled：是否自动记录云端搜索历史
 *  - telemetryEnabled：是否允许记录行为事件用于统计与体验优化
 *  - numberDialEnabled：是否启用数字直达（按 1~9 打开速览坞站点、Ctrl+Shift+数字打开自定义快拨位）
 *  - historyRetentionDays：历史与行为数据自动保留天数（30 / 90 / 180 / 365）
 *
 * 缺省即「开启 + 默认体验」——旧用户没有这行记录或旧表尚未迁移 preferences_json 列时也不需要迁移回填即可安全读取。
 */
import type { Repository } from "../repository.ts";

export type SearchEngineId = "internal" | "google" | "baidu" | "bing" | "sogou" | "duckduckgo" | "github" | "perplexity";
export type CardDensityMode = "comfortable" | "compact" | "minimal";
export type SpotlightShortcutMode = "mod+k" | "slash" | "both";
export type HistoryRetentionDays = 30 | 90 | 180 | 365;
/** 主题偏好：null = 未设置（跟随全站默认/系统），与 next-themes 的用户选择互通 */
export type ThemePreference = "light" | "dark" | "system" | null;

export type TemperatureUnit = "celsius" | "fahrenheit";

/** 用户个人采集配置（可云端保存；采集结果严格仅保存在用户本机浏览器） */
export interface UserCrawlConfigItem {
  id: string;
  name: string;
  url: string;
  kind: "sitemap" | "rss" | "page";
  maxUrls: number;
  intervalMinutes: number;
  enabled: boolean;
  tags: string[];
  includeKeywords: string[];
  excludeKeywords: string[];
  createdAt: number;
  updatedAt: number;
}

/** 天气城市偏好：/weather 选定的城市（id 为内置 key 或搜索不透明 id；坐标只用于过期后重搜匹配） */
export interface WeatherCityPreference {
  id: string;
  name: string;
  region: string;
  country: string;
  timezone: string;
  latitude: number;
  longitude: number;
}

export interface ExtendedUserPreferences {
  defaultSearchEngine: SearchEngineId;
  openLinksInNewTab: boolean;
  cardDensity: CardDensityMode;
  speculativeZeroRttEnabled: boolean;
  daypartSceneEnabled: boolean;
  spotlightShortcut: SpotlightShortcutMode;
  searchHistoryEnabled: boolean;
  telemetryEnabled: boolean;
  numberDialEnabled: boolean;
  historyRetentionDays: HistoryRetentionDays;
  /** 账号级主题偏好（跨设备）：null = 未设置过 */
  themePreference: ThemePreference;
  /** 账号级「首页隐藏模块」键名列表（与前端 FEATURE_KEYS 同名；个人优先于全站开关） */
  hiddenHomeModules: string[];
  /** 账号级天气城市偏好（跨设备）：null = 未设置过（默认上海） */
  weatherCity: WeatherCityPreference | null;
  /** 账号级温度单位偏好（跨设备；缺省 °C，与 /weather 页和天气挂件同源） */
  tempUnit: TemperatureUnit;
  /** 账号级个人采集配置列表（仅存配置，最多 20 条；采集结果绝不存云端） */
  crawlConfigs: UserCrawlConfigItem[];
  /** 账号级当前插件主题 slug（跨设备；null = 未启用插件主题，M2 对账据此在新设备自动应用） */
  activePluginThemeSlug: string | null;
}

export interface UserSettingsRecord extends ExtendedUserPreferences {
  identity: string;
  personalizationEnabled: boolean;
  favoriteSignalCutoff: number;
  updatedAt: number;
}

export type UserSettingsPatch = { [K in Exclude<keyof UserSettingsRecord, "identity" | "updatedAt">]?: UserSettingsRecord[K] | undefined };

export const DEFAULT_EXTENDED_PREFERENCES: ExtendedUserPreferences = {
  defaultSearchEngine: "internal",
  openLinksInNewTab: true,
  cardDensity: "comfortable",
  speculativeZeroRttEnabled: true,
  daypartSceneEnabled: true,
  spotlightShortcut: "both",
  searchHistoryEnabled: true,
  telemetryEnabled: true,
  numberDialEnabled: true,
  historyRetentionDays: 180,
  themePreference: null,
  hiddenHomeModules: [],
  weatherCity: null,
  tempUnit: "celsius",
  crawlConfigs: [],
  activePluginThemeSlug: null,
};

const VALID_ENGINES = new Set<SearchEngineId>(["internal", "google", "baidu", "bing", "sogou", "duckduckgo", "github", "perplexity"]);
const VALID_DENSITIES = new Set<CardDensityMode>(["comfortable", "compact", "minimal"]);
const VALID_SHORTCUTS = new Set<SpotlightShortcutMode>(["mod+k", "slash", "both"]);
const VALID_RETENTION_DAYS = new Set<HistoryRetentionDays>([30, 90, 180, 365]);

/** 解析扩展偏好 JSON：坏值或非法枚举收敛成默认值，不抛错。 */
export function parseExtendedPreferences(raw: unknown): ExtendedUserPreferences {
  if (!raw) return { ...DEFAULT_EXTENDED_PREFERENCES };
  let parsed: Record<string, unknown> = {};
  if (typeof raw === "string") {
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      return { ...DEFAULT_EXTENDED_PREFERENCES };
    }
  } else if (typeof raw === "object" && !Array.isArray(raw)) {
    parsed = raw as Record<string, unknown>;
  }

  const engine = parsed.defaultSearchEngine as SearchEngineId;
  const density = parsed.cardDensity as CardDensityMode;
  const shortcut = parsed.spotlightShortcut as SpotlightShortcutMode;
  const retention = Number(parsed.historyRetentionDays) as HistoryRetentionDays;

  return {
    defaultSearchEngine: VALID_ENGINES.has(engine) ? engine : DEFAULT_EXTENDED_PREFERENCES.defaultSearchEngine,
    openLinksInNewTab:
      typeof parsed.openLinksInNewTab === "boolean"
        ? parsed.openLinksInNewTab
        : DEFAULT_EXTENDED_PREFERENCES.openLinksInNewTab,
    cardDensity: VALID_DENSITIES.has(density) ? density : DEFAULT_EXTENDED_PREFERENCES.cardDensity,
    speculativeZeroRttEnabled:
      typeof parsed.speculativeZeroRttEnabled === "boolean"
        ? parsed.speculativeZeroRttEnabled
        : DEFAULT_EXTENDED_PREFERENCES.speculativeZeroRttEnabled,
    daypartSceneEnabled:
      typeof parsed.daypartSceneEnabled === "boolean"
        ? parsed.daypartSceneEnabled
        : DEFAULT_EXTENDED_PREFERENCES.daypartSceneEnabled,
    spotlightShortcut: VALID_SHORTCUTS.has(shortcut) ? shortcut : DEFAULT_EXTENDED_PREFERENCES.spotlightShortcut,
    searchHistoryEnabled:
      typeof parsed.searchHistoryEnabled === "boolean"
        ? parsed.searchHistoryEnabled
        : DEFAULT_EXTENDED_PREFERENCES.searchHistoryEnabled,
    telemetryEnabled:
      typeof parsed.telemetryEnabled === "boolean"
        ? parsed.telemetryEnabled
        : DEFAULT_EXTENDED_PREFERENCES.telemetryEnabled,
    numberDialEnabled:
      typeof parsed.numberDialEnabled === "boolean"
        ? parsed.numberDialEnabled
        : DEFAULT_EXTENDED_PREFERENCES.numberDialEnabled,
    historyRetentionDays: VALID_RETENTION_DAYS.has(retention)
      ? retention
      : DEFAULT_EXTENDED_PREFERENCES.historyRetentionDays,
    themePreference:
      parsed.themePreference === "light" || parsed.themePreference === "dark" || parsed.themePreference === "system"
        ? parsed.themePreference
        : null,
    // 只做形状收口（字符串、去重、限长限量）；键名合法性由前端按 FEATURE_KEYS 再过滤
    hiddenHomeModules: Array.isArray(parsed.hiddenHomeModules)
      ? [...new Set(parsed.hiddenHomeModules.filter((v): v is string => typeof v === "string" && v.length <= 32))].slice(0, 8)
      : [],
    weatherCity: parseWeatherCityPreference(parsed.weatherCity),
    tempUnit: parsed.tempUnit === "fahrenheit" ? "fahrenheit" : "celsius",
    crawlConfigs: parseUserCrawlConfigs(parsed.crawlConfigs),
    // slug 形状收口：非空字符串且限长，否则归 null（未启用）
    activePluginThemeSlug:
      typeof parsed.activePluginThemeSlug === "string" &&
      parsed.activePluginThemeSlug.trim().length > 0 &&
      parsed.activePluginThemeSlug.trim().length <= 128
        ? parsed.activePluginThemeSlug.trim()
        : null,
  };
}

const VALID_USER_CRAWL_KINDS = new Set<UserCrawlConfigItem["kind"]>(["sitemap", "rss", "page"]);

/** 个人采集配置列表形状收口：最多 20 条、按 id 去重、参数钳制、只收 http/https URL */
export function parseUserCrawlConfigs(raw: unknown): UserCrawlConfigItem[] {
  if (!Array.isArray(raw)) return [];
  const out: UserCrawlConfigItem[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= 20) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim().slice(0, 64) : "";
    const urlRaw = typeof r.url === "string" ? r.url.trim().slice(0, 2048) : "";
    if (!id || seen.has(id) || !urlRaw) continue;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(urlRaw);
    } catch {
      continue;
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") continue;
    if (parsedUrl.username || parsedUrl.password) continue;
    seen.add(id);
    const kind = VALID_USER_CRAWL_KINDS.has(r.kind as UserCrawlConfigItem["kind"])
      ? (r.kind as UserCrawlConfigItem["kind"])
      : "rss";
    const name = (typeof r.name === "string" ? r.name.trim() : "").slice(0, 80) || parsedUrl.hostname;
    const maxRaw = Number(r.maxUrls);
    const maxUrls = Number.isFinite(maxRaw) ? Math.max(1, Math.min(15, Math.floor(maxRaw))) : 10;
    const intRaw = Number(r.intervalMinutes);
    const intervalMinutes = Number.isFinite(intRaw) ? Math.max(15, Math.min(10080, Math.floor(intRaw))) : 360;
    const tags = Array.isArray(r.tags)
      ? [...new Set(r.tags.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 24)).filter(Boolean))].slice(0, 8)
      : [];
    const includeKeywords = Array.isArray(r.includeKeywords)
      ? [...new Set(r.includeKeywords.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 32)).filter(Boolean))].slice(0, 16)
      : [];
    const excludeKeywords = Array.isArray(r.excludeKeywords)
      ? [...new Set(r.excludeKeywords.filter((t): t is string => typeof t === "string").map((t) => t.trim().slice(0, 32)).filter(Boolean))].slice(0, 16)
      : [];
    const now = Date.now();
    const createdAt = typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : now;
    const updatedAt = typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? r.updatedAt : now;
    out.push({
      id,
      name,
      url: parsedUrl.toString(),
      kind,
      maxUrls,
      intervalMinutes,
      enabled: typeof r.enabled === "boolean" ? r.enabled : true,
      tags,
      includeKeywords,
      excludeKeywords,
      createdAt,
      updatedAt,
    });
  }
  return out;
}

/** 天气城市偏好只做形状收口：坏结构归 null（默认上海），不抛错、不猜城市 */
function parseWeatherCityPreference(raw: unknown): WeatherCityPreference | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const name = typeof r.name === "string" ? r.name.trim() : "";
  const timezone = typeof r.timezone === "string" ? r.timezone.trim() : "";
  const latitude = typeof r.latitude === "number" ? r.latitude : Number.NaN;
  const longitude = typeof r.longitude === "number" ? r.longitude : Number.NaN;
  if (!id || !name || !timezone) return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return {
    id,
    name,
    region: typeof r.region === "string" ? r.region : "",
    country: typeof r.country === "string" ? r.country : "",
    timezone,
    latitude,
    longitude,
  };
}

/**
 * 列出「显式设置了历史保留期」的用户（T11）：
 * LIKE 预筛 + 应用层 JSON 解析，双方言通用（json_extract 语法分叉不值得）。
 * 只返回解析出的 (identity, retentionDays)；无设置 / 坏 JSON 一律跳过——
 * 自动清理必须以用户显式选择为准，绝不按缺省值动手。
 */
export async function listCustomHistoryRetention(
  repo: Repository,
): Promise<Array<{ identity: string; retentionDays: number }>> {
  // 列名必须是 identity：user_settings 的主键是 identity（见 migrate.ts 的 DDL），
  // 不存在 user_id。此前写成 user_id，SQLite 直接抛 "no such column"，
  // 而调用方（jobs 的 data_retention）把异常吞成 summary.error——用户的保留期
  // 选择因此从未生效，且任务表面上「成功」。
  const rows = await repo.raw(
    "SELECT identity, preferences_json FROM user_settings WHERE preferences_json LIKE '%historyRetentionDays%'",
  );
  const out: Array<{ identity: string; retentionDays: number }> = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(String(row.preferences_json ?? "{}")) as { historyRetentionDays?: unknown };
      const days = Number(parsed.historyRetentionDays);
      if (Number.isFinite(days) && days > 0 && days !== 180) {
        out.push({ identity: String(row.identity), retentionDays: Math.trunc(days) });
      }
    } catch {
      // 坏 JSON：跳过该用户，不因自动清理解析失败而中断整轮任务
    }
  }
  return out;
}

/** 取某身份的设置；无行返回带默认值的记录（updatedAt=0）。 */
export async function getUserSettings(repo: Repository, identity: string): Promise<UserSettingsRecord> {
  const row = (
    await repo.raw(
      "SELECT * FROM user_settings WHERE identity = ? LIMIT 1",
      [identity],
    )
  )[0];
  if (!row) {
    return {
      identity,
      personalizationEnabled: true,
      favoriteSignalCutoff: 0,
      ...DEFAULT_EXTENDED_PREFERENCES,
      updatedAt: 0,
    };
  }
  const ext = parseExtendedPreferences(row.preferences_json);
  return {
    identity,
    personalizationEnabled: Number(row.personalization_enabled ?? row.enabled ?? 1) !== 0,
    favoriteSignalCutoff: Number(row.favorite_signal_cutoff ?? row.cutoff ?? 0),
    ...ext,
    updatedAt: Number(row.updated_at ?? row.updatedat ?? 0),
  };
}

/** 更新用户设置：读 - 合并 - 写在同一事务内防并发丢更新；无行时先建默认值再写。 */
export async function updateUserSettings(
  repo: Repository,
  identity: string,
  patch: UserSettingsPatch,
): Promise<UserSettingsRecord> {
  // 读-合并-写必须原子：并发各改不同字段时裸跑后写覆盖先写（丢更新）。
  return repo.withTransaction(async () => {
  const current = await getUserSettings(repo, identity);
  const nextExt: ExtendedUserPreferences = parseExtendedPreferences({
    defaultSearchEngine: patch.defaultSearchEngine ?? current.defaultSearchEngine,
    openLinksInNewTab: patch.openLinksInNewTab ?? current.openLinksInNewTab,
    cardDensity: patch.cardDensity ?? current.cardDensity,
    speculativeZeroRttEnabled: patch.speculativeZeroRttEnabled ?? current.speculativeZeroRttEnabled,
    daypartSceneEnabled: patch.daypartSceneEnabled ?? current.daypartSceneEnabled,
    spotlightShortcut: patch.spotlightShortcut ?? current.spotlightShortcut,
    searchHistoryEnabled: patch.searchHistoryEnabled ?? current.searchHistoryEnabled,
    telemetryEnabled: patch.telemetryEnabled ?? current.telemetryEnabled,
    numberDialEnabled: patch.numberDialEnabled ?? current.numberDialEnabled,
    historyRetentionDays: patch.historyRetentionDays ?? current.historyRetentionDays,
    // themePreference 允许显式写 null（清除偏好），故用 !== undefined 区分「没动」与「清掉」
    themePreference: patch.themePreference !== undefined ? patch.themePreference : current.themePreference,
    hiddenHomeModules: patch.hiddenHomeModules ?? current.hiddenHomeModules,
    // weatherCity 同理允许显式写 null（清除后回默认上海）
    weatherCity: patch.weatherCity !== undefined ? patch.weatherCity : current.weatherCity,
    tempUnit: patch.tempUnit ?? current.tempUnit,
    crawlConfigs: patch.crawlConfigs !== undefined ? patch.crawlConfigs : current.crawlConfigs,
    // activePluginThemeSlug 同理允许显式写 null（卸载主题）；此前漏列此字段，
    // PATCH 回包恒 null，且任意无关设置保存都会把已有主题清掉。
    activePluginThemeSlug:
      patch.activePluginThemeSlug !== undefined ? patch.activePluginThemeSlug : current.activePluginThemeSlug,
  });

  const next: UserSettingsRecord = {
    identity,
    personalizationEnabled: patch.personalizationEnabled ?? current.personalizationEnabled,
    favoriteSignalCutoff: patch.favoriteSignalCutoff ?? current.favoriteSignalCutoff,
    ...nextExt,
    updatedAt: Date.now(),
  };

  const prefsJson = JSON.stringify(nextExt);
  try {
    await repo.run(
      `INSERT INTO user_settings (identity, personalization_enabled, favorite_signal_cutoff, preferences_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT (identity) DO UPDATE SET
         personalization_enabled = excluded.personalization_enabled,
         favorite_signal_cutoff = excluded.favorite_signal_cutoff,
         preferences_json = excluded.preferences_json,
         updated_at = excluded.updated_at`,
      [
        identity,
        next.personalizationEnabled ? 1 : 0,
        next.favoriteSignalCutoff,
        prefsJson,
        next.updatedAt,
        next.updatedAt,
      ],
    );
  } catch {
    // 兼容尚未执行 preferences_json 列迁移的存量旧表
    await repo.run(
      `INSERT INTO user_settings (identity, personalization_enabled, favorite_signal_cutoff, created_at, updated_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT (identity) DO UPDATE SET
         personalization_enabled = excluded.personalization_enabled,
         favorite_signal_cutoff = excluded.favorite_signal_cutoff,
         updated_at = excluded.updated_at`,
      [
        identity,
        next.personalizationEnabled ? 1 : 0,
        next.favoriteSignalCutoff,
        next.updatedAt,
        next.updatedAt,
      ],
    );
  }
  return next;
  });
}

/** 读取某用户的云端采集配置列表（仅配置，不含采集结果） */
export async function getUserCrawlConfigs(
  repo: Repository,
  identity: string,
): Promise<{ items: UserCrawlConfigItem[]; updatedAt: number }> {
  const settings = await getUserSettings(repo, identity);
  return { items: settings.crawlConfigs, updatedAt: settings.updatedAt };
}

/** 保存某用户的云端采集配置列表（仅配置，最多 20 条） */
export async function saveUserCrawlConfigs(
  repo: Repository,
  identity: string,
  items: UserCrawlConfigItem[],
): Promise<{ items: UserCrawlConfigItem[]; updatedAt: number }> {
  const sanitized = parseUserCrawlConfigs(items);
  const updated = await updateUserSettings(repo, identity, { crawlConfigs: sanitized });
  return { items: updated.crawlConfigs, updatedAt: updated.updatedAt };
}

// 删除某身份的设置行
export async function deleteUserSettings(repo: Repository, identity: string): Promise<void> {
  await repo.run("DELETE FROM user_settings WHERE identity = ?", [identity]);
}
