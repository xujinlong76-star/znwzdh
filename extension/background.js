// MV3 service worker 占位：后续切片接收藏变更水位轮询（/api/favorites/version）与徽标提醒。
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(["anonId"], (got) => {
    if (!got.anonId) chrome.storage.local.set({ anonId: "ext-" + crypto.randomUUID() });
  });
});
