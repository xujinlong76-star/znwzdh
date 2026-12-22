// MV3 service worker 占位：后续切片接收藏变更水位轮询（/api/favorites/version）与徽标提醒。
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(["anonId"], (got) => {
    // 匿名身份必须是 anon- 前缀：/api/hub/* 代理只认 anon-[A-Za-z0-9_-]{8,64}，
    // 其余自称一律 403（v0.1 种过 ext-*，这里连存量一起迁移）。
    if (!/^anon-[A-Za-z0-9_-]{8,64}$/.test(got.anonId || "")) {
      chrome.storage.local.set({ anonId: "anon-" + crypto.randomUUID() });
    }
  });
});
