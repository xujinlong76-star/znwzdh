import fs from 'node:fs';

// 有界读响应文本：上限 maxBytes，超限截断（SSRF-27）。
async function readLimitedText(res, maxBytes) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel(); break; }
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
  } finally { reader.releaseLock(); }
  return out;
}

// 抓一个站点首页，打印其中含 icon 的 link 标签；抓失败只打印错误信息
async function checkSite(name, url) {
  try {
    // 重定向保持跟随：5 个 URL 是写死的公开首页，探活本就需要跟到最终页，
    // 且请求不带凭据；超时 10s + 正文上限 1MB。
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, signal: AbortSignal.timeout(10_000) });
    const text = await readLimitedText(res, 1024 * 1024);
    const links = [...text.matchAll(/<link[^>]+>/gi)].map(m => m[0]).filter(l => l.includes('icon'));
    console.log(`=== ${name} (${url}) ===`);
    links.forEach(l => console.log('  ', l));
  } catch (e) {
    console.log(`=== ${name} ERROR ===`, e.message);
  }
}

// 逐个检查 Doubao、Yiyan、Lingma、Runway、Kimi 五个站点的图标 link
async function run() {
  await checkSite('Doubao', 'https://www.doubao.com/');
  await checkSite('Yiyan', 'https://yiyan.baidu.com/');
  await checkSite('Lingma', 'https://lingma.aliyun.com/');
  await checkSite('Runway', 'https://runwayml.com/');
  await checkSite('Kimi', 'https://kimi.moonshot.cn/');
}

run();
