// 项 3 基线复核（干净 main worktree）· 2026-12-19
// 分歧点：设计师称 bg-white/text-black 共 72(components)+12(app)、未配对 26+8
//        运维称 bg-white 83 行 / text-black 1 行（.tsx、两目录）
// 用同一口径逐条拆解，给出可复核的数字。
import { execSync } from 'node:child_process';

function git(args) {
  try {
    return execSync('git ' + args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    // git grep 无命中返回 exit 1，属正常空结果
    if (e.status === 1 && !String(e.stdout || '').trim()) return '';
    throw e;
  }
}

const SCOPES = {
  components: 'apps/web-overlay/src/components',
  app: 'apps/web-overlay/src/app',
  lib: 'apps/web-overlay/src/lib',
  styles: 'apps/web-overlay/src/styles',
};

// 逐词计数：用 -o 只取词本身，不受行内其余内容干扰
function words(pattern, scope) {
  return git(`grep -o -E "${pattern}" -- "${scope}"`)
    .split(/\r?\n/)
    .filter(Boolean)
    .length;
}
function lines(pattern, scope, extra = '') {
  const out = git(`grep -n -E "${pattern}" -- "${scope}"${extra}`)
    .split(/\r?\n/)
    .filter(Boolean);
  return out;
}

console.log('=== 一、逐词计数（-o，跨所有文件类型）===');
for (const [name, scope] of Object.entries(SCOPES)) {
  try {
    const w = words('bg-white|text-black', scope);
    const bw = words('bg-white', scope);
    const tb = words('text-black', scope);
    console.log(`${name.padEnd(11)} bg-white=${bw}  text-black=${tb}  合计=${w}`);
  } catch (e) {
    console.log(`${name.padEnd(11)} (无命中或路径不存在)`);
  }
}

console.log('\n=== 二、逐词计数（仅 .tsx）===');
for (const name of ['components', 'app']) {
  const scope = SCOPES[name];
  const bw = words('bg-white', `${scope}/*.tsx`);
  const tb = words('text-black', `${scope}/*.tsx`);
  console.log(`${name.padEnd(11)} bg-white=${bw}  text-black=${tb}`);
}

console.log('\n=== 三、含词行数（-l/-n 口径）===');
for (const name of ['components', 'app']) {
  const scope = SCOPES[name];
  const bwLines = lines('bg-white', scope).length;
  const tbLines = lines('text-black', scope).length;
  const both = lines('bg-white|text-black', scope).length;
  console.log(`${name.padEnd(11)} bg-white行=${bwLines}  text-black行=${tbLines}  合并去重行=${both}`);
}

console.log('\n=== 四、未配对（同文件同行无 dark:bg-/dark:text-）明细 ===');
for (const name of ['components', 'app']) {
  const scope = SCOPES[name];
  const all = lines('bg-white|text-black', scope);
  const unpaired = all.filter((l) => !/dark:(bg|text)-/.test(l));
  console.log(`--- ${name}: 总行 ${all.length} / 未配对 ${unpaired.length} ---`);
  for (const l of unpaired) console.log('  ' + l.slice(0, 170));
}

console.log('\n=== 五、文件的词数分布 top（定位 concentrate 点）===');
const perFile = {};
for (const l of lines('bg-white|text-black', 'apps/web-overlay/src/components')) {
  const f = l.split(':')[0];
  perFile[f] = (perFile[f] || 0) + 1;
}
Object.entries(perFile)
  .sort((a, b) => b[1] - a[1])
  .forEach(([f, c]) => console.log(`${String(c).padStart(3)} 行  ${f.replace('apps/web-overlay/src/components/', '')}`));
