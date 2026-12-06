// 项 3：无 dark: 配对的显式浅色类清零 —— 基线 + 分类判定
// 判据 D4：配对缺失行 = 0
// 但「配对缺失」不等于「漏网」：有些是设计意图（如阅读器明暗双主题、深色画布上的白色叠加层），
// 必须逐条判定，判成「有意」的加理由注释而不是硬塞 dark: 类。
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const SCOPE = 'apps/web-overlay/src/components';
const SCOPE2 = 'apps/web-overlay/src/app';

function gitGrep(pattern, scope) {
  try {
    return execSync(`git grep -n -E "${pattern}" -- "${scope}"`, { encoding: 'utf8', maxBuffer: 1 << 26 })
      .split(/\r?\n/)
      .filter(Boolean);
  } catch (e) {
    return [];
  }
}

console.log('=== 基线计数（git grep 行数口径） ===');
for (const [name, scope] of [['components', SCOPE], ['app', SCOPE2]]) {
  const merged = gitGrep('bg-white|text-black', scope);
  const unpaired = merged.filter((l) => !/dark:(bg|text)-/.test(l));
  console.log(`${name}: 总行 ${merged.length} / 未配对 ${unpaired.length}`);
}

console.log('\n=== 未配对行逐条分类 ===');
for (const [name, scope] of [['components', SCOPE], ['app', SCOPE2]]) {
  console.log(`\n----- ${name} -----`);
  const unpaired = gitGrep('bg-white|text-black', scope).filter((l) => !/dark:(bg|text)-/.test(l));
  for (const line of unpaired) {
    const [file, lineNo, ...rest] = line.split(':');
    const body = rest.join(':');
    // 分类规则
    let kind = 'NEED_FIX';
    const reasons = [];
    // 1) 阅读器明暗双主题：同文件存在 light:/dark: 主题映射对
    // 2) 深色画布叠加层：与 border-white / text-white / text-zinc-1xx / bg-zinc-9xx 同处
    // 3) 纯白色不透明元素在彩色背景上（播放按钮、滑块轴心）
    if (/border-white\/|text-white|text-zinc-1\d\d|bg-zinc-9\d\d|bg-black\/|dark:bg-white/.test(body)) {
      kind = 'INTENTIONAL_DARK_CANVAS';
      reasons.push('深色画布叠加层（同处有 border-white/text-white/bg-zinc-9xx）');
    }
    if (/light:\s*'bg-white|^\S+:\d+:\s*light:/.test(body) || /light:/.test(body)) {
      kind = 'INTENTIONAL_THEME_MAP';
      reasons.push('阅读器/组件自带 light:/dark: 主题映射');
    }
    console.log(`[${kind}] ${file.replace('apps/web-overlay/src/', '')}:${lineNo}`);
    console.log(`    ${body.trim().slice(0, 160)}`);
    if (reasons.length) console.log(`    理由: ${reasons.join('; ')}`);
  }
}
