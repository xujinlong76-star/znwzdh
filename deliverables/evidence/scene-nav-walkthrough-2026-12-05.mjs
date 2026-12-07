// 场景导航入口（W352）视觉走查 · 2026-12-05
// 真实浏览器（Playwright chromium）对 http://127.0.0.1:3000/ 截图 + 量取计算样式。
// 产物：deliverables/evidence/scene-nav-2026-12-05/*.png + report.json
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3000';
const OUT = resolve('deliverables/evidence/scene-nav-2026-12-05');
mkdirSync(OUT, { recursive: true });

const report = { base: BASE, shots: [], metrics: {}, console: [] };

function relLum(rgb) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
}
function parseColor(str) {
  const m = str.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 };
}
function contrast(fg, bg) {
  const L1 = relLum(fg), L2 = relLum(bg);
  const hi = Math.max(L1, L2), lo = Math.min(L1, L2);
  return Number(((hi + 0.05) / (lo + 0.05)).toFixed(2));
}

const browser = await chromium.launch();

async function open(colorScheme) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme,
    locale: 'zh-CN',
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') report.console.push(m.text().slice(0, 200));
  });
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForSelector('[data-scene-nav-entry]', { timeout: 60000 });
  await page.waitForTimeout(2500);
  return { ctx, page };
}

async function measure(page, label) {
  const entry = page.locator('[data-scene-nav-entry]');
  const box = await entry.boundingBox();
  const link = page.locator('[data-scene-nav-entry] a').first();
  const linkBox = await link.boundingBox();
  const style = await link.evaluate((el) => {
    const cs = getComputedStyle(el);
    const icon = el.querySelector('span[aria-hidden]');
    const iconCs = icon ? getComputedStyle(icon) : null;
    // 侧栏底色：向上找第一个不透明背景
    let bg = null, node = el;
    while (node && !bg) {
      const c = parseColorComputed(node);
      if (c && c.a > 0.9) bg = c;
      node = node.parentElement;
    }
    function parseColorComputed(n) {
      const cs2 = getComputedStyle(n);
      const v = cs2.backgroundColor;
      const m = v.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
      return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 };
    }
    return {
      color: cs.color,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      minHeight: cs.minHeight,
      height: cs.height,
      paddingLeft: cs.paddingLeft,
      borderRadius: cs.borderRadius,
      text: el.innerText.trim(),
      bgCollected: bg ? `rgb(${bg.rgb.join(', ')})` : null,
      iconSize: iconCs ? `${iconCs.width}x${iconCs.height}` : null,
      iconRadius: iconCs ? iconCs.borderRadius : null,
      ariaLabel: el.getAttribute('aria-label'),
      textDecoration: cs.textDecorationLine,
    };
  });
  const entryBox = await entry.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { borderBottom: cs.borderBottomWidth + ' ' + cs.borderBottomColor, padding: cs.padding };
  });
  const fg = parseColor(style.color);
  const bg = style.bgCollected ? parseColor(style.bgCollected) : null;
  report.metrics[label] = {
    entryRegion: box,
    linkBox,
    ...style,
    entryBox,
    contrastTextVsSidebar: fg && bg ? contrast(fg.rgb, bg.rgb) : null,
  };
  return { box, linkBox };
}

const light = await open('light');
const lb = await measure(light.page, 'light-expanded');

// 侧栏区域截图（入口 + 下面一截分类树，验证「与分类树并列」）
await light.page.screenshot({
  path: resolve(OUT, '01-sidebar-light-expanded.png'),
  clip: { x: Math.max(0, lb.box.x - 2), y: 0, width: lb.box.width + 4, height: 560 },
});
report.shots.push('01-sidebar-light-expanded.png');

// 全屏首屏，看入口在页面整体中的位置
await light.page.screenshot({ path: resolve(OUT, '02-home-light-1440.png') });
report.shots.push('02-home-light-1440.png');

// 悬停态
await light.page.locator('[data-scene-nav-entry] a').first().hover();
await light.page.waitForTimeout(300);
await light.page.screenshot({
  path: resolve(OUT, '03-sidebar-light-hover.png'),
  clip: { x: Math.max(0, lb.box.x - 2), y: 0, width: lb.box.width + 4, height: 300 },
});
report.shots.push('03-sidebar-light-hover.png');
report.metrics['light-hover'] = await light.page
  .locator('[data-scene-nav-entry] a')
  .first()
  .evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, color: cs.color, outline: cs.outline };
  });

// 键盘 focus 态（Tab 进入未验证，直接 focus 验 focus-visible 视觉）
await light.page.locator('[data-scene-nav-entry] a').first().focus();
await light.page.keyboard.press('Shift+Tab');
await light.page.keyboard.press('Tab');
await light.page.waitForTimeout(200);
report.metrics['focus-visible'] = await light.page
  .locator('[data-scene-nav-entry] a')
  .first()
  .evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      matchesFocusVisible: el.matches(':focus-visible'),
      outline: cs.outline,
      boxShadow: cs.boxShadow,
      ringColor: cs.getPropertyValue('--tw-ring-color'),
    };
  });

// 折叠态：点侧栏折叠按钮
const collapseBtn = light.page
  .locator('button[aria-label*="折叠"], button[aria-label*="收起"], button[title*="折叠"], button[title*="收起"]')
  .first();
report.metrics['collapseBtnFound'] = (await collapseBtn.count()) > 0;
if ((await collapseBtn.count()) > 0) {
  await collapseBtn.click();
  await light.page.waitForTimeout(900);
  const collapsedEntry = light.page.locator('[data-scene-nav-entry]');
  const cb = await collapsedEntry.boundingBox();
  report.metrics['collapsed'] = {
    region: cb,
    linkCount: await collapsedEntry.locator('a').count(),
    linkBox: await collapsedEntry.locator('a').first().boundingBox().catch(() => null),
    ariaLabel: await collapsedEntry.locator('a').first().getAttribute('aria-label').catch(() => null),
    title: await collapsedEntry.locator('a').first().getAttribute('title').catch(() => null),
  };
  await light.page.screenshot({
    path: resolve(OUT, '04-sidebar-light-collapsed.png'),
    clip: { x: 0, y: 0, width: 140, height: 560 },
  });
  report.shots.push('04-sidebar-light-collapsed.png');
}
await light.ctx.close();

// 暗色
const dark = await open('dark');
await measure(dark.page, 'dark-expanded');
await dark.page.screenshot({
  path: resolve(OUT, '05-sidebar-dark-expanded.png'),
  clip: { x: Math.max(0, lb.box.x - 2), y: 0, width: lb.box.width + 4, height: 560 },
});
report.shots.push('05-sidebar-dark-expanded.png');
await dark.page.screenshot({ path: resolve(OUT, '06-home-dark-1440.png') });
report.shots.push('06-home-dark-1440.png');
await dark.ctx.close();

// 390 窄屏：侧栏应隐藏，入口在哪里（或不存在）
const mobile = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  colorScheme: 'light',
  locale: 'zh-CN',
});
const mp = await mobile.newPage();
await mp.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 120000 });
await mp.waitForTimeout(3000);
report.metrics['mobile-390'] = {
  sceneEntryVisible: await mp
    .locator('[data-scene-nav-entry]')
    .isVisible()
    .catch(() => false),
  scenesLinksOnPage: await mp.locator('a[href="/scenes"]').count(),
  scenesLinksVisible: await mp.locator('a[href="/scenes"]:visible').count(),
};
await mp.screenshot({ path: resolve(OUT, '07-home-390.png') });
report.shots.push('07-home-390.png');
await mobile.close();

await browser.close();
writeFileSync(resolve(OUT, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report.metrics, null, 2));
console.log('SHOTS:', report.shots.join(', '));
