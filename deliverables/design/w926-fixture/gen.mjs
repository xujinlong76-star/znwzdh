import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const outDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const tmp = os.tmpdir()
const after = fs.readFileSync(path.join(tmp, 'w940-after.css'), 'utf8')
const rule = 'div[aria-label$=" 图标"],\ndiv:has(> div[aria-label$=" 图标"]) {\n  border-radius: 0 !important;\n}\n'
if (!after.includes(rule)) throw new Error('RULE_NOT_FOUND')
fs.writeFileSync(path.join(outDir, 'after.css'), after, 'utf8')
fs.writeFileSync(path.join(outDir, 'before.css'), after.replace(rule, ''), 'utf8')

const sites = [
  ['Cloudflare Pages', 'C', 'https://www.cloudflare.com/favicon.ico', 'linear-gradient(135deg,#f38020,#faad3f)', '#fff'],
  ['DALL-E 3', 'D', 'https://openai.com/favicon.ico', 'linear-gradient(135deg,#10a37f,#0d8c6d)', '#fff'],
  ['Universal Data Tool', 'U', '/brand-icons/github-com-039657.png', 'linear-gradient(135deg,#6366f1,#8b5cf6)', '#fff'],
  ['OpenVINO', 'O', '/brand-icons/github-com-06b532.png', 'linear-gradient(135deg,#0ea5e9,#2563eb)', '#fff'],
  ['Unsloth', 'U', '/brand-icons/github-com-10c2cd.png', 'linear-gradient(135deg,#f59e0b,#d97706)', '#fff'],
  ['Trading Economics', 'T', '/brand-icons/tradingeconomics-com.svg', 'linear-gradient(135deg,#14b8a6,#0d9488)', '#fff'],
]
function favicon(title, mono, extraClass) {
  const s = sites.find((x) => x[0] === title)
  return `<div class="relative w-full h-full flex items-center justify-center overflow-hidden rounded-xs select-none ${extraClass}" title="${title}" aria-label="${title} 图标">` +
    `<div class="absolute inset-0 flex items-center justify-center font-bold rounded-xs" style="background:${s[3]};color:${s[4]}"><span class="leading-none font-semibold tracking-wider select-none">${mono}</span></div>` +
    `</div>`
}
function card(title, mono, desc) {
  return `<article class="site-card rounded-xl border border-border/70 bg-card p-4 shadow-2xs flex items-start gap-3" data-card="${title}">` +
    `<div class="icon-wrap shrink-0 w-[var(--density-icon-size,2.5rem)] h-[var(--density-icon-size,2.5rem)] rounded-[10px] p-1.5 bg-muted/40 border border-border/50 flex items-center justify-center overflow-hidden">${favicon(title, mono, 'w-full h-full')}</div>` +
    `<div class="min-w-0 flex-1"><h3 class="text-sm font-semibold text-foreground truncate">${title}</h3>` +
    `<p class="nav-site-desc text-[13px] leading-[20px] text-muted-foreground line-clamp-2 mt-0">${desc}</p></div>` +
    `<button class="rounded-lg border border-border/70 px-2.5 py-1 text-xs text-muted-foreground">访问</button></article>`
}
const html = (cssName) => `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>W926 卡片图标区直角核验 · ${cssName}</title><link rel="stylesheet" href="./${cssName}.css"><style>body{margin:0;background:hsl(var(--background));color:hsl(var(--foreground));font-family:var(--font-sans)}.wrap{max-width:1200px;margin:0 auto;padding:20px}.grid{display:grid;grid-template-columns:1fr;gap:12px}@media(min-width:900px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}}.hero{display:flex;align-items:center;gap:16px;padding:16px;margin-bottom:16px}.hero-box{flex-shrink:0;width:64px;height:64px;border-radius:1rem;background:hsl(var(--muted)/0.6);border:1px solid hsl(var(--border)/0.6);padding:8px;overflow:hidden}.nav-box{flex-shrink:0;width:40px;height:40px;border-radius:10px;border:1px solid hsl(var(--border)/0.5);background:hsl(var(--muted)/0.4);padding:6px;overflow:hidden}.pill{display:inline-flex;min-height:24px;align-items:center;border-radius:9999px;padding:0 10px;background:hsl(var(--muted)/0.8);font-size:12px}</style></head><body><div class="wrap"><h1 style="font-size:16px;font-weight:700;margin:0 0 12px">W926 卡片图标区直角核验 · ${cssName} · 字母兜底触发集样例</h1>` +
`<section class="hero rounded-2xl border border-border/70 bg-card/50 p-4"><div class="hero-box">${favicon('Cloudflare Pages', 'C', 'w-full h-full rounded-xl object-contain')}</div><div><div style="font-weight:700">Cloudflare Pages</div><div class="pill">外链 favicon · 批次 C</div><p class="text-xs text-muted-foreground">真实 favicon 优先；加载失败落字母徽标（红线待拍板）</p></div></section>` +
`<div class="grid">` + sites.map((s) => card(s[0], s[1], '样例描述：' + s[2] + ' · 字母兜底触发集成员（211 并集）')).join('') + `</div>` +
`<section class="rounded-xl border border-border/70 bg-card p-4" style="margin-top:12px"><div class="nav-box">${favicon('Unsloth', 'U', 'h-full w-full rounded-lg object-contain')}</div><span class="pill">非目标面：胶囊仍圆角</span></section>` +
`<pre id="probe" style="font-size:11px;white-space:pre-wrap;margin-top:16px"></pre></div>` +
`<script>const q=(s)=>document.querySelector(s);const cs=(el)=>getComputedStyle(el);const rows=[];const iconWrap=q('.icon-wrap');const favRoot=q('[aria-label="Cloudflare Pages 图标"]');const heroBox=q('.hero-box');const navBox=q('.nav-box');const card=q('[data-card]');const btn=q('button');const pill=q('.pill');rows.push(['icon-wrap.borderRadius',cs(iconWrap).borderRadius,'size',iconWrap.getBoundingClientRect().width+'x'+iconWrap.getBoundingClientRect().height].join(' | '));rows.push(['SiteFaviconRoot.borderRadius',cs(favRoot).borderRadius,'size',favRoot.getBoundingClientRect().width+'x'+favRoot.getBoundingClientRect().height].join(' | '));rows.push(['hero.iconBox.borderRadius',cs(heroBox).borderRadius,'size',heroBox.getBoundingClientRect().width+'x'+heroBox.getBoundingClientRect().height].join(' | '));rows.push(['nav.iconBox.borderRadius',cs(navBox).borderRadius,'size',navBox.getBoundingClientRect().width+'x'+navBox.getBoundingClientRect().height].join(' | '));rows.push(['cardShell.borderRadius',cs(card).borderRadius,'button.borderRadius',cs(btn).borderRadius,'pill.borderRadius',cs(pill).borderRadius].join(' | '));rows.push(['overflowX',document.documentElement.scrollWidth+' > '+document.documentElement.clientWidth].join(' | '));document.getElementById('probe').textContent=rows.join('\\n');</script></body></html>`
fs.writeFileSync(path.join(outDir, 'before.html'), html('before'), 'utf8')
fs.writeFileSync(path.join(outDir, 'after.html'), html('after'), 'utf8')
console.log('FIXTURE_OK ' + outDir)
