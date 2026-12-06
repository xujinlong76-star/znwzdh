// D1 方案① 落地前的一次实测：浅色侧栏边框对比度是否真 ≥1.2:1
// 运维建议判据写「浅色必须有可见边框（border 对比 ≥1.2:1）」，这个数必须先实测确认，
// 不能先写进判据再发现不达标。
import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3010';

function lin(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
const relLum = (p) => 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2]);
const cr = (a, b) => {
  const l1 = relLum(a), l2 = relLum(b);
  return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(3));
};

const browser = await chromium.launch();
const res = {};

for (const scheme of ['light', 'dark']) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme, locale: 'zh-CN' });
  const page = await ctx.newPage();
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForTimeout(4000);

  const d = await page.evaluate(() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 1;
    const cx = cv.getContext('2d');
    const toRgb = (color) => {
      cx.clearRect(0, 0, 1, 1);
      cx.fillStyle = '#000';
      cx.fillStyle = color;
      cx.fillRect(0, 0, 1, 1);
      const x = cx.getImageData(0, 0, 1, 1).data;
      return [x[0], x[1], x[2], x[3] / 255];
    };
    const aside = document.querySelector('[class*="group/sidebar"]');
    const cs = getComputedStyle(aside);
    const side = toRgb(cs.backgroundColor);
    const canvas = toRgb(getComputedStyle(document.body).backgroundColor);
    const border = toRgb(cs.borderRightColor);
    // 边框实际渲染色 = 半透明边框叠在侧栏底上
    const a = border[3];
    const composited = [0, 1, 2].map((i) => Math.round(border[i] * a + side[i] * (1 - a)));
    return {
      sidebarBg: side,
      canvasBg: canvas,
      borderRaw: border,
      borderAlpha: a,
      borderComposited: composited,
    };
  });

  d.borderVsSidebar = cr(d.borderComposited, d.sidebarBg.slice(0, 3));
  d.borderVsCanvas = cr(d.borderComposited, d.canvasBg.slice(0, 3));
  d.meets12 = d.borderVsSidebar >= 1.2;
  res[scheme] = d;
  await ctx.close();
}

await browser.close();
writeFileSync(resolve('deliverables/evidence/dark-item1-2026-12-19/border-check.json'), JSON.stringify(res, null, 2), 'utf8');
console.log(JSON.stringify(res, null, 2));
