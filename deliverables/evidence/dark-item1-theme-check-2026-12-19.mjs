// 验证 bg-sidebar-background 是否真能编译出规则
// 若 @theme inline 里没有 --color-sidebar-background，这个类就是空类，
// 侧栏会退化成「无色」（继承父级透明），比原来的 bg-background 更糟。
import { readFileSync } from 'node:fs';

const css = readFileSync('apps/web-overlay/src/styles/globals.css', 'utf8');
const themeStart = css.indexOf('@theme inline');
const themeEnd = css.indexOf('}', css.indexOf('--color-', themeStart));
const themeBlock = css.slice(themeStart, themeStart + 4000);

console.log('=== @theme inline 中所有 --color-* 映射 ===');
const colors = [...themeBlock.matchAll(/--color-([a-z0-9-]+):/g)].map((m) => m[1]);
console.log(colors.join(', '));
console.log('\n总数:', colors.length);
console.log('含 sidebar-background:', colors.includes('sidebar-background'));
console.log('含 sidebar-*:', colors.filter((c) => c.startsWith('sidebar')).join(',') || '(无)');
