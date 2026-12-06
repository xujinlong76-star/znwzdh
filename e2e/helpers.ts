import { expect, type Locator, type Page } from '@playwright/test';
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * 导航分片写互斥锁（跨 worker 进程的文件锁）。
 *
 * first-visit-degrade（写降级桩）与 first-visit-settings-and-empty（写合法
 * 播种）都改写同一份 navigation-index.json，且各自在轮询中周期性重写；
 * fullyParallel 下两文件并发会互相覆盖对方的分片状态，导致对方的首页
 * 自证轮询恒假（2026-12-05 gate1 run 47579791332 实证：degrade 与
 * settings 在 mobile-narrow 双双烧满 120s）。用 tmpdir 文件锁把两文件的
 * 临界区（beforeAll 造数 → 全部用例跑完）串行化；断言一字不改。
 * 锁文件 15 分钟无更新视为陈旧（持有进程已死）可夺取。
 */
const NAV_SHARD_LOCK = join(tmpdir(), 'navhub-e2e-nav-shard.lock');
export async function acquireNavShardLock(): Promise<() => void> {
  const deadline = Date.now() + 900_000;
  for (;;) {
    try {
      const fd = openSync(NAV_SHARD_LOCK, 'wx');
      writeSync(fd, `${process.pid} ${new Date().toISOString()}`);
      return () => {
        try { closeSync(fd); } catch { /* 已关 */ }
        try {
          if (readFileSync(NAV_SHARD_LOCK, 'utf8').startsWith(String(process.pid))) unlinkSync(NAV_SHARD_LOCK);
        } catch { /* 锁文件已不在 */ }
      };
    } catch {
      try {
        if (Date.now() - statSync(NAV_SHARD_LOCK).mtimeMs > 15 * 60_000) { unlinkSync(NAV_SHARD_LOCK); continue; }
      } catch { /* 竞态下文件刚被删，下一轮重试 */ }
      if (Date.now() >= deadline) throw new Error('导航分片锁等待超时（900s）');
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/**
 * E2E 共用等待/登录助手。
 *
 * 两个从多轮视觉验收里沉淀的模式（2026-10-24，NEXT-STEPS D3）：
 *
 * 1. 冷编译预热登录：Next dev + turbopack 首访路由要编译数秒到数十秒，
 *    45s 断言预算在本机常不够（表现为「按钮/标题超时」，报错完全不指因）。
 *    解法是先无断言地等首访加载完（waitForLoadState 宽预算 + 吞错），再走断言。
 *
 * 2. 内容就绪等待：h1 是 SSR 出来的壳，客户端数据到达前页面是骨架。
 *    固定 waitForTimeout 毫秒在冷/热服务器之间必然顾此失彼——要么拍到骨架
 *    （假阴性），要么白等。一律等「只有数据到达才会出现的元素」。
 */

export async function loginViaAdmin(page: Page): Promise<void> {
  await page.goto('/admin/tokens', { waitUntil: 'domcontentloaded' });
  // 首访冷编译预热：宽预算、失败不致命（可能已编译过）
  await page.waitForLoadState('load', { timeout: 120_000 }).catch(() => {});
  if (page.url().includes('/auth/signin')) {
    const bypassBtn = page.getByRole('button', { name: /以管理员身份一键进入/ });
    await expect(bypassBtn).toBeVisible({ timeout: 30_000 });
    await bypassBtn.click();
    /**
     * 冷编译时服务端 action 会排队：点下去之后 URL 可能几十秒不动，
     * 只等标题会把「点了没反应」和「还在编译」混为一谈。先等 URL 离开
     * signin，确实没动再点一次——避免全量套件里那一两次偶发失败。
     */
    const navigated = await page
      .waitForURL((url) => !url.pathname.startsWith('/auth/signin'), { timeout: 60_000 })
      .then(() => true)
      .catch(() => false);
    if (!navigated && (await bypassBtn.isVisible().catch(() => false))) {
      await bypassBtn.click();
    }
    await expect(
      page.locator('main#main-content h1').filter({ hasText: 'API Token 访问凭据管理' }),
    ).toBeVisible({ timeout: 120_000 });
  }
}

/**
 * 等待页面「壳 + 真实内容」都就绪：h1 可见后继续等 content（数据到达才有的元素）。
 * content 传 null 表示该页内容即壳本身（纯静态页）。
 */
export async function awaitContentReady(
  page: Page,
  content: Locator | null,
  { settleMs = 400, timeout = 60_000 }: { settleMs?: number; timeout?: number } = {},
): Promise<void> {
  await expect(page.locator('main#main-content h1').first()).toBeVisible({ timeout });
  if (content) {
    await expect(content.first()).toBeVisible({ timeout });
  }
  if (settleMs > 0) await page.waitForTimeout(settleMs);
}

/**
 * 进入管理区（登录旁路 + 回跳等待），不等待任何页面内容。
 * admin-token / admin-dashboard / admin-jobs / plugin-market 四个 spec 此前
 * 各写一份内联副本，D3 收口统一到这里。
 *
 * 与 loginViaAdmin 同源的强化：bypass 按钮给足冷编译预算——
 * 10s/15s 在本机 dev 首编译时不够，报错完全不指因。
 */
export async function enterAdminArea(
  page: Page,
  path: string,
  { timeout = 120_000 }: { timeout?: number } = {},
): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  if (page.url().includes('/auth/signin') || page.url().includes('/login')) {
    const bypassBtn = page.getByRole('button', { name: /以管理员身份一键进入/ });
    await expect(bypassBtn).toBeVisible({ timeout: 30_000 });
    // 水合竞态：domcontentloaded 后按钮已由 SSR 渲染可见，但 React 尚未挂载
    // 点击行为——点了等于没点（实测 waitForURL 只观察到一条「跳去 signin」的
    // 导航后静止）。短窗探测 + 二次点击兜底；跳转确认用 commit 而非 load
    // （重载机器上完整 load 会吞测试预算）。
    // 2026-12-05 gate1 集成补记：点击后按钮变「正在进入...」且 disabled，
    // sign-in + /admin 首编译在慢机上可超过 15s；此时按原名再 click 必然
    // 10s 超时（按钮已改名）。改为：单次等待给足 90s；仍未离开且按钮已
    // 恢复原名（说明上次点击被水合吞掉）才二次点击。
    for (let attempt = 0; attempt < 2; attempt++) {
      await bypassBtn.click();
      const left = await page
        .waitForURL(
          (url) => !url.pathname.startsWith('/auth/signin') && !url.pathname.startsWith('/login'),
          { timeout: 90_000, waitUntil: 'commit' },
        )
        .then(() => true)
        .catch(() => false);
      if (left) return;
      const restored = await bypassBtn.isEnabled().catch(() => false);
      if (!restored) break;
    }
    throw new Error(`登录旁路两次点击后仍未离开登录页：${path}`);
  }
}

/**
 * 进入管理页并等待其专属主标题（enterAdminArea 的组合便捷封装）。
 * 标题定位收窄到 main#main-content：Next 16 流式水合会在 body 级暂存容器
 * （#S:*）里短暂保留同一份内容，裸 h1 会撞 Playwright 严格模式双元素竞态。
 */
export async function gotoAdminPage(
  page: Page,
  path: string,
  heading: string | RegExp,
  { timeout = 120_000 }: { timeout?: number } = {},
): Promise<void> {
  await enterAdminArea(page, path, { timeout });
  const h1 = page.locator('main#main-content h1');
  await expect(typeof heading === 'string' ? h1.filter({ hasText: heading }) : h1.filter(heading)).toBeVisible({ timeout });
}

/**
 * 首页渐进渲染揭示：逐屏滚动触发 IntersectionObserver 揭示全部 section，
 * 再等占位 section 数 >2 且已有 deferred 卡片落地。CI 负载（workers=4）
 * 下纯等待不滚动时揭示可能长时间不推进，固定等待会假红——滚动是真实
 * 用户行为，不改变任何断言面。
 */
export async function revealHomeSections(page: Page, timeout = 40_000): Promise<void> {
  const deadline = Date.now() + timeout;
  let bottomHits = 0;
  for (;;) {
    const state = await page.evaluate(() => {
      const placeholders = document.querySelectorAll('section[id$="-placeholder"]').length;
      const deferred = document.querySelectorAll('.nav-card-deferred').length;
      const atBottom = window.scrollY + window.innerHeight >= document.body.scrollHeight - 8;
      return { placeholders, deferred, atBottom };
    });
    // 播种单分类首页占位段总数 ≤2，「>2」信号永不成立（CI 实测烧满
    // deadline 致整片超时）：占位清零、或滚到底且已有 deferred 卡，
    // 同样是揭示完成的真实信号
    if (state.deferred > 0 && (state.placeholders === 0 || state.placeholders > 2)) return;
    bottomHits = state.atBottom && state.deferred > 0 ? bottomHits + 1 : 0;
    if (bottomHits >= 2) return;
    if (Date.now() > deadline) return; // 交给后续断言报真因，不在此吞错
    await page.evaluate(() => window.scrollBy(0, Math.floor(window.innerHeight * 0.8)));
    await page.waitForTimeout(400);
  }
}
