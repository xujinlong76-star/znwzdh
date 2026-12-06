// 项 1 验收取证：侧栏底 vs 画布底的明度差（判据 D1: 3%~5%）
// 用 canvas 取真值（不读 HSL 数字，HSL 不是感知明度），WCAG 相对亮度比。
// 真实浏览器 + 浅/暗双态截图。
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3000';
const OUT = resolve('deliverables/evidence/dark-item1-2026-12-19');
mkdirSync(OUT, { recursive: true });
const report = { base: BASE, shots: [], metrics: {}, consoleErrors: [] };

function lum(rgb) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}
function cr(a, b) {
  const l1 = lum(a), l2 = lum(b);
  return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
}
// 明度差（感知百分比）：用 HSL 的 L 仅供对照，真判据用 Lstar 近似
function lstar(rgb) {
  const Y = lum(rgb);
  return Y > 0.008856 ? 116 * Math.cbrt(Y) - 16 : 903.3 * Y;
}

const browser = await chromium.launch();

async function probe(scheme) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: scheme,
    locale: 'zh-CN',
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') report.consoleErrors.push(m.text().slice(0, 160));
  });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForTimeout(4000);

  const data = await page.evaluate(() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 1;
    const cx = cv.getContext('2d');
    const toRgb = (color) => {
      cx.clearRect(0, 0, 1, 1);
      cx.fillStyle = '#000';
      cx.fillStyle = color;
      cx.fillRect(0, 0, 1, 1);
      const d = cx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    // 找侧栏：带 group/sidebar 的根容器
    const aside = document.querySelector('aside, [class*="group/sidebar"]');
    const asideCs = aside ? getComputedStyle(aside) : null;
    // 画布：<body> 或主内容区
    const bodyCs = getComputedStyle(document.body);
    const main = document.querySelector('main');
    const mainCs = main ? getComputedStyle(main) : null;
    return {
      sidebar: asideCs
        ? {
            cls: (aside.getAttribute('class') || '').slice(0, 120),
            bg: asideCs.backgroundColor,
            bgRgb: toRgb(asideCs.backgroundColor),
            borderRight: asideCs.borderRightWidth + ' ' + asideCs.borderRightColor,
            borderRightRgb: toRgb(asideCs.borderRightColor),
            width: aside.getBoundingClientRect().width,
            x: aside.getBoundingClientRect().x,
          }
        : null,
      body: { bg: bodyCs.backgroundColor, bgRgb: toRgb(bodyCs.backgroundColor) },
      main: mainCs
        ? { bg: mainCs.backgroundColor, bgRgb: toRgb(mainCs.backgroundColor) }
        : null,
      htmlClass: document.documentElement.className,
      // 侧栏里的文字色抽样（第一处可见文本）
      sidebarText: (() => {
        if (!aside) return null;
        const els = [...aside.querySelectorAll('span, a, div')].filter(
          (e) => e.innerText && e.innerText.trim() && getComputedStyle(e).color,
        );
        for (const e of els) {
          const cs = getComputedStyle(e);
          const rgb = toRgb(cs.color);
          if (rgb[3] > 0.5 && e.innerText.trim().length < 12) {
            return { text: e.innerText.trim().slice(0, 10), color: cs.color, rgb };
          }
        }
        return null;
      })(),
    };
  });

  const m = { ...data };
  if (data.sidebar && data.sidebar.bgRgb[3] > 0.01) {
    const side = data.sidebar.bgRgb.slice(0, 3);
    const canvas = data.main && data.main.bgRgb[3] > 0.01 ? data.main.bgRgb.slice(0, 3) : data.body.bgRgb.slice(0, 3);
    m.computed = {
      sidebarRgb: side,
      canvasRgb: canvas,
      contrastRatio: cr(side, canvas),
      lstarSidebar: Number(lstar(side).toFixed(2)),
      lstarCanvas: Number(lstar(canvas).toFixed(2)),
      lstarDelta: Number(Math.abs(lstar(side) - lstar(canvas)).toFixed(2)),
      lstarDeltaPercentOfCanvas: Number((Math.abs(lstar(side) - lstar(canvas)) / Math.max(1, lstar(canvas)) * 100 * (scheme === 'dark' ? 1 : 1)).toFixed(2)),
    };
    if (data.sidebarText) {
      m.computed.sidebarTextVsSidebar = cr(data.sidebarText.rgb.slice(0, 3), side);
      m.computed.sidebarTextLstarDelta = Number(Math.abs(lstar(data.sidebarText.rgb.slice(0, 3)) - lstar(side)).toFixed(2));
    }
    m.computed.borderVsSidebar = cr(data.sidebar.borderRightRgb.slice(0, 3), side);
  }
  report.metrics[scheme] = m;

  // 截图：侧栏区域 + 全屏
  const w = data.sidebar ? Math.min(300, data.sidebar.width + 20) : 300;
  await page.screenshot({ path: resolve(OUT, `sidebar-${scheme}.png`), clip: { x: 0, y: 0, width: w, height: 620 } });
  report.shots.push(`sidebar-${scheme}.png`);
  await page.screenshot({ path: resolve(OUT, `home-${scheme}.png`) });
  report.shots.push(`home-${scheme}.png`);

  await ctx.close();
}

await probe('light');
await probe('dark');
await browser.close();

writeFileSync(resolve(OUT, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report.metrics, null, 2));
console.log('SHOTS:', report.shots.join(', '));
console.log('CONSOLE ERRORS:', report.consoleErrors.length);
