// 新标签页工作台：任务搜索 + 收藏快捷到达（复用站内 API，零本地数据副本）
const qEl = document.getElementById("q");
const statusEl = document.getElementById("status");
const resultsEl = document.getElementById("results");
const favoritesEl = document.getElementById("favorites");

function card(site) {
  const a = document.createElement("a");
  a.className = "card";
  a.href = site.url;
  const b = document.createElement("b");
  b.textContent = site.title || site.url;
  const span = document.createElement("span");
  span.textContent = site.description || "";
  a.append(b, span);
  return a;
}

let timer = null;
qEl.addEventListener("input", () => {
  clearTimeout(timer);
  const q = qEl.value.trim();
  if (!q) { resultsEl.replaceChildren(); statusEl.textContent = ""; return; }
  timer = setTimeout(async () => {
    statusEl.textContent = "搜索中…";
    try {
      const sites = await searchSites(q);
      resultsEl.replaceChildren(...sites.map(card));
      statusEl.textContent = sites.length ? "" : "没有找到匹配工具，换个说法试试。";
    } catch {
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
