// 场景入口视觉权重对比 + 移动抽屉可达性 · 2026-12-05（第二轮）
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3000';
const OUT = resolve('deliverables/evidence/scene-nav-2026-12-05');
mkdirSync(OUT, { recursive: true });
const out = {};

const browser = await chromium.launch();

function toRgbInPage() {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 1;
  const ctx = cv.getContext('2d');
  return (color) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2], d[3] / 255];
  };
}
function lum([r, g, b]) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function cr(a, b) {
  const l1 = lum(a), l2 = lum(b);
  return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
}

async function probe(colorScheme) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme,
    locale: 'zh-CN',
  });
  const page = await ctx.newPage();
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForSelector('[data-scene-nav-entry]', { timeout: 60000 });
  await page.waitForTimeout(2500);

  const data = await page.evaluate(toRgbInPage.toString().replace(/^/, '') && (() => null));
  const res = await page.evaluate((fnSrc) => {
    const toRgb = eval('(' + fnSrc + ')')();
    const svg = (el) => {
      const cs = getComputedStyle(el);
      return {
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        height: cs.height,
        minHeight: cs.minHeight,
        color: cs.color,
        rgb: toRgb(cs.color),
        bg: cs.backgroundColor,
        bgRgb: toRgb(cs.backgroundColor),
        padding: cs.padding,
        gap: cs.gap,
        borderRadius: cs.borderRadius,
      };
    };
    function describe(el) {
      if (!el) return null;
      const link = el.tagName === 'A' ? el : el.querySelector('a') || el;
      const iconTile = link.querySelector('span[aria-hidden]');
      const icon = iconTile ? iconTile.querySelector('svg') : null;
      const label = link.querySelector('span:not([aria-hidden])');
      const r = (n) => (n ? n.getBoundingClientRect() : null);
      const rect = (n) => {
        const b = r(n);
        return b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } : null;
      };
      return {
        row: svg(link),
        iconTile: iconTile ? { ...svg(iconTile), rect: rect(iconTile) } : null,
        iconColor: icon ? { color: getComputedStyle(icon).color, rgb: toRgb(getComputedStyle(icon).color) } : null,
        labelRect: rect(label),
        labelColor: label ? { color: getComputedStyle(label).color, rgb: toRgb(getComputedStyle(label).color) } : null,
        linkRect: rect(link),
        tag: link.tagName,
      };
    }
    // 场景入口
    const sceneNav = document.querySelector('[data-scene-nav-entry]');
    // 首个分类行：分类树里第一个带 aria-expanded 的按钮/链接
    const catRoot = document.querySelector('[data-category-nav], nav[aria-label*="分类"]') || document.body;
    const firstCat =
      catRoot.querySelector('a[href^="/category"], button[aria-expanded]') ||
      document.querySelector('a[href^="/category"], button[aria-expanded]');
    // 侧栏底色
    let bgNode = sceneNav;
    let sidebarBg = null;
    while (bgNode) {
      const c = toRgb(getComputedStyle(bgNode).backgroundColor);
      if (c[3] > 0.9) { sidebarBg = { css: getComputedStyle(bgNode).backgroundColor, rgb: c }; break; }
      bgNode = bgNode.parentElement;
    }
    return {
      scene: describe(sceneNav),
      firstCategory: firstCat ? describe(firstCat) : null,
      firstCategoryTag: firstCat ? (firstCat.tagName + ' ' + (firstCat.getAttribute('href') ?? '')) : null,
      sidebarBg,
      divider: (() => {
        const cs = getComputedStyle(sceneNav);
        return { width: cs.borderBottomWidth, color: cs.borderBottomColor, rgb: toRgb(cs.borderBottomColor) };
      })(),
    };
  }, toRgbInPage.toString());

  // 键盘 Tab 顺序：从 body 开始连按 Tab，记录前 12 个焦点元素的标识
  await page.evaluate(() => document.body.focus());
  const order = [];
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    const cur = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el) return null;
      return {
        tag: el.tagName,
        text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 18),
        href: el.getAttribute('href'),
        inSceneNav: !!el.closest('[data-scene-nav-entry]'),
      };
    });
    order.push(cur);
  }
  res.tabOrder = order;

  const outPath = resolve(OUT, `probe-${colorScheme}.json`);
  return { res, page, ctx, outPath };
}

for (const scheme of ['light', 'dark']) {
  const { res, page, ctx, outPath } = await probe(scheme);
  // 计算对比度
  const contrast = {};
  if (res.scene && res.sidebarBg) {
    contrast.sceneLabelVsSidebar = cr(res.scene.labelColor.rgb, res.sidebarBg.rgb);
    if (res.scene.iconColor) contrast.sceneIconVsSidebar = cr(res.scene.iconColor.rgb, res.sidebarBg.rgb);
    if (res.scene.iconTile) contrast.sceneIconTileBgVsSidebar = cr(res.scene.iconTile.bgRgb.slice(0, 3), res.sidebarBg.rgb);
    contrast.sceneIconVsTile = res.scene.iconColor ? cr(res.scene.iconColor.rgb, res.scene.iconTile.bgRgb.slice(0, 3)) : null;
    contrast.dividerVsSidebar = cr(res.divider.rgb.slice(0, 3), res.sidebarBg.rgb);
  }
  if (res.firstCategory && res.firstCategory.labelColor && res.sidebarBg) {
    contrast.catLabelVsSidebar = cr(res.firstCategory.labelColor.rgb, res.sidebarBg.rgb);
    if (res.firstCategory.iconColor)
      contrast.catIconVsSidebar = cr(res.firstCategory.iconColor.rgb, res.sidebarBg.rgb);
  }
  out[scheme] = { ...res, contrast };
  writeFileSync(outPath, JSON.stringify({ ...res, contrast }, null, 2), 'utf8');
  await ctx.close();
}

// 移动 390：点菜单，看抽屉里的场景入口
{
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
    locale: 'zh-CN',
  });
  const page = await ctx.newPage();
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForTimeout(3000);
  const triggers = await page.evaluate(() => {
    const bs = [...document.querySelectorAll('button')];
    return bs
      .map((b, i) => ({
        i,
        label: (b.getAttribute('aria-label') || b.innerText || b.title || '').trim().slice(0, 20),
        visible: !!(b.offsetWidth || b.offsetHeight),
      }))
      .filter((b) => b.visible && /菜单|导航|menu|目录|侧栏|更多/i.test(b.label));
  });
  out.mobileMenuButtons = triggers;
  let opened = false;
  if (triggers.length) {
    const btn = page.getByRole('button', { name: new RegExp(triggers[0].label, 'i') }).first();
    try { await btn.click({ timeout: 5000 }); opened = true; } catch (e) { out.mobileMenuError = String(e).slice(0, 160); }
  }
  await page.waitForTimeout(1200);
  out.mobileAfterOpen = {
    opened,
    sceneEntryVisible: await page.locator('[data-scene-nav-entry]').isVisible().catch(() => false),
    sceneEntryBox: await page.locator('[data-scene-nav-entry]').boundingBox().catch(() => null),
    sceneLinkBox: await page.locator('[data-scene-nav-entry] a').first().boundingBox().catch(() => null),
  };
  await page.screenshot({ path: resolve(OUT, '08-mobile-drawer-390.png') });
  await ctx.close();
}

await browser.close();
writeFileSync(resolve(OUT, 'weight-report.json'), JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify(out, null, 2).slice(0, 12000));
