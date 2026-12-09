// 移动端可用性静态探针：对 curl 抓到的 5 个页面 HTML 做可核验的量化检查
// 用法: node analyze.mjs
import fs from 'node:fs';

const dir = process.argv[2] ?? '.';
const pages = ['root', 'search', 'sites', 'favorites', 'me'];
const PHONE_W = 390; // iPhone 14/15 逻辑宽度

// Tailwind 高度 -> px（1rem = 16px）
const H_PX = { 5: 20, 6: 24, 7: 28, 8: 32, 9: 36, 10: 40, 11: 44, 12: 48, 13: 52, 14: 56 };
// Tailwind 宽度 -> px
const W_PX = { 6: 24, 7: 28, 8: 32, 9: 36, 10: 40, 11: 44, 12: 48, 16: 64, 20: 80 };

const out = [];
const report = (p, label, count, samples = []) => {
  out.push(`${p}\t${label}\t${count}`);
  for (const s of samples) out.push(`    | ${s}`);
};

for (const p of pages) {
  const html = fs.readFileSync(`${dir}/${p}.html`, 'utf8');
  const tagRe = /<(a|button|input|select|summary)\b([^>]*)>/gi;
  let m;
  let interactive = 0;
  let smallTargets = [];
  let noHeight = 0;
  let fixedWide = [];
  let inlineWide = [];
  let minTouch = new Map();

  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1];
    const attrs = m[2];
    interactive++;
    const cls = (attrs.match(/class="([^"]*)"/) || [, ''])[1];
    const style = (attrs.match(/style="([^"]*)"/) || [, ''])[1];
    const href = (attrs.match(/href="([^"]*)"/) || [, ''])[1];
    const label = (href || attrs.slice(0, 60)).replace(/\s+/g, ' ');

    // 触控目标高度：取 class 里最大的 h-N；再看 py-* 与 min-h-*
    const hs = [...cls.matchAll(/(?:^|\s)h-(\d+)/g)].map(x => +x[1]);
    const minhs = [...cls.matchAll(/min-h-(\d+)/g)].map(x => +x[1]);
    const pys = [...cls.matchAll(/(?:^|\s)py-(\d+)/g)].map(x => +x[1]);
    const styleH = (style.match(/height:\s*(\d+)px/) || [, null])[1];
    const candidates = [
      ...hs.map(h => H_PX[h]).filter(Boolean),
      ...minhs.map(h => H_PX[h]).filter(Boolean),
      ...pys.map(y => y * 4 * 2).filter(Boolean), // 上下 padding 各 y*4
      styleH ? +styleH : 0,
    ];
    const best = candidates.length ? Math.max(...candidates) : 0;
    if (best === 0) {
      noHeight++;
    } else {
      minTouch.set(best, (minTouch.get(best) ?? 0) + 1);
      if (best < 44) {
        smallTargets.push(`<${tag} class="${cls.slice(0, 90)}" href="${label.slice(0, 40)}" => ${best}px`);
      }
    }

    // 内联固定宽度 > 手机宽度
    const w = (style.match(/(?:^|;)\s*width:\s*(\d+)px/) || [, null])[1];
    if (w && +w > PHONE_W) inlineWide.push(`${tag} style="${style.slice(0, 80)}" => ${w}px`);

    // class 固定宽度 > 手机宽度（w-N 换算 w-24=96px ... 只看 >= w-64）
    const cw = [...cls.matchAll(/(?:^|\s)w-(\d+)/g)].map(x => +x[1]);
    for (const c of cw) {
      const px = W_PX[c] ?? c * 4;
      if (px > PHONE_W) fixedWide.push(`${tag} class="${cls.slice(0, 80)}" => w-${c}=${px}px`);
    }
  }

  report(p, 'interactive-elements', interactive);
  report(p, 'targets-under-44px', smallTargets.length, smallTargets.slice(0, 8));
  report(p, 'targets-with-no-height-clue', noHeight);
  const heights = [...minTouch.entries()].sort((a, b) => a[0] - b[0]);
  report(p, 'height-distribution(px)', heights.length, heights.map(([k, v]) => `${k}px x${v}`));
  report(p, `inline-width>${PHONE_W}px`, inlineWide.length, inlineWide.slice(0, 5));
  report(p, `class-width>${PHONE_W}px`, fixedWide.length, fixedWide.slice(0, 5));

  // 触屏无 hover：元素初始 opacity-0，只靠 group-hover 显形，且没有 pointer-coarse / (hover:none) 兜底
  const allClassAttrs = [...html.matchAll(/class="([^"]*)"/g)].map(x => x[1]);
  const hoverRevealOnly = allClassAttrs.filter(c =>
    /(?:^|\s)opacity-0(?=\s|$)/.test(c) &&
    /group-hover[a-z/:\/-]*:opacity-100/.test(c) &&
    !/pointer-coarse:opacity-100/.test(c) &&
    !/any-pointer-coarse:opacity-100/.test(c));
  const pointerCoarseRescued = allClassAttrs.filter(c => /pointer-coarse:opacity-100/.test(c)).length;

  // 触屏无 hover：操作簇初始 pointer-events-none，只靠 group-hover 解锁
  const hoverPeOnly = allClassAttrs.filter(c =>
    /(?:^|\s)pointer-events-none(?=\s|$)/.test(c) &&
    /group-hover[a-z/:\/-]*:pointer-events-auto/.test(c) &&
    !/pointer-coarse:pointer-events-auto/.test(c) &&
    !/any-pointer-coarse:pointer-events-auto/.test(c) &&
    !/focus-within:pointer-events-auto/.test(c));

  report(p, 'opacity-0 hover-reveal WITHOUT pointer-coarse rescue', hoverRevealOnly.length, hoverRevealOnly.slice(0, 4).map(c => c.slice(0, 150)));
  report(p, 'pointer-events-none hover-only cluster (no coarse/focus rescue)', hoverPeOnly.length, hoverPeOnly.slice(0, 4).map(c => c.slice(0, 150)));
  report(p, 'pointer-coarse:opacity-100 present', pointerCoarseRescued);

  // pointer-coarse 变体在产物 CSS 里是否真的存在（源码有类，产物未必有规则）
  const coarseInHtml = (html.match(/pointer-coarse:[a-z-]+/g) || []);
  const coarseSet = new Set(coarseInHtml);
  report(p, 'pointer-coarse:* classes emitted in HTML', coarseInHtml.length, [...coarseSet].slice(0, 12));
  report(p, 'table-tag', (html.match(/<table\b/gi) || []).length);
  report(p, 'overflow-x-auto', (html.match(/overflow-x-auto/g) || []).length);
  report(p, 'whitespace-nowrap', (html.match(/whitespace-nowrap/g) || []).length);
  report(p, 'fixed-bottom-nav(fixed+bottom)', (html.match(/class="[^"]*\bfixed\b[^"]*\bbottom-/g) || []).length);
  report(p, 'grid-cols-3..6(no breakpoint)', (html.match(/class="[^"]*(?:^|\s)grid-cols-[3-9](?!:)/g) || []).length);
  report(p, 'hidden sm:block / md:hidden', (html.match(/(?:hidden (?:sm|md|lg):block|lg:hidden)/g) || []).length);
  report(p, 'text-[Npx] tiny(<12px)', (html.match(/text-\[1[01](?:\.\d)?px\]/g) || []).length);
  report(p, 'text-xs', (html.match(/(?:^|["\s])text-xs/g) || []).length);
  report(p, 'w-full', (html.match(/w-full/g) || []).length);
  report(p, 'max-w-\d+', (html.match(/max-w-\d+/g) || []).length);
  report(p, 'safe-area', (html.match(/safe-area|viewport-fit/g) || []).length);
  report(p, 'input[type=search/text]', (html.match(/<input[^>]*type="(search|text)"/gi) || []).length);
  report(p, 'aria-label', (html.match(/aria-label=/g) || []).length);
  report(p, 'touch-manipulation', (html.match(/touch-manipulation/g) || []).length);
  report(p, 'cursor-pointer', (html.match(/cursor-pointer/g) || []).length);
  report(p, 'hover-only(no active/focus)', (html.match(/hover:[a-z-]+(?![^"]*(?:active:|focus:))/g) || []).length);
}

console.log('PAGE\tMETRIC\tCOUNT');
console.log(out.join('\n'));
