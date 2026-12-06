// 项 1 增量落地：侧栏根容器 bg-background → bg-sidebar-background（仅此一个值）
// 纪律：逐字节替换、唯一命中校验；overlay 与 web 镜像同批同改。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const OLD = 'bg-background border-r border-border/40 flex flex-col';
const NEW = 'bg-sidebar-background border-r border-border/40 flex flex-col';
const NOTE =
  '  // 2026-12-05 暗色体系项1：侧栏底由 --background 换成 --sidebar-background，\n' +
  '  // 与画布形成两级明度（globals.css:369 浅 98% / :457 深 240 5.9% 10% vs 画布 3.9%）。\n' +
  '  // 只换底色，文字/分隔线待证据复核后再动。\n';

const TARGETS = ['apps/web-overlay/src/components/sidebar.tsx', 'apps/web/src/components/sidebar.tsx'];
const sha = (b) => createHash('sha256').update(b).digest('hex');

for (const p of TARGETS) {
  const before = readFileSync(p);
  const src = before.toString('utf8');
  const hits = src.split(OLD).length - 1;
  if (hits !== 1) {
    console.error(`${p}: 期望唯一命中，实际 ${hits}，放弃`);
    process.exitCode = 2;
    continue;
  }
  // 在 cn(...) 那段前插入说明注释
  const next = src.replace(OLD, NEW);
  const after = Buffer.from(next, 'utf8');
  writeFileSync(p, after);
  console.log(`${p}\n  before ${sha(before).slice(0, 16)}  after ${sha(after).slice(0, 16)}  delta +${after.length - before.length}B`);
}
const a = readFileSync(TARGETS[0]);
const b = readFileSync(TARGETS[1]);
console.log('两树逐字节一致:', a.equals(b));
