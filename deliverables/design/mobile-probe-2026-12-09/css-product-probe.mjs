// 产物口径探针：用构建现场同一引擎（postcss + @tailwindcss/postcss/oxide）编译
// globals.css，检查源码里写的 pointer-coarse:* 触控类是否真的进了产物规则。
// 纯进程内调用，不 spawn 子进程（避开沙箱对管道 stdio 的边界）。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const app = resolve('apps/web-overlay');
const base = join(app, 'src', 'styles');
const globals = join(base, 'globals.css');
const req = createRequire(import.meta.url);
const pluginEntry = req.resolve('@tailwindcss/postcss');
const fromPlugin = createRequire(pluginEntry);
let postcss = null;
try { postcss = req('postcss'); } catch { postcss = fromPlugin('postcss'); }
const tailwindPlugin = fromPlugin('@tailwindcss/postcss');
const { css } = await postcss([tailwindPlugin({ base })]).process(readFileSync(globals, 'utf8'), { from: globals });

console.log('compiled_css_bytes=' + css.length);

const probes = [
  'h-11', 'w-11', 'min-h-11', 'min-w-11', 'hidden', 'flex',
  'opacity-100', 'pointer-events-auto',
];
console.log('\n--- pointer-coarse 变体在产物里的规则（转义类名 .pointer-coarse\\:X）---');
for (const p of probes) {
  const re = new RegExp('\\.pointer-coarse\\\\:' + p.replace(/[-[]/g, x => '\\' + x) + '\\b', 'g');
  const hits = css.match(re) || [];
  console.log(`pointer-coarse:${p}\t${hits.length > 0 ? 'PRESENT' : 'ABSENT'}\tx${hits.length}`);
}

console.log('\n--- any-pointer-coarse 变体 ---');
for (const p of ['opacity-100', 'pointer-events-auto']) {
  const re = new RegExp('\\.any-pointer-coarse\\\\:' + p + '\\b', 'g');
  console.log(`any-pointer-coarse:${p}\t${(css.match(re) || []).length > 0 ? 'PRESENT' : 'ABSENT'}`);
}

console.log('\n--- 兜底 @media (hover: none) 块数 ---');
console.log('hover:none blocks=' + (css.match(/@media \(hover: none\)/g) || []).length);
console.log('any-hover: blocks=' + (css.match(/any-hover: none/g) || []).length);

console.log('\n--- 对照：触屏 44px 类在产物里存在吗 ---');
for (const cls of ['min-h-11', 'h-11', 'h-14', 'min-h-6', 'h-7', 'h-9']) {
  const re = new RegExp('\\.' + cls + '\\b', 'g');
  console.log(`.${cls}\t${(css.match(re) || []).length > 0 ? 'PRESENT' : 'ABSENT'}`);
}
