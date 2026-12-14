/**
 * NavHub 随身导航 popup。
 *
 * 安全与配置约定（与 background.js 统一）：
 *  - API 地址可配：chrome.storage.local["apiUrl"]，默认 http://127.0.0.1:8787，
 *    background 的 omnibox 检索读的是同一个 key，改一处两处生效。
 *  - Token 存 chrome.storage.local["navhub_api_token"]（不用 localStorage，
 *    避免明文长期落在 Web 存储且与 SW 上下文不一致）。
 *  - 搜索结果渲染不用 innerHTML 拼接：全部 createElement + textContent；
 *    外链 href 只放行 http/https，其他协议降级为纯文本（防 javascript: 注入）。
 */

const DEFAULT_API_BASE = "http://127.0.0.1:8787";
const DEFAULT_WEB_BASE = "https://58q8.com";

/**
 * 与 background.js 同源的 API 目标校验（2026-11-06 深扫 S-5）。
 * Bearer token 绝不能被发往用户在设置里随手填的任意地址：http 只允许 loopback，
 * https 只允许白名单主机。不合规时回退默认地址并警告。
 */
const ALLOWED_API_HOSTS = ["127.0.0.1", "localhost", "::1", "58q8.com", "www.58q8.com", "www.shanyanghu.com"];
// 校验 API 地址是否可信：仅 http(s)、无账号口令、http 仅限回环、非回环须在白名单
function isTrustedApiUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    if (u.protocol === "http:" && !loopback) return false;
    if (!loopback && !ALLOWED_API_HOSTS.includes(host)) return false;
    return true;
  } catch { return false; }
}
// 取可信 API 地址；不可信时告警并回退默认地址
function safeApiUrl(raw) {
  const candidate = (raw || DEFAULT_API_BASE).replace(/\/$/, "");
  if (isTrustedApiUrl(candidate)) return candidate;
  console.warn("[navhub-ext] apiUrl 不在可信白名单，已回退默认地址：" + candidate);
  return DEFAULT_API_BASE;
}

// 读插件配置的 API 地址，失败用默认地址
async function getApiBase() {
  try {
    const store = await chrome.storage.local.get(["apiUrl"]);
    return safeApiUrl(store.apiUrl);
  } catch {
    return DEFAULT_API_BASE;
  }
}

// 读插件配置的网站地址，失败或非法时用默认生产域
async function getWebBase() {
  try {
    const store = await chrome.storage.local.get(["webUrl"]);
    return safeWebUrl(store.webUrl);
  } catch {
    return DEFAULT_WEB_BASE;
  }
}

// 读保存的 API Token，失败返回空串
async function getToken() {
  try {
    const store = await chrome.storage.local.get(["navhub_api_token"]);
    return String(store.navhub_api_token || "").trim();
  } catch {
    return "";
  }
}

// 写 chrome.storage，失败只告警不抛错
async function setStore(items) {
  try {
    await chrome.storage.local.set(items);
  } catch (err) {
    console.warn("[山羊胡] 存储失败:", err);
  }
}

/** 只放行 http/https 外链，其他一律返回 null（调用方降级为纯文本） */
function safeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || ""), "http://invalid.local");
    if (u.protocol === "http:" || u.protocol === "https:") return u.toString();
    return null;
  } catch {
    return null;
  }
}

/** 配置里的 Web 基址只放行无凭据的 http/https；其它一律回退默认生产站。 */
function safeWebUrl(raw) {
  const candidate = String(raw || DEFAULT_WEB_BASE).trim().replace(/\/$/, "");
  const checked = /^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) ? safeHttpUrl(candidate) : null;
  if (!checked) {
    console.warn("[navhub-ext] webUrl 不是可渲染的 http(s) 基址，已回退默认地址：" + candidate);
    return DEFAULT_WEB_BASE;
  }
  try {
    const u = new URL(checked);
    if (u.protocol !== "http:" && u.protocol !== "https:") return DEFAULT_WEB_BASE;
    if (u.username || u.password) return DEFAULT_WEB_BASE;
    return checked.replace(/\/$/, "");
  } catch {
    console.warn("[navhub-ext] webUrl 解析失败，已回退默认地址：" + candidate);
    return DEFAULT_WEB_BASE;
  }
}

// 清空搜索结果区
function clearResults() {
  searchResults.replaceChildren();
}

// 在结果区显示一条居中灰色空态提示
function emptyHint(text) {
  clearResults();
  const div = document.createElement("div");
  div.setAttribute("style", "color:#94a3b8;font-size:11px;padding:8px;text-align:center;");
  div.textContent = text;
  searchResults.appendChild(div);
}

const tokenInput = document.getElementById("token-input");
const apiInput = document.getElementById("api-input");
const webInput = document.getElementById("web-input");

const searchInput = document.getElementById("search-input");
const searchResults = document.getElementById("search-results");
const featuredPlugins = document.getElementById("featured-plugins");
const pluginList = document.getElementById("plugin-list");
const morePluginsLink = document.getElementById("more-plugins-link");
const webHomeLink = document.getElementById("web-home-link");
const webMarketLink = document.getElementById("web-market-link");

const currentTabInfo = document.getElementById("current-tab-info");
const saveBtn = document.getElementById("save-btn");
const statusIndicator = document.getElementById("status-indicator");

let currentTab = null;

// 按网站地址刷新弹窗里的官网/市场链接
function updateNavLinks(webBase) {
  const base = (webBase || DEFAULT_WEB_BASE).replace(/\/$/, "");
  if (webHomeLink) webHomeLink.href = base;
  if (webMarketLink) webMarketLink.href = `${base}/marketplace`;
  if (morePluginsLink) morePluginsLink.href = `${base}/marketplace`;
}

// 0. 设置项回填（token + API 地址 + Web 站点地址）
(async () => {
  if (tokenInput) {
    tokenInput.value = await getToken();
    tokenInput.addEventListener("input", (e) => {
      setStore({ navhub_api_token: e.target.value.trim() });
    });
  }
  if (apiInput) {
    apiInput.value = await getApiBase();
    apiInput.addEventListener("input", (e) => {
      setStore({ apiUrl: e.target.value.trim() });
    });
  }
  if (webInput) {
    const initialWeb = await getWebBase();
    webInput.value = initialWeb;
    updateNavLinks(initialWeb);
    webInput.addEventListener("input", async (e) => {
      const val = e.target.value.trim();
      await setStore({ webUrl: val });
      updateNavLinks(val || DEFAULT_WEB_BASE);
    });
  } else {
    updateNavLinks(await getWebBase());
  }
})();

// 1. 检查 API 健康度
async function checkHealth() {
  const apiBase = await getApiBase();
  try {
    const res = await fetch(`${apiBase}/api/health`, { signal: AbortSignal.timeout(2000) });
    if (res.status === 401) {
      saveBtn.textContent = "❌ 401 未授权：请检查 Token";
      saveBtn.style.background = "#ef4444";
      setTimeout(() => {
        saveBtn.disabled = false;
        saveBtn.textContent = "AI 富化并收录到 山羊胡";
        saveBtn.style.background = "";
      }, 3000);
      return;
    }
    if (res.ok) {
      statusIndicator.textContent = "中枢已连接";
      statusIndicator.style.color = "#10b981";
    } else {
      throw new Error();
    }
  } catch {
    statusIndicator.textContent = "中枢未启动";
    statusIndicator.style.color = "#ef4444";
    statusIndicator.style.background = "rgba(239, 68, 68, 0.15)";
    statusIndicator.style.borderColor = "rgba(239, 68, 68, 0.3)";
  }
}

// 2. 获取当前活动标签页（需要 manifest 的 tabs 权限才能稳定拿到 url/title）
chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  if (tabs && tabs[0]) {
    currentTab = tabs[0];
    currentTabInfo.textContent = `${currentTab.title} (${currentTab.url})`;
    loadCurrentTabAlternatives(currentTab.url);
  } else {
    currentTabInfo.textContent = "无法获取当前标签页";
    saveBtn.disabled = true;
  }
});

// 2.5 当前网页 1 秒找平替（调用 /api/similar/lookup）
async function loadCurrentTabAlternatives(tabUrl) {
  const box = document.getElementById("alt-radar");
  const listEl = document.getElementById("alt-radar-list");
  const titleEl = document.getElementById("alt-radar-title");
  const moreEl = document.getElementById("alt-radar-more");
  if (!box || !listEl || !tabUrl) return;
  let host = "";
  try {
    const u = new URL(tabUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return;
    host = u.hostname.replace(/^www\./i, "").toLowerCase();
    if (!host || host === "127.0.0.1" || host === "localhost" || host === "58q8.com") return;
  } catch {
    return;
  }
  const webBase = await getWebBase();
  if (titleEl) titleEl.textContent = `🔍 ${host} 的平替推荐`;
  if (moreEl) moreEl.href = `${webBase}/similar/${encodeURIComponent(host)}`;
  try {
    const apiBase = await getApiBase();
    const res = await fetch(`${apiBase}/api/similar/lookup?q=${encodeURIComponent(host)}&limit=4`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) return;
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items.slice(0, 4) : [];
    if (items.length === 0) return;
    listEl.replaceChildren();
    for (const entry of items) {
      const site = entry.site || {};
      const href = safeHttpUrl(site.url);
      const row = href ? document.createElement("a") : document.createElement("div");
      row.className = "result-item";
      if (href) {
        row.href = href;
        row.target = "_blank";
        row.rel = "noopener noreferrer";
      }
      const tDiv = document.createElement("div");
      tDiv.className = "result-title";
      const tSpan = document.createElement("span");
      tSpan.textContent = String(site.title || site.url || "未命名");
      tDiv.appendChild(tSpan);
      const dec = entry.decision || {};
      const badges = [];
      if (dec.cnDirect) badges.push("直连");
      if (dec.pricing === "open-source") badges.push("开源");
      else if (dec.pricing === "free") badges.push("免费");
      if (badges.length > 0) {
        const b = document.createElement("span");
        b.className = "channel-tag";
        b.textContent = badges.join("·");
        tDiv.appendChild(b);
      }
      const dDiv = document.createElement("div");
      dDiv.className = "result-desc";
      dDiv.textContent = String(site.description || site.url || "");
      row.appendChild(tDiv);
      row.appendChild(dDiv);
      listEl.appendChild(row);
    }
    box.style.display = "block";
  } catch {
    // 无中枢连接时静默跳过，不打扰主功能
  }
}

// 3. 搜索防抖与渲染
let debounceTimer = null;
searchInput.addEventListener("input", (e) => {
  clearTimeout(debounceTimer);
  const q = e.target.value.trim();
  if (!q) {
    clearResults();
    if (featuredPlugins && pluginList && pluginList.children.length > 0) {
      featuredPlugins.style.display = "block";
    }
    return;
  }

  if (featuredPlugins) {
    featuredPlugins.style.display = "none";
  }

  debounceTimer = setTimeout(async () => {
    try {
      const apiBase = await getApiBase();
      // 与收藏/投稿同一口径带上个人令牌：有效时服务端按 auth.ownerIdentity 归属这条搜索行为
      // （/api/search 的事件归属用 requestIdentityOf，令牌优先于任何自称头）；
      // 无效或没配令牌时 public 路由当匿名处理，行为与改动前一致。
      const token = await getToken();
      const res = await fetch(`${apiBase}/api/search?q=${encodeURIComponent(q)}&limit=5`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) return;
      const data = await res.json();
      renderResults(data.hits || data.items || []);
    } catch (err) {
      console.warn("Search error:", err);
    }
  }, 200);
});

// 渲染搜索结果行（合法外链可点，非 http(s) 降级纯文本）
function renderResults(items) {
  clearResults();
  if (items.length === 0) {
    emptyHint("未找到相关站点");
    return;
  }

  for (const item of items) {
    const site = item.site || {};
    const title = String(site.title || site.url || "未命名");
    const desc = String(site.description || site.url || "");
    const channels = (item.channels || []).slice(0, 2).join("+");
    const href = safeHttpUrl(site.url);

    let row;
    if (href) {
      row = document.createElement("a");
      row.className = "result-item";
      row.href = href;
      row.target = "_blank";
      row.rel = "noopener noreferrer";
    } else {
      // 非 http(s) 链接不渲染为可点击外链，降级纯文本展示
      row = document.createElement("div");
      row.className = "result-item";
    }

    const titleDiv = document.createElement("div");
    titleDiv.className = "result-title";
    const titleSpan = document.createElement("span");
    titleSpan.textContent = title;
    titleDiv.appendChild(titleSpan);
    if (channels) {
      const tag = document.createElement("span");
      tag.className = "channel-tag";
      tag.textContent = channels;
      titleDiv.appendChild(tag);
    }

    const descDiv = document.createElement("div");
    descDiv.className = "result-desc";
    descDiv.textContent = desc;

    row.appendChild(titleDiv);
    row.appendChild(descDiv);
    searchResults.appendChild(row);
  }
}

// 4. 一键收录当前网页
saveBtn.addEventListener("click", async () => {
  if (!currentTab || !currentTab.url) return;

  saveBtn.disabled = true;
  saveBtn.textContent = "正在调用 AI 抓取并富化...";

  try {
    const apiBase = await getApiBase();
    const headers = { "Content-Type": "application/json" };
    const savedToken = tokenInput ? tokenInput.value.trim() : await getToken();
    if (savedToken) {
      headers["Authorization"] = `Bearer ${savedToken}`;
    }
    const res = await fetch(`${apiBase}/api/sites/auto`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        url: currentTab.url,
      }),
    });

    if (res.status === 401) {
      saveBtn.textContent = "❌ 401 未授权：请检查 Token";
      saveBtn.style.background = "#ef4444";
      setTimeout(() => {
        saveBtn.disabled = false;
        saveBtn.textContent = "AI 富化并收录到 山羊胡";
        saveBtn.style.background = "";
      }, 3000);
      return;
    }
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.created === false && data.reason) {
        saveBtn.textContent = `ℹ️ ${data.reason}`;
        saveBtn.style.background = "#f59e0b";
      } else {
        saveBtn.textContent = "✅ 收录成功！";
        saveBtn.style.background = "#10b981";
      }
      setTimeout(() => {
        saveBtn.textContent = "AI 富化并收录到 山羊胡";
        saveBtn.style.background = "";
        saveBtn.disabled = false;
      }, 2500);
    } else {
      const err = await res.json().catch(() => ({}));
      saveBtn.textContent = "❌ " + (err.error || err.message || "收录失败");
      setTimeout(() => {
        saveBtn.disabled = false;
        saveBtn.textContent = "重试收录";
      }, 2000);
    }
  } catch (err) {
    saveBtn.textContent = "❌ 网络异常，中枢未响应";
    setTimeout(() => {
      saveBtn.disabled = false;
      saveBtn.textContent = "重试收录";
    }, 2000);
  }
});

// 4.5 收藏当前页到自己的账号（B1）：个人令牌（write）即身份，
// 站点不存在时先经 /api/sites/auto 登记目录，再 POST /api/favorites
const favBtn = document.getElementById("fav-btn");
const favHint = document.getElementById("fav-hint");

// 设置收藏提示文案与颜色（err 红、ok 绿、默认灰）
function setFavHint(text, tone) {
  if (!favHint) return;
  favHint.textContent = text;
  favHint.style.color = tone === "err" ? "#f87171" : tone === "ok" ? "#34d399" : "#94a3b8";
  favHint.style.display = "block";
}

if (favBtn) {
  favBtn.addEventListener("click", async () => {
    if (!currentTab || !currentTab.url) return;
    const token = await getToken();
    if (!token) {
      setFavHint("请先在下方填入个人令牌（/me/account 创建，勾选写入权限）", "err");
      return;
    }
    favBtn.disabled = true;
    favBtn.textContent = "收藏中...";
    try {
      const apiBase = await getApiBase();
      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

      // 1) 确保站点在目录里（已存在会返回 dup，不重复建）
      const autoRes = await fetch(`${apiBase}/api/sites/auto`, {
        method: "POST",
        headers,
        body: JSON.stringify({ url: currentTab.url }),
      });
      if (autoRes.status === 401) { setFavHint("❌ 401：令牌无效", "err"); return; }
      if (autoRes.status === 403) { setFavHint("❌ 令牌只读：请到 /me/account 创建勾选「写入」的令牌", "err"); return; }
      const autoData = await autoRes.json().catch(() => ({}));
      const siteId = autoData.site && autoData.site.id;
      if (!siteId) { setFavHint("❌ 站点登记失败：" + (autoData.error || autoData.reason || "未知原因"), "err"); return; }

      // 2) 收藏到自己名下（existed 如实反馈）
      const favRes = await fetch(`${apiBase}/api/favorites`, {
        method: "POST",
        headers,
        body: JSON.stringify({ siteId }),
      });
      if (favRes.status === 403) { setFavHint("❌ 令牌只读：请到 /me/account 创建勾选「写入」的令牌", "err"); return; }
      if (!favRes.ok && favRes.status !== 200) {
        const err = await favRes.json().catch(() => ({}));
        setFavHint("❌ 收藏失败：" + (err.error || favRes.status), "err");
        return;
      }
      const favData = await favRes.json().catch(() => ({}));
      setFavHint(favData.existed ? "已在收藏里（未重复添加）" : "✅ 已收藏", "ok");
    } catch {
      setFavHint("❌ 网络异常，中枢未响应", "err");
    } finally {
      favBtn.disabled = false;
      favBtn.textContent = "⭐ 收藏当前页到我的账号";
    }
  });
}

// 5. 加载热门插件
async function loadFeaturedPlugins() {
  if (!featuredPlugins || !pluginList) return;
  try {
    const apiBase = await getApiBase();
    const webBase = await getWebBase();
    const res = await fetch(`${apiBase}/api/plugins?limit=3&sort=popular`);
    if (!res.ok) return;
    const data = await res.json();
    const items = data.items || [];
    if (items.length === 0) {
      featuredPlugins.style.display = "none";
      return;
    }
    pluginList.replaceChildren();
    for (const plugin of items) {
      const link = document.createElement("a");
      link.className = "plugin-item";
      link.href = `${webBase}/marketplace/${encodeURIComponent(plugin.slug)}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";

      const iconDiv = document.createElement("div");
      iconDiv.className = "plugin-icon";
      iconDiv.textContent = plugin.icon || (plugin.kind === "site-pack" ? "📦" : plugin.kind === "theme" ? "🎨" : "🧩");

      const infoDiv = document.createElement("div");
      infoDiv.className = "plugin-info";

      const titleDiv = document.createElement("div");
      titleDiv.className = "plugin-title";
      titleDiv.textContent = plugin.name;

      const metaDiv = document.createElement("div");
      metaDiv.className = "plugin-meta";
      const kindLabel = plugin.kind === "site-pack" ? "网址包" : plugin.kind === "theme" ? "主题" : "工作台预设";
      metaDiv.textContent = `${kindLabel} · ⭐ ${plugin.starCount || 0} · 📥 ${plugin.installCount || 0}`;

      infoDiv.appendChild(titleDiv);
      infoDiv.appendChild(metaDiv);
      link.appendChild(iconDiv);
      link.appendChild(infoDiv);
      pluginList.appendChild(link);
    }
    featuredPlugins.style.display = "block";
  } catch (err) {
    console.warn("[山羊胡] 热门插件加载失败:", err);
  }
}

checkHealth();
loadFeaturedPlugins();
