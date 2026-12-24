// 选项页：个人令牌存 chrome.storage.local，shared.js 读取后走 Bearer。
const tokenEl = document.getElementById("token");
const msgEl = document.getElementById("msg");

(async () => {
  const got = await chrome.storage.local.get(["apiToken"]);
  if (got.apiToken) msgEl.textContent = "已保存令牌（不回显）。保存新令牌将覆盖。";
})();

document.getElementById("save").addEventListener("click", async () => {
  const token = tokenEl.value.trim();
  if (!token) { msgEl.textContent = "令牌为空，未保存。"; return; }
  await chrome.storage.local.set({ apiToken: token });
  tokenEl.value = "";
  msgEl.textContent = "已保存。打开新标签页即可看到账号收藏。";
});

document.getElementById("clear").addEventListener("click", async () => {
  await chrome.storage.local.remove(["apiToken"]);
  tokenEl.value = "";
  msgEl.textContent = "已清除，回到匿名身份。";
});
