import fs from 'node:fs';

// 抓一个站点首页，打印其中含 icon 的 link 标签；抓失败只打印错误信息
async function checkSite(name, url) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
    const text = await res.text();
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
