// 弹窗：当前页验真提示 + 一键收藏
const msg = document.getElementById("msg");
let currentTab = null;

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab;
  if (!tab?.url?.startsWith("http")) { msg.textContent = "当前页不是网站。"; return; }
  const host = new URL(tab.url).hostname;
  try {
    const matched = await verifyHost(host);
    msg.textContent = matched.length
      ? `「${matched[0].title}」已收录于58q8目录，域名与收录官网一致。`
      : "该域名未在58q8目录收录，请自行核对是否为官网，谨防仿冒。";
  } catch {
    msg.textContent = "验真查询暂时不可用。";
  }
})();

document.getElementById("open").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://www.58q8.com" });
});

document.getElementById("fav").addEventListener("click", async () => {
  if (!currentTab?.url) return;
  const host = new URL(currentTab.url).hostname;
  try {
    const matched = await verifyHost(host);
    if (!matched.length) { msg.textContent = "未收录站点暂不能直接收藏，请到站内提交收录。"; return; }
    await addFavorite(matched[0].id);
    msg.textContent = "已收藏到工作台。";
  } catch {
    msg.textContent = "收藏失败，请确认已在站内登录后重试。";
  }
});
