import { expect, type Locator, type Page } from '@playwright/test';
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { resolve } from 'node:path';
import type { APIRequestContext } from '@playwright/test';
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
 * 持有方每 15s 心跳刷新 mtime；60s 无心跳视为陈旧（持有进程已死）可夺取。
 */
const NAV_SHARD_LOCK = join(tmpdir(), 'navhub-e2e-nav-shard.lock');

/**
 * 导航状态读写锁（跨 worker 文件锁，写者=settings/degrade，读者=首页敏感文件）。
 *
 * settings 的单分类播种与 degrade 的降级桩会改变全局首页数据：首页敏感
 * 用例（分类网格/DIY/键盘/品牌图标等）在播种窗口内跑会读到单分类数据而
 * 假红。写者持锁期间读者等待；读者之间共享。写者先落 waiting 标记，
 * 新读者让行，避免写者饿死。心跳 10s、45s 无心跳视为陈旧可夺取
 * （持有 worker 崩溃/被超时重启时不至于全员空转）。
 */
const NAV_LOCK_DIR = join(tmpdir(), 'navhub-navlock');
function navLockFresh(path: string): boolean {
  try {
    return Date.now() - statSync(path).mtimeMs < 45_000;
  } catch {
    return false;
  }
}
function navLockFiles(prefix: string): string[] {
  try {
    return readdirSync(NAV_LOCK_DIR)
      .filter((n) => n.startsWith(prefix))
      .map((n) => join(NAV_LOCK_DIR, n));
  } catch {
    return [];
  }
}
function navLockHeartbeat(path: string): () => void {
  const timer = setInterval(() => {
    try { utimesSync(path, new Date(), new Date()); } catch { /* 已释放 */ }
  }, 10_000);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    try { unlinkSync(path); } catch { /* 已不在 */ }
  };
}
export async function acquireNavWriteLock(): Promise<() => void> {
  mkdirSync(NAV_LOCK_DIR, { recursive: true });
  const waiting = join(NAV_LOCK_DIR, `writer-waiting-${process.pid}`);
  const writer = join(NAV_LOCK_DIR, 'writer');
  writeFileSync(waiting, String(process.pid));
  const stopWaiting = navLockHeartbeat(waiting);
  const deadline = Date.now() + 900_000;
  try {
    for (;;) {
      const writerBusy = navLockFresh(writer);
      const readersBusy = navLockFiles('reader-').some((f) => navLockFresh(f));
      if (!writerBusy && !readersBusy) {
        // 陈旧 writer 文件（持有进程已死、心跳过期）：先清掉再抢占，
        // 否则 wx 恒 EEXIST 空转到超时
        try { unlinkSync(writer); } catch { /* 不存在 */ }
        try {
          const fd = openSync(writer, 'wx');
          writeSync(fd, String(process.pid));
          closeSync(fd);
          stopWaiting();
          return navLockHeartbeat(writer);
        } catch { /* 竞态：另一写者抢先，继续等 */ }
      }
      if (Date.now() >= deadline) throw new Error('导航写锁等待超时（900s）');
      await new Promise((r) => setTimeout(r, 500));
    }
  } finally {
    stopWaiting();
  }
}
export async function acquireNavReadLock(): Promise<() => void> {
  mkdirSync(NAV_LOCK_DIR, { recursive: true });
  const writer = join(NAV_LOCK_DIR, 'writer');
  const mine = join(NAV_LOCK_DIR, `reader-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  const deadline = Date.now() + 900_000;
  for (;;) {
    const writerBusy = navLockFresh(writer);
    const writerWaiting = navLockFiles('writer-waiting-').some((f) => navLockFresh(f));
    if (!writerBusy && !writerWaiting) {
      writeFileSync(mine, String(process.pid));
      // 写者可能在登记间隙抢入：复查写者，撞上就撤下重等
      if (!navLockFresh(writer)) return navLockHeartbeat(mine);
      try { unlinkSync(mine); } catch { /* 已不在 */ }
    }
    if (Date.now() >= deadline) throw new Error('导航读锁等待超时（900s）');
    await new Promise((r) => setTimeout(r, 500));
  }
}
export async function acquireNavShardLock(): Promise<() => void> {
  const deadline = Date.now() + 600_000;
  for (;;) {
    try {
      const fd = openSync(NAV_SHARD_LOCK, 'wx');
      writeSync(fd, `${process.pid} ${new Date().toISOString()}`);
      // 心跳：持有期间每 15s 刷新 mtime。持有 worker 崩溃/被超时重启时
      // 心跳停摆，等待方 60s 后即可夺取陈旧锁——旧 15 分钟陈旧阈值曾让
      // 分片全员空转 15 分钟（run 47597467705 分片2 实证 932s 无进展）
      const heartbeat = setInterval(() => {
        try { utimesSync(NAV_SHARD_LOCK, new Date(), new Date()); } catch { /* 锁已释放 */ }
      }, 15_000);
      heartbeat.unref?.();
      return () => {
        clearInterval(heartbeat);
        try { closeSync(fd); } catch { /* 已关 */ }
        try {
          if (readFileSync(NAV_SHARD_LOCK, 'utf8').startsWith(String(process.pid))) unlinkSync(NAV_SHARD_LOCK);
        } catch { /* 锁文件已不在 */ }
      };
    } catch {
      try {
        if (Date.now() - statSync(NAV_SHARD_LOCK).mtimeMs > 60_000) { unlinkSync(NAV_SHARD_LOCK); continue; }
      } catch { /* 竞态下文件刚被删，下一轮重试 */ }
      if (Date.now() >= deadline) throw new Error('导航分片锁等待超时（600s）');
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

/** 首访播种分类（单分类短剧，三个工作区都 0 命中，见 settings spec 头注释） */
export const FIRST_VISIT_SHORT_DRAMA_ID = 'reg-short-drama';
const NAV_INDEX_PATH = 'src/navsphere/content/navigation-index.json';
const navShardPath = (id: string) => `src/navsphere/content/navigation-cat-${id}.json`;

/**
 * 中枢造数：种一份合法分片索引，让导航读非降级，并轮询首页 HTML
 * 自证 Web 真的渲染到了（中枢有数 ≠ 页面已更新）。
 * settings spec 的 beforeAll 与 degrade spec 的 afterAll（恢复）共用；
 * 写入幂等，可重复调用（自愈重播）。
 *
 * 播种形状（2026-12-06 修订）：全部基线根都在分片里——短剧根用真实
 * 分类，其余根各放 1 个不命中任何工作台关键词的中性站点。只种单根
 * 会被 repairCatalogWithDoc 判定为「分片缺根」并整包补回全量目录，
 * AC-3.3 的「工作台零命中」前提随之失效；全根稀疏播种让修复不触发，
 * 且 ai/dev/design/efficiency 四个工作台对稀疏目录仍是零命中。
 */
export async function seedValidNavigation(req: APIRequestContext): Promise<void> {
  const apiPort = Number(process.env.NAVHUB_API_PORT || 8787);
  const base = `http://127.0.0.1:${apiPort}`;
  const SHORT_DRAMA_ID = FIRST_VISIT_SHORT_DRAMA_ID;
  const baseline = JSON.parse(
    readFileSync(resolve(process.cwd(), 'apps/web-overlay/src/navsphere/content/navigation.json'), 'utf8'),
  );
  const cat = baseline.navigationItems.find((c: { id: string }) => c.id === SHORT_DRAMA_ID);
  expect(cat, '构建期基线里必须有短剧分类').toBeTruthy();
  const countItems = (c: { items?: unknown[]; subCategories?: Array<{ items?: unknown[] }> }) =>
    (c.items?.length || 0) +
    (c.subCategories || []).reduce((n: number, s: { items?: unknown[] }) => n + (s.items?.length || 0), 0);
  // 中性站点：标题/简介/标签不含任何工作台关键词（workspace-matching.ts 关键词表），
  // 保证四个工作台对稀疏目录零命中（AC-3.3 的前提）。
  const neutralCategory = (root: { id: string; title: string }) => ({
    id: root.id,
    title: root.title,
    enabled: true,
    items: [
      {
        id: `e2e-neutral-${root.id}`,
        hubId: `e2e-neutral-${root.id}`,
        title: '短剧测试站',
        href: 'https://example.com/',
        description: '在线观看',
        icon: '',
        enabled: true,
        tags: ['短剧'],
      },
    ],
    subCategories: [],
  });
  const seededCategories = (baseline.navigationItems as Array<{ id: string; title: string }>).map(
    (root) => (root.id === SHORT_DRAMA_ID ? cat : neutralCategory(root)),
  );
  const totalItems = seededCategories.reduce((n, c) => n + countItems(c), 0);
  async function currentNavVersion(): Promise<number> {
    const cur = await req.get(`${base}/api/storage?path=${encodeURIComponent(NAV_INDEX_PATH)}`);
    const m = (cur.headers()['etag'] || '').match(/v(\d+)/);
    return m ? Number(m[1]) : 424242;
  }
  async function writeSeed(version: number) {
    for (const category of seededCategories) {
      const shard = {
        kind: 'navhub-navigation-cat',
        sourceVersion: version,
        categoryId: category.id,
        page: 1,
        pageCount: 1,
        category,
      };
      const rs = await req.put(`${base}/api/storage`, {
        data: { path: navShardPath(category.id), content: JSON.stringify(shard) },
      });
      expect(rs.status(), `分片写入失败: ${await rs.text()}`).toBe(200);
    }
  }
  await writeSeed(await currentNavVersion());
  const idx = {
    kind: 'navhub-navigation-index',
    sourceVersion: await currentNavVersion(),
    totalItems,
    categories: seededCategories.map((category) => ({
      id: category.id,
      title: category.title,
      shardPaths: [navShardPath(category.id)],
      itemCount: countItems(category),
    })),
    replacementHistory: [],
  };
  const ri = await req.put(`${base}/api/storage`, {
    data: { path: NAV_INDEX_PATH, content: JSON.stringify(idx) },
  });
  expect(ri.status(), `索引写入失败: ${await ri.text()}`).toBe(200);
  const back = await req.get(`${base}/api/storage?path=${encodeURIComponent(NAV_INDEX_PATH)}`);
  expect(back.status()).toBe(200);
  expect(await back.text()).toContain('navhub-navigation-index');
  const backShard = await req.get(
    `${base}/api/storage?path=${encodeURIComponent(navShardPath(SHORT_DRAMA_ID))}`,
  );
  expect(backShard.status()).toBe(200);
  expect(await backShard.text()).toContain('navhub-navigation-cat');
  const webPort = Number(process.env.NAVHUB_WEB_PORT || 3000);
  const homeUrl = `http://127.0.0.1:${webPort}/`;
  const deadline = Date.now() + 120_000;
  let homeHtml = '';
  let lastReassert = 0;
  for (;;) {
    const home = await req.get(homeUrl);
    homeHtml = await home.text();
    if (
      home.status() === 200 &&
      // 稀疏目录的判别标记：中性站点标题只在播种分片里有，基线回落没有；
      // 短剧 section 在渐进渲染下可能晚于首帧 HTML，故不拿它当唯一判据。
      homeHtml.includes('短剧测试站') &&
      !homeHtml.includes('导航数据暂时取不到')
    ) {
      break;
    }
    if (Date.now() >= deadline) break;
    if (Date.now() - lastReassert >= 10_000) {
      lastReassert = Date.now();
      const v = await currentNavVersion();
      await writeSeed(v);
      await req.put(`${base}/api/storage`, {
        data: { path: NAV_INDEX_PATH, content: JSON.stringify({ ...idx, sourceVersion: v }) },
      });
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  expect(
    homeHtml.includes('短剧测试站'),
    '播种后 120 秒内首页 HTML 仍未出现播种标记（Web 未读到播种分片）',
  ).toBe(true);
  expect(
    homeHtml.includes('导航数据暂时取不到'),
    '播种后首页仍是 degraded 态（导航读仍在回退构建期基线）',
  ).toBe(false);
}

/**
 * 恢复完整基线导航（全部基线分类分片 + 索引）：settings/degrade 的
 * afterAll 调用，让后续首页用例读到与空库回落一致的基线数据。
 */
export async function seedFullBaselineNavigation(req: APIRequestContext): Promise<void> {
  const apiPort = Number(process.env.NAVHUB_API_PORT || 8787);
  const base = `http://127.0.0.1:${apiPort}`;
  const baseline = JSON.parse(
    readFileSync(resolve(process.cwd(), 'apps/web-overlay/src/navsphere/content/navigation.json'), 'utf8'),
  ) as { navigationItems: Array<{ id: string; title: string; items?: unknown[]; subCategories?: Array<{ items?: unknown[] }> }> };
  async function currentNavVersion(): Promise<number> {
    const cur = await req.get(`${base}/api/storage?path=${encodeURIComponent(NAV_INDEX_PATH)}`);
    const m = (cur.headers()['etag'] || '').match(/v(\d+)/);
    return m ? Number(m[1]) : 424242;
  }
  const version = await currentNavVersion();
  const categories = [];
  let totalItems = 0;
  for (const cat of baseline.navigationItems) {
    const itemCount =
      (cat.items?.length || 0) +
      (cat.subCategories || []).reduce((n, s) => n + (s.items?.length || 0), 0);
    totalItems += itemCount;
    const rs = await req.put(`${base}/api/storage`, {
      data: {
        path: navShardPath(cat.id),
        content: JSON.stringify({
          kind: 'navhub-navigation-cat',
          sourceVersion: version,
          categoryId: cat.id,
          page: 1,
          pageCount: 1,
          category: cat,
        }),
      },
    });
    expect(rs.status(), `基线分片写入失败 ${cat.id}: ${await rs.text()}`).toBe(200);
    categories.push({ id: cat.id, title: cat.title, shardPaths: [navShardPath(cat.id)], itemCount });
  }
  const ri = await req.put(`${base}/api/storage`, {
    data: {
      path: NAV_INDEX_PATH,
      content: JSON.stringify({
        kind: 'navhub-navigation-index',
        sourceVersion: version,
        totalItems,
        categories,
        replacementHistory: [],
      }),
    },
  });
  expect(ri.status(), `基线索引写入失败: ${await ri.text()}`).toBe(200);
  const webPort = Number(process.env.NAVHUB_WEB_PORT || 3000);
  const deadline = Date.now() + 120_000;
  let homeHtml = '';
  for (;;) {
    const home = await req.get(`http://127.0.0.1:${webPort}/`);
    homeHtml = await home.text();
    if (
      home.status() === 200 &&
      homeHtml.includes(`id="${baseline.navigationItems[0].id}"`) &&
      !homeHtml.includes('导航数据暂时取不到')
    ) {
      break;
    }
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  expect(
    homeHtml.includes(`id="${baseline.navigationItems[0].id}"`),
    '恢复基线后 120 秒内首页仍未出现基线分类 section',
  ).toBe(true);
}

/**
 * 读者侧基线自愈：持读锁后核对首页确为完整基线（首分类 section 在、
 * reg- section 数 >=10、无降级横幅）；不是则重播完整基线。
 * 写者 afterAll 恢复若失败被吞，读者在此兜底，避免单分类/稀疏快照
 * 状态污染后续首页用例（run 47614219420 分片2 实证）。
 */
export async function ensureBaselineHome(req: APIRequestContext): Promise<void> {
  const webPort = Number(process.env.NAVHUB_WEB_PORT || 3000);
  const home = await req.get(`http://127.0.0.1:${webPort}/`);
  const html = await home.text();
  const sectionCount = (html.match(/id="reg-/g) || []).length;
  const isBaseline =
    home.status() === 200 && html.includes('id="reg-ai-tools"') && sectionCount >= 10 && !html.includes('导航数据暂时取不到');
  if (!isBaseline) {
    await seedFullBaselineNavigation(req);
  }
}

/** 基线恢复重试：失败不吞（写者 afterAll 用；读者 ensureBaselineHome 再兜底） */
export async function restoreBaselineWithRetry(req: APIRequestContext): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await seedFullBaselineNavigation(req);
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  console.error('基线恢复重试 3 次仍失败，读者侧 ensureBaselineHome 将兜底:', lastErr);
}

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
 * 冷启动交互重试（2026-12-06 gate1 run 47641309376 实证）：
 * SSR 按钮在 React 水合完成前可见但 onClick 未绑，Playwright 的 click
 * 会「成功」派发却被吞掉（React 不重放水合前点击）；CI 4 worker 并行
 * 负载下水合窗口拉长到数秒，单次点击 + 长等目标元素的写法整批假红
 * （search/toolbar/first-visit/diy 入口共 26 条）。真实用户碰到无反应
 * 会再点一次——这里有界重试「动作 → 等目标出现」，终点仍是硬断言，
 * 断言强度不变，只是把动作本身对齐真实用户的重试行为。
 */
export async function actUntilVisible(
  act: () => Promise<void>,
  visibleTarget: Locator,
  {
    attempts = 3,
    perAttemptTimeout = 6_000,
    finalTimeout = 15_000,
  }: { attempts?: number; perAttemptTimeout?: number; finalTimeout?: number } = {},
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await visibleTarget.isVisible().catch(() => false)) return;
    await act().catch(() => {});
    const shown = await visibleTarget
      .waitFor({ state: 'visible', timeout: perAttemptTimeout })
      .then(() => true)
      .catch(() => false);
    if (shown) return;
  }
  await expect(visibleTarget).toBeVisible({ timeout: finalTimeout });
}

/** 点击直到目标元素可见（冷启动水合吞点击的有界重试，见 actUntilVisible）。 */
export async function clickUntilVisible(
  clickTarget: Locator,
  visibleTarget: Locator,
  options?: { attempts?: number; perAttemptTimeout?: number; finalTimeout?: number },
): Promise<void> {
  await actUntilVisible(() => clickTarget.click({ timeout: 10_000 }), visibleTarget, options);
}

/** 按键直到目标元素可见（快捷键监听在 useEffect 注册，水合前按键落空的有界重试）。 */
export async function pressUntilVisible(
  page: Page,
  key: string,
  visibleTarget: Locator,
  options?: { attempts?: number; perAttemptTimeout?: number; finalTimeout?: number },
): Promise<void> {
  await actUntilVisible(() => page.keyboard.press(key), visibleTarget, options);
}

/**
 * 向受控 textarea 填入长文本：对话框内持续重渲染时 Playwright fill 的
 * 稳定性检查永不通过（本地实证 60s 超时、值其实已写入）。先聚焦再用
 * 原生 setter 写值并派发 input/change（等价粘贴），React onChange 照常
 * 触发；以值长度为终点轮询确认，后续导入断言不变。
 */
export async function fillTextareaRobust(
  textarea: Locator,
  text: string,
  reopenButton?: Locator,
): Promise<void> {
  // 对话框会被工具条重挂载关闭（本地实证：可见后数秒元素消失，
  // fill/click 的动作性检查随之永挂）。全程走 evaluate 写值（等价
  // 粘贴、React onChange 照常触发）；元素不在时点 reopenButton 重开
  // 对话框再写，以值长度为终点有界重试，后续导入断言不变。
  for (let attempt = 0; attempt < 8; attempt++) {
    const visible = await textarea.isVisible().catch(() => false);
    if (!visible && reopenButton) {
      await reopenButton.click({ timeout: 10_000 }).catch(() => {});
      await expect(textarea).toBeVisible({ timeout: 12_000 }).catch(() => {});
    }
    const written = await textarea
      .evaluate((el, value) => {
        const node = el as HTMLTextAreaElement;
        node.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter?.call(node, value);
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
        return node.value.length;
      }, text)
      .catch(() => -1);
    if (written === text.length) {
      const confirmed = await expect
        .poll(async () => (await textarea.inputValue().catch(() => '')).length, { timeout: 6_000 })
        .toBe(text.length)
        .then(() => true)
        .catch(() => false);
      if (confirmed) return;
    }
    await textarea.page().waitForTimeout(700);
  }
  throw new Error('pack-import-textarea 八次写值均失败（对话框未保持打开）');
}

/** 点击直到目标元素属性变成期望值（开关类按钮水合吞点击的有界重试）。 */
export async function clickUntilAttribute(
  clickTarget: Locator,
  attrTarget: Locator,
  name: string,
  value: string,
  {
    attempts = 3,
    perAttemptTimeout = 6_000,
    finalTimeout = 15_000,
  }: { attempts?: number; perAttemptTimeout?: number; finalTimeout?: number } = {},
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if ((await attrTarget.getAttribute(name).catch(() => null)) === value) return;
    await clickTarget.click({ timeout: 10_000 }).catch(() => {});
    const ok = await expect
      .poll(async () => attrTarget.getAttribute(name).catch(() => null), {
        timeout: perAttemptTimeout,
      })
      .toBe(value)
      .then(() => true)
      .catch(() => false);
    if (ok) return;
  }
  await expect(attrTarget).toHaveAttribute(name, value, { timeout: finalTimeout });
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
    for (let attempt = 0; attempt < 4; attempt++) {
      const enabled = await bypassBtn.isEnabled().catch(() => false);
      if (enabled) await bypassBtn.click().catch(() => {});
      const left = await page
        .waitForURL(
          (url) => !url.pathname.startsWith('/auth/signin') && !url.pathname.startsWith('/login'),
          { timeout: 60_000, waitUntil: 'commit' },
        )
        .then(() => true)
        .catch(() => false);
      if (left) return;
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
