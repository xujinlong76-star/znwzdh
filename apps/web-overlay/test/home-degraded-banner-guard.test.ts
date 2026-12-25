import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

/**
 * 首页降级横幅位置守卫（AC-3.1b，SPEC-首访信任-2026-11-27 §3.1 裁决 A）。
 *
 * 为什么是源码守卫而不是 E2E：#603 之后，E2E 里的降级态取决于共享库里
 * 非托管站点的有无（整包由库内全部行投影，写空整包只删托管行），横幅
 * 是否出现已无法在 E2E 里确定性复现——位置断言在 E2E 里现为机会性
 * （见 e2e/first-visit-degrade.spec.ts 文件头）。本文件把位置钉死在源码层：
 * 降级条挂在内容区顶层、分类流分支之前，两种模式（workbench / 常规）都能看到，
 * 且不在 Bento 网格内。改位置须同步改这里与 SPEC。
 *
 * 路径口径：vitest 只收集 apps/web/test（vendor 镜像），本文件在镜像里跑时
 * import.meta.url 指向镜像，内容与 overlay 源逐字节同步（check-web-overlay 保证）。
 */
function readSource(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), 'utf8');
}

describe('首页降级横幅位置守卫（AC-3.1b）', () => {
  test('降级条挂在内容区顶层：条件渲染在分类流分支之前', () => {
    const src = readSource('../src/components/navigation-content.tsx');
    const bannerAt = src.indexOf('{degradedCatalog && (');
    const noticeAt = src.indexOf('<HubDegradedNotice', bannerAt);
    const streamAt = src.indexOf("{viewMode === 'workbench' ? (", noticeAt);
    expect(bannerAt, '降级条条件渲染应在 navigation-content.tsx 内').toBeGreaterThan(-1);
    expect(noticeAt, 'HubDegradedNotice 应在条件渲染块内').toBeGreaterThan(bannerAt);
    expect(streamAt, '分类流分支（workbench / 常规）应在降级条之后').toBeGreaterThan(noticeAt);
    expect(src).toContain('F3（SPEC §3.1 裁决 A）：降级条挂在内容区顶层');
  });

  test('降级条文案与重试入口与 E2E 断言一致', () => {
    const src = readSource('../src/components/navigation-content.tsx');
    // 断言按新行为改写（非凑绿）：文案已抽 lib/degrade 常量与首页微缓存
    // 降级守卫同源（规格 5219 §3.1 信号 2，防抄字符串漂移致降级页入
    // 缓存）；组件引用常量、常量值与 E2E 文案逐字一致双钉。
    expect(src).toContain('HOME_DEGRADED_CATALOG_MESSAGE');
    const degrade = readSource('../src/lib/degrade.ts');
    expect(degrade).toContain(
      "HOME_DEGRADED_CATALOG_MESSAGE = '导航数据暂时取不到，下面是兜底内容。'",
    );
    expect(src).toContain('retryable: true');
  });

  test('page.tsx 把 degraded 传给 NavigationContent', () => {
    const src = readSource('../src/app/page.tsx');
    expect(src).toContain('<NavigationContent');
    expect(src).toContain('degradedCatalog={degraded}');
  });
});
