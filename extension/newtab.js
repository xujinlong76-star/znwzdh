// 新标签页工作台：任务搜索 + 收藏快捷到达（复用站内 API，零本地数据副本）
const qEl = document.getElementById("q");
const statusEl = document.getElementById("status");
const resultsEl = document.getElementById("results");
const favoritesEl = document.getElementById("favorites");

function card(site) {
  const a = document.createElement("a");
  a.className = "card";
  // 目录/收藏数据不可信：仅放行 http/https，javascript:/data:/file: 等渲染为不可点卡片
  let safeUrl = null;
  try {
    const u = new URL(site.url);
    if (u.protocol === "http:" || u.protocol === "https:") safeUrl = u.href;
  } catch { /* 非法 URL 不可点 */ }
  if (safeUrl) a.href = safeUrl;
  const b = document.createElement("b");
  b.textContent = site.title || site.url;
  const span = document.createElement("span");
  span.textContent = site.description || "";
  a.append(b, span);
  return a;
}

let timer = null;
let searchSeq = 0;
qEl.addEventListener("input", () => {
  clearTimeout(timer);
  const seq = ++searchSeq;
  const q = qEl.value.trim();
  if (!q) { resultsEl.replaceChildren(); statusEl.textContent = ""; return; }
  timer = setTimeout(async () => {
    statusEl.textContent = "搜索中…";
    try {
      const sites = await searchSites(q);
      if (seq !== searchSeq) return; // 旧响应不得覆盖新输入（含清空后回填）
      resultsEl.replaceChildren(...sites.map(card));
      statusEl.textContent = sites.length ? "" : "没有找到匹配工具，换个说法试试。";
    } catch {
      if (seq !== searchSeq) return;
      statusEl.textContent = "搜索暂时不可用，请稍后再试。";
    }
  }, 250);
});

(async () => {
  try {
    const favs = await listFavorites();
    const sites = favs.map((f) => f.site || f).filter((s) => s && s.url);
    favoritesEl.replaceChildren(...sites.slice(0, 24).map(card));
    if (!sites.length) favoritesEl.textContent = "还没有收藏，去 58q8.com 收藏常用工具后这里直达。";
  } catch {
    favoritesEl.textContent = "收藏加载失败（未登录或网络问题）。";
  }
})();
