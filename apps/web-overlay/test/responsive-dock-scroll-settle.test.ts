import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

/**
 * 响应式矩阵 dock-overlap 滚到底守卫（fixall 2026-12-21 13:47，#844）。
 *
 * 背景：响应式夜间全量 run 50611148607（2026-12-20，main a231a70d）
 * 1 failed / 123 passed——dock-overlap 360x800 /hot 浮坞压住页脚
 * 「模块化工作台」，retry 同样失败。失败截图定性：页面并未滚到
 * 真正底部（版权区还在折叠线下），/hot 异步内容在 scrollTo 之后
 * 长高、页脚被推下，固定浮坞于是压住本应在真底部高于浮坞的
 * 页脚链接。断言本身（真底部零重叠）没错，错在测量前没等页面
 * 真正到底。
 *
 * 本守卫钉死修复形态：滚到底必须是循环滚动至 scrollY 到底稳定，
 * 不得退回单次 scrollTo + 固定等待。路径口径与其它源码守卫一致：
 * overlay 与 vendor 镜像同深度，../../../e2e 两种收集方式都指向
 * 仓库根 e2e/。
 */
function readSource(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), 'utf8');
}

describe('dock-overlap 滚到底守卫（fixall 2026-12-21）', () => {
  test('滚到底为循环滚动至到底稳定，不是单次 scrollTo', () => {
    const src = readSource('../../../e2e/responsive-matrix.spec.ts');
    const marker = '滚到底：浮坞不得压住页脚版权文本';
    const at = src.indexOf(marker);
    expect(at, 'dock-overlap 页脚段应在 responsive-matrix.spec.ts 内').toBeGreaterThan(-1);
    // 窗口须覆盖到零重叠断言（footHits 收集段在标记后约 2.4k 字符处）
    const segment = src.slice(at, at + 3200);
    expect(segment).toContain('for (let i = 0; i < 10; i++)');
    expect(segment).toContain('document.documentElement.scrollHeight');
    expect(segment).toContain('window.scrollY + window.innerHeight');
    // 零重叠断言本身不得被削弱
    expect(segment).toContain('浮坞压住页脚');
  });
});
