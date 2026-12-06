// 项 2 实测：侧栏内文字对侧栏底的对比度（当前态 = 未改文字 token）
// 取样策略：在侧栏 DOM 里逐个取可见文本节点的 computed color 与自身有效底色，
// 按 WCAG 算对比度，找出最差的那几处。判据 AC：全部 ≥4.5:1（正文级）。
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3010';
const OUT = resolve('deliverables/evidence/dark-item2-2026-12-19');
mkdirSync(OUT, { recursive: true });

function lin(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
const relLum = (p) => 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2]);
const cr = (a, b) => {
  const l1 = relLum(a), l2 = relLum(b);
  return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
};
const lstar = (p) => {
  const Y = relLum(p);
  return Number((Y > 0.008856 ? 116 * Math.cbrt(Y) - 16 : 903.3 * Y).toFixed(2));
};

const browser = await chromium.launch();
const report = { base: BASE, modes: {} };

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
    const blend = (fg, bg) => {
      const a = fg[3];
      return [0, 1, 2].map((i) => Math.round(fg[i] * a + bg[i] * (1 - a)));
    };
    const aside = document.querySelector('[class*="group/sidebar"]');
    if (!aside) return { error: 'sidebar not found' };
    const sidebarBg = toRgb(getComputedStyle(aside).backgroundColor).slice(0, 3);

    // 收集侧栏里所有可见、含文本、非纯图标容器的最深元素
    const items = [];
    const walk = (el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (own) {
        const txt = el.textContent.trim().replace(/\s+/g, ' ').slice(0, 24);
        const colorRaw = toRgb(cs.color);
        // 逐级向上找最近的非透明背景，合成到最外层
        let bg = [255, 255, 255, 1];
        let node = el;
        const stack = [];
        while (node && node !== document.documentElement) {
          const c = toRgb(getComputedStyle(node).backgroundColor);
          if (c[3] > 0.01) stack.push(c);
          node = node.parentElement;
        }
        bg = [...sidebarBg, 1];
        for (let i = stack.length - 1; i >= 0; i--) bg = [...blend(stack[i], bg), 1];
        const fg = blend(colorRaw, bg);
        items.push({
          text: txt,
          cls: (el.getAttribute('class') || '').slice(0, 60),
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          colorCss: cs.color,
          fg,
          bg: bg.slice(0, 3),
        });
      }
      for (const c of el.children) walk(c);
    };
    walk(aside);
    return { sidebarBg, items };
  });

  if (d.error) {
    report.modes[scheme] = d;
    await ctx.close();
    continue;
  }

  const scored = d.items.map((it) => ({
    ...it,
    contrast: cr(it.fg, it.bg),
    lstarDelta: Math.abs(lstar(it.fg) - lstar(it.bg)),
  }));
  scored.sort((a, b) => a.contrast - b.contrast);

  const fails = scored.filter((s) => s.contrast < 4.5);
  report.modes[scheme] = {
    sidebarBg: d.sidebarBg,
    textNodes: scored.length,
    minContrast: scored[0] ? scored[0].contrast : null,
    failsUnder4_5: fails.length,
    worst5: scored.slice(0, 5),
    allFails: fails.map((f) => ({ text: f.text, cls: f.cls, fontSize: f.fontSize, contrast: f.contrast })),
  };

  await page.screenshot({ path: resolve(OUT, `sidebar-${scheme}.png`), clip: { x: 0, y: 0, width: 300, height: 640 } });
  await page.screenshot({ path: resolve(OUT, `home-${scheme}.png`) });
  await ctx.close();
}

await browser.close();
writeFileSync(resolve(OUT, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
for (const [m, v] of Object.entries(report.modes)) {
  console.log(`=== ${m} ===`);
  console.log(JSON.stringify(v, null, 2).slice(0, 3000));
}
