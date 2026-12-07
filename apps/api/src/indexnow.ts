/**
 * IndexNow 自动推送服务（P0-4）：
 *   - 复用 scripts/indexnow-submit.mjs 的环境变量口径（NAVHUB_SITE_URL + NAVHUB_INDEXNOW_KEY）；
 *   - 未配置环境变量时静默跳过，绝不报错、绝不打噪音日志；
 *   - 内置 24h URL 去重与 safeFetch 出站白名单（仅允许 api.indexnow.org）。
 */
import { safeFetch } from "@navhub/ai";
import { MemoryCacheStore, type CacheStore } from "./cache-store.ts";

const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
const DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;
const defaultDedupeCache = new MemoryCacheStore(2000);

export interface IndexNowSubmitResult {
  submitted: number;
  skipped: "unconfigured" | "deduped" | null;
  status?: number;
}

export async function notifyIndexNowUrls(
  rawUrls: readonly string[],
  options: {
    cache?: CacheStore;
    siteUrl?: string;
    indexNowKey?: string;
    poster?: (body: { host: string; key: string; keyLocation: string; urlList: string[] }) => Promise<{ status: number }>;
  } = {},
): Promise<IndexNowSubmitResult> {
  const origin = (options.siteUrl ?? process.env.NAVHUB_SITE_URL ?? "").trim().replace(/\/+$/, "");
  const key = (options.indexNowKey ?? process.env.NAVHUB_INDEXNOW_KEY ?? "").trim();
  if (!origin || !/^https?:\/\/[^/]+$/.test(origin) || !/^[A-Za-z0-9-]{8,128}$/.test(key)) {
    return { submitted: 0, skipped: "unconfigured" };
  }

  const cache = options.cache ?? defaultDedupeCache;
  const normalized = [...new Set(rawUrls.map((u) => u.trim()).filter((u) => u.startsWith(origin)))].slice(0, 100);
  const fresh: string[] = [];
  for (const url of normalized) {
    const hit = await cache.get<boolean>(`indexnow:${url}`);
    if (!hit) fresh.push(url);
  }
  if (fresh.length === 0) {
    return { submitted: 0, skipped: "deduped" };
  }

  const host = new URL(origin).host;
  const payload = {
    host,
    key,
    keyLocation: `${origin}/indexnow-key.txt`,
    urlList: fresh,
  };

  try {
    let status: number;
    if (options.poster) {
      status = (await options.poster(payload)).status;
    } else {
      const res = await safeFetch(INDEXNOW_ENDPOINT, {
        method: "POST",
        allowPrivateNetworks: false,
        allowedHosts: ["api.indexnow.org"],
        timeoutMs: 5000,
        maxBytes: 16_384,
        maxRedirects: 0,
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify(payload),
      });
      status = res.status;
    }
    if (status >= 200 && status < 300) {
      for (const url of fresh) {
        await cache.set(`indexnow:${url}`, true, DEDUPE_TTL_MS);
      }
      return { submitted: fresh.length, skipped: null, status };
    }
    return { submitted: 0, skipped: null, status };
  } catch {
    return { submitted: 0, skipped: null };
  }
}
