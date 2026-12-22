// 58q8扩展共享层：API 基址、匿名身份、收藏读写。
// 身份口径与站内一致：x-navhub-anon-id 头；登录用户可在选项里填个人令牌走 Bearer。
// 必须走 /api/hub/* 代理出口：裸 /api/* 在 web 源上无对应路由（站内同口径），
// 且代理会给匿名身份签名，收藏端点才认这个身份。
const API_BASE = "https://www.58q8.com/api/hub";

// 匿名身份前缀必须与站内/代理同口径：/api/hub/* 只认 anon-[A-Za-z0-9_-]{8,64}
// （apps/web-overlay/src/lib/hub-identity-guard.ts 的 ANON_PATTERN）。用别的前缀
// （v0.1 曾用 ext-）每个请求都会被裁决 rejected → 403，搜索/收藏/验真全部失败。
const ANON_ID_RE = /^anon-[A-Za-z0-9_-]{8,64}$/;

function newAnonId() {
  return "anon-" + crypto.randomUUID();
}

async function identityHeaders() {
  const got = await chrome.storage.local.get(["anonId", "apiToken"]);
  let anonId = got.anonId;
  // v0.1 已在本地存过 ext-* 身份：直接复用仍会 403，这里顺带迁移成合法 anon-
  if (typeof anonId !== "string" || !ANON_ID_RE.test(anonId)) {
    anonId = newAnonId();
    await chrome.storage.local.set({ anonId });
  }
  const headers = { "x-navhub-anon-id": anonId };
  if (got.apiToken) headers["authorization"] = "Bearer " + got.apiToken;
  return headers;
}

async function api(path, options = {}) {
  const headers = { ...(await identityHeaders()), ...(options.headers || {}) };
  const res = await fetch(API_BASE + path, { ...options, headers });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

// 工具搜索（复用站内多路召回）：返回 [{id,title,url,description}]
async function searchSites(q, limit = 12) {
  const data = await api(`/search?q=${encodeURIComponent(q)}&limit=${limit}`);
  return (data.hits || []).map((h) => h.site).filter(Boolean);
}

// 我的收藏（与站内工作台同一份数据）
async function listFavorites() {
  const data = await api("/favorites");
  return data.favorites || data.items || [];
}

async function addFavorite(siteId) {
  return api("/favorites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ siteId }),
  });
}

// 验真提示：当前页域名是否在站内目录收录（收录≠背书，只提示核对官网）
async function verifyHost(hostname) {
  const hits = await searchSites(hostname.replace(/^www\./, ""), 5);
  return hits.filter((s) => {
    try { return new URL(s.url).hostname.replace(/^www\./, "") === hostname.replace(/^www\./, ""); }
    catch { return false; }
  });
}
