import { test, expect } from '@playwright/test';
import { acquireNavWriteLock, restoreBaselineWithRetry, revalidateWebCache } from './helpers';

/**
 * SPEC-首访信任-2026-11-27（v2）· AC-3.1b 降级横幅与整包数据一致性（#603 之后重写）。
 *
 * #603 之前：分片校验不过 → fallback() 无条件 degraded:true，横幅必现；
 * 本用例只验「横幅在分类流上方、Bento 之外」的位置。
 * #603 之后：fallback() 只在整包读不到数据（或中枢不可达）时才 degraded:true；
 * 整包读到中枢实时数据时 degraded:false、横幅不出现——这正是 58q8.com
 * 线上事故的根因（分片坏了但整包是活数据，旧语义误报横幅）。
 *
 * 为什么「只写索引桩」再也造不出降级态（2026-12-11 第二轮 CI 1/4、2/4、4/4
 * 三片同红后查明，证据见 maintenance/site-fix-1210.md）：
 *  - 导航整包是读时由库内全部行投影（apps/api/src/storage.ts 的
 *    readNavigationSnapshot → projectNavigation），不分托管/非托管来源；
 *  - 写空整包只删托管（source=navsphere）行与托管可见类目，非托管站点
 *    （其他用例经 API 创建的测试站）仍在库里，整包仍非空；
 *  - 第二轮失败截图实证：首页渲染了活数据「E2E 根 / E2E 收藏可达性测试站」，
 *    横幅一条没有——桩本身按设计生效了，是「整包可空」这个前提不成立。
 *  - E2E 里分片自愈派生已被 NAVHUB_E2E_DISABLE_NAV_DERIVE=1 关掉
 *    （playwright.config.ts:148），桩不怕被自愈覆盖；真正的变量是共享库里
 *    非托管站点的有无，取决于各分片的执行顺序，测试无法也不应假定它。
 *
 * 新设计（不放宽断言，改验一致性）：每轮先读中枢整包真值（/api/storage
 * navigation.json），再断言页面状态与真值一致——整包空 ⇔ 横幅现，
 * 整包实时 ⇔ 横幅隐。位置断言（Bento 之外、纵坐标在分类流上方）只在
 * 横幅出现的分支跑；横幅不出现时改验首页渲染了整包里的活数据（首活标题
 * 可见）。横幅位置的确定性覆盖改由单测守卫
 * apps/web-overlay/test/home-degraded-banner-guard.test.ts 承担。
 */

test.describe('AC-3.1b · 降级横幅与整包数据一致性（#603 之后）', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  /**
   * 复签隔离修复（不放宽任何断言）：同簇 first-visit-settings-and-empty.spec.ts 的
   * beforeAll 会往共享 E2E 库种一份**合法**的单分类导航索引（非降级），Playwright
   * 按 project 重跑时第二个 project 起就读到被污染的库 → 降级条不渲染 → 本用例
   * 假红（实测：合跑 2 red / 单跑 3/3 绿）。这里显式写一个 kind 合法的索引桩，
   * 分类指向不存在的分片 → 读侧分片校验失败 → fallback，与本轮之前有没有种子无关。
   * 空库 publicDoc 为空，ensureNavigationShardsFresh 不会自愈覆盖本桩（直接 return false）。
   */
  // 桩必须扛住中枢自愈：ensureNavigationShardsFresh 在索引 kind 非法或
  // sourceVersion 落后 data_version 且库里有站点时，会派生合法分片覆盖
  // 本桩（第二 project 时库里已被站点类用例填过，旧桩因此恒被覆盖、
  // 横幅永不出现，实测烧满 150s×2）。改法：kind 合法 + sourceVersion
  // 对齐当前 data_version（读索引 ETag W/"vN"），分类指向不存在的分片
  // → 读侧分片校验失败 → fallback，断言不变。
  async function writeDegradedStub(req: import('@playwright/test').APIRequestContext) {
    const apiPort = Number(process.env.NAVHUB_API_PORT || 8787);
    const base = `http://127.0.0.1:${apiPort}`;
    const idxPath = 'src/navsphere/content/navigation-index.json';
    const docPath = 'src/navsphere/content/navigation.json';
    // 整包也必须为空（#603 降级语义之后）：分片校验不过只会回落整包读，
    // 整包读到中枢实时数据时 degraded:false、横幅不出现。先把整包写空：
    // 读侧 looksEmpty → 回退构建期基线 + degraded:true——仅当库里无非托管
    // 站点时成立；否则整包仍非空、横幅不出现（见文件头）。写空须带二阶段
    // 确认（新写 0 站点，confirmLargeDeletion + expectedCount: 0）；写空
    // 会软删托管站点、物理删托管可见类目，只在导航写锁内发生，afterAll 经
    // restoreBaselineWithRetry 重播完整基线恢复。整包先写（写整包会
    // 递增 data_version），索引版本必须在写空之后取（与
    // helpers.seedValidNavigation 同口径：整包先写、索引随后）。
    const emptyDoc = await req.put(`${base}/api/storage`, {
      data: {
        path: docPath,
        content: JSON.stringify({ navigationItems: [], replacementHistory: [] }),
        confirmLargeDeletion: true,
        expectedCount: 0,
      },
    });
    expect(emptyDoc.status(), `降级整包桩写入失败: ${await emptyDoc.text()}`).toBe(200);
    let version = 424242;
    const cur = await req.get(`${base}/api/storage?path=${encodeURIComponent(idxPath)}`);
    const etag = cur.headers()['etag'] || '';
    const m = etag.match(/v(\d+)/);
    if (m) version = Number(m[1]);
    const res = await req.put(`${base}/api/storage`, {
      data: {
        path: idxPath,
        content: JSON.stringify({
          kind: 'navhub-navigation-index',
          sourceVersion: version,
          totalItems: 1,
          categories: [
            {
              id: 'e2e-degraded-missing',
              title: '降级桩',
              shardPaths: ['src/navsphere/content/navigation-cat-e2e-degraded-missing.json'],
              itemCount: 1,
            },
          ],
          replacementHistory: [],
        }),
      },
    });
    expect(res.status(), `降级索引桩写入失败: ${await res.text()}`).toBe(200);
    // 中枢直写不经 Web 写路径失效：按生产口径写后主动再验证
    // （见 helpers.revalidateWebCache），否则降级态靠 60s 窗口才可见。
    await revalidateWebCache(req);
  }

  /**
   * 读中枢整包真值：「整包空」按站点层判（2026-12-16 AC-3.1b）——分类壳还在、
   * 站点全空同样是空（产品 hasNavSites 与渲染 countCategorySites 同口径）。
   * 只判 navigationItems.length 会把壳态误判为实时，横幅等价关系随之错位。
   */
  async function readNavDoc(
    req: import('@playwright/test').APIRequestContext,
  ): Promise<{ items: Array<Record<string, unknown>>; totalSites: number }> {
    const apiPort = Number(process.env.NAVHUB_API_PORT || 8787);
    const res = await req.get(
      `http://127.0.0.1:${apiPort}/api/storage?path=${encodeURIComponent('src/navsphere/content/navigation.json')}`,
    );
    if (!res.ok()) return { items: [], totalSites: 0 };
    const data = await res.json().catch(() => null);
    const items = (data as { navigationItems?: unknown } | null)?.navigationItems;
    const list = Array.isArray(items) ? (items as Array<Record<string, unknown>>) : [];
    const countItems = (v: unknown): number =>
      Array.isArray((v as { items?: unknown } | null)?.items)
        ? (v as { items: unknown[] }).items.length
        : 0;
    const totalSites = list.reduce(
      (sum, cat) =>
        sum +
        countItems(cat) +
        (Array.isArray(cat.subCategories)
          ? (cat.subCategories as unknown[]).reduce((s, sub) => s + countItems(sub), 0)
          : 0),
      0,
    );
    return { items: list, totalSites };
  }

  /** 整包里第一个活站点的标题（只取有站分类的站点名，不取分类/子分类名）。 */
  async function firstLiveTitle(req: import('@playwright/test').APIRequestContext): Promise<string | null> {
    const { items } = await readNavDoc(req);
    const titleOf = (v: unknown): string | null => {
      const arr = (v as { items?: unknown } | null)?.items;
      if (!Array.isArray(arr)) return null;
      for (const el of arr) {
        const t = (el as { title?: unknown } | null)?.title;
        if (typeof t === 'string' && t) return t;
      }
      return null;
    };
    for (const cat of items) {
      const direct = titleOf(cat);
      if (direct) return direct;
      if (Array.isArray(cat.subCategories)) {
        for (const sub of cat.subCategories as unknown[]) {
          const t = titleOf(sub);
          if (t) return t;
        }
      }
    }
    return null;
  }

  let releaseShardLock: (() => void) | undefined;
  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(900_000); // 含分片锁等待（与 settings 文件串行化）
    releaseShardLock = await acquireNavWriteLock();
    const req = await playwright.request.newContext();
    try {
      await writeDegradedStub(req);
    } finally {
      await req.dispose();
    }
  });

  test.afterAll(async ({ playwright }) => {
    // 恢复合法播种再放锁：settings 用例不必等自愈轮询，首页直接回到非降级态
    const req = await playwright.request.newContext();
    try {
      await restoreBaselineWithRetry(req);
    } finally {
      await req.dispose();
      releaseShardLock?.();
    }
  });

  test('横幅当现则现、当隐则隐：整包空时降级条在分类流上方、Bento 之外；整包实时时横幅不出现', async ({ page }) => {
    test.setTimeout(300_000); // 下方轮询上限 120s，单用例预算须覆盖之
    await page.goto('/');
    await expect(page.getByRole('button', { name: '更多', exact: true })).toBeVisible({
      timeout: 60_000,
    });

    const banner = page
      .getByRole('status')
      .filter({ hasText: '导航数据暂时取不到，下面是兜底内容。' });
    // 首页 ISR revalidate=60：索引桩写入前生成的快照可继续服务至多一个
    // ISR 周期（+再生时间）。轮询重载直到页面状态与中枢真值一致，断言本身不放宽；
    // 预算须超过 ISR 周期，慢机上 30s 必然假红（2026-12-05 gate1 实证）。
    // 并行用例写站点会递增 data_version：轮询中每轮先重写桩（对齐最新版本）
    // 再重载，直到横幅状态与真值一致。
    const stubReq = await page.context().request;
    await expect
      .poll(
        async () => {
          const { totalSites } = await readNavDoc(stubReq).catch(() => ({ items: [], totalSites: 0 }));
          const docEmpty = totalSites === 0;
          if ((await banner.isVisible().catch(() => false)) === docEmpty) return true;
          await writeDegradedStub(stubReq).catch(() => {});
          await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
          const { totalSites: sites2 } = await readNavDoc(stubReq).catch(() => ({ items: [], totalSites: 0 }));
          return (await banner.isVisible().catch(() => false)) === (sites2 === 0);
        },
        { timeout: 120_000, intervals: [2_000] },
      )
      .toBe(true);

    // 结算时刻的真值（轮询已保证页面与真值一致，此处只读一次定分支）
    const { totalSites } = await readNavDoc(stubReq);
    const docEmpty = totalSites === 0;

    if (docEmpty) {
      // 整包空分支：横幅必须出现，旧位置断言原样保留
      await expect(banner).toBeVisible();

      // 明确是「降级」而不是「空库/用户隐藏」：重试入口必须在
      await expect(banner.getByRole('button', { name: '重试' })).toBeVisible();

      // 位置层：任何 Bento 作用域里都不许出现该降级条
      expect(
        await page.locator('[data-bento-canvas] [role="status"]').filter({ hasText: '导航数据暂时取不到' }).count(),
        '降级条不得出现在 [data-bento-canvas] 内',
      ).toBe(0);
      expect(
        await page.locator('[data-bento-block-id] [role="status"]').filter({ hasText: '导航数据暂时取不到' }).count(),
        '降级条不得作为 Bento 网格块渲染',
      ).toBe(0);

      // 上方关系：降级条的纵坐标必须小于分类网格顶边（若网格已渲染）
      const bento = page.locator('[data-bento-canvas]').first();
      if (await bento.count()) {
        const bannerBox = await banner.boundingBox();
        const bentoBox = await bento.boundingBox();
        expect(bannerBox, '降级条应有布局盒').not.toBeNull();
        expect(bentoBox, '分类网格应有布局盒').not.toBeNull();
        expect(bannerBox!.y).toBeLessThan(bentoBox!.y);
      }
    } else {
      // 整包实时分支（#603 线上事故回归锁）：横幅不得出现，且首页渲染了整包里的活数据
      await expect(banner).toHaveCount(0);
      const title = await firstLiveTitle(stubReq);
      if (title) {
        await expect(page.getByText(title).first()).toBeVisible({ timeout: 30_000 });
      }
    }

    // 降级 + 空分类时不得把「隐藏/没有」当唯一解释（§4 口径）
    await expect(page.getByText('当前所有分类已被隐藏', { exact: true })).toHaveCount(0);
  });
});
