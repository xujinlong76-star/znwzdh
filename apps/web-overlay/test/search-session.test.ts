/**
 * 搜索会话键 F6（Phase 0 埋点）：生成、持久化与请求透传。
 *
 * 锁四件事：
 *  1. 同一标签页内稳定复用（sessionStorage），关标签页即焚；
 *  2. SSR / 存储被禁时返回 null，绝不炸掉搜索；
 *  3. searchSites 默认带上本标签页的键（头，不进 query），关掉遥测时不带；
 *  4. 显式 sessionId 覆盖本标签页的键，非法值按「没带」处理。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getSearchSessionId, SEARCH_SESSION_HEADER, SESSION_ID_RE, sessionHeaders } from "../src/lib/search-session";
import { searchSites } from "../src/lib/navhub-api";

const SESSION_KEY = "navhub.search.sessionId";
const SETTINGS_KEY = "navhub_user_settings";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 内存存储替身：node 环境里既没有 localStorage 也没有 window */
function memoryStore(entries?: Array<[string, string]>) {
  const map = new Map(entries);
  const store = {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
  return { store, map };
}

function stubBrowserEnv(opts?: { sessionId?: string; settings?: Record<string, unknown> }) {
  const session = memoryStore(opts?.sessionId ? [[SESSION_KEY, opts.sessionId]] : []);
  const local = memoryStore(opts?.settings ? [[SETTINGS_KEY, JSON.stringify(opts.settings)]] : []);
  vi.stubGlobal("localStorage", local.store);
  vi.stubGlobal("window", {
    localStorage: local.store,
    sessionStorage: session.store,
    dispatchEvent: () => {},
    addEventListener: () => {},
  });
  return { session: session.map, local: local.map };
}

describe("getSearchSessionId", () => {
  it("没有 window（SSR）时返回 null，不抛错", () => {
    expect(getSearchSessionId()).toBeNull();
  });

  it("生成合法的键并在同一标签页内稳定复用", () => {
    const { session } = stubBrowserEnv();
    const first = getSearchSessionId();
    expect(first).toMatch(SESSION_ID_RE);
    expect(getSearchSessionId()).toBe(first);
    expect(session.get(SESSION_KEY)).toBe(first);
  });

  it("已存的合法键原样返回，不重新生成", () => {
    stubBrowserEnv({ sessionId: "sess-kept-1" });
    expect(getSearchSessionId()).toBe("sess-kept-1");
  });

  it("已存的脏值被换成一串新的合法键", () => {
    const { session } = stubBrowserEnv({ sessionId: "带 空格/斜杠" });
    const id = getSearchSessionId();
    expect(id).toMatch(SESSION_ID_RE);
    expect(id).not.toBe("带 空格/斜杠");
    expect(session.get(SESSION_KEY)).toBe(id);
  });

  it("sessionStorage 抛错时返回 null（隐私模式不炸掉搜索）", () => {
    vi.stubGlobal("window", {
      get sessionStorage(): never {
        throw new Error("denied");
      },
      localStorage: memoryStore().store,
    });
    expect(getSearchSessionId()).toBeNull();
  });
});

describe("sessionHeaders", () => {
  it("有键时返回会话头，没键时返回空对象", () => {
    stubBrowserEnv({ sessionId: "sess-hdr-1" });
    expect(sessionHeaders()).toEqual({ [SEARCH_SESSION_HEADER]: "sess-hdr-1" });
  });

  it("没有 window 时返回空对象", () => {
    expect(sessionHeaders()).toEqual({});
  });
});

describe("searchSites 会话头透传", () => {
  function stubFetch() {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        seen.push({ url, headers: { ...((init?.headers as Record<string, string> | undefined) ?? {}) } });
        return new Response(
          JSON.stringify({ hits: [], channelsUsed: [], semanticAvailable: false, tookMs: 1 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    return seen;
  }

  it("默认带上本标签页的会话头", async () => {
    stubBrowserEnv({ sessionId: "sess-tab-9" });
    const seen = stubFetch();
    await searchSites({ q: "猫" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers[SEARCH_SESSION_HEADER]).toBe("sess-tab-9");
  });

  it("关掉遥测时不带会话头", async () => {
    stubBrowserEnv({ sessionId: "sess-tab-9", settings: { telemetryEnabled: false } });
    const seen = stubFetch();
    await searchSites({ q: "猫" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers[SEARCH_SESSION_HEADER]).toBeUndefined();
  });

  it("显式 sessionId 覆盖本标签页的键", async () => {
    stubBrowserEnv({ sessionId: "sess-tab-9" });
    const seen = stubFetch();
    await searchSites({ q: "猫", sessionId: "sess-explicit-2" });
    expect(seen[0]!.headers[SEARCH_SESSION_HEADER]).toBe("sess-explicit-2");
  });

  it("显式脏值按「没带」处理，搜索本身不受影响", async () => {
    stubBrowserEnv({ sessionId: "sess-tab-9" });
    const seen = stubFetch();
    const res = await searchSites({ q: "猫", sessionId: "带 空格" });
    expect(res.degraded).toBeUndefined();
    expect(seen[0]!.headers[SEARCH_SESSION_HEADER]).toBeUndefined();
  });
});
