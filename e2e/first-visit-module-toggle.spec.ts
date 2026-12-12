import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { openToolbarMore, revalidateWebCache } from './helpers';

/**
 * SPEC-首访信任-2026-11-27（v2）· AC-1.6b：后台「首访引导卡」开关必须**同时**关掉徽章与引导卡。
 *
 * 为什么单独成文：本用例要改**服务端**站点配置（`features.onboarding=false`），
 * 写进去会影响同进程内后续所有 spec。所以：① 独立文件，不污染
 * `first-visit-trust.spec.ts`；② 写 → 断言 → **还原**全在同一个 test 内，
 * `try/finally` 保证还原；③ 还原后回读中枢**自证**已复原。
 *
 * 造数为什么走中枢 `/api/storage`（不是 page.route / addInitScript）：
 *   `readSiteSettingsWithStatus()`（`lib/site-config-source.ts:14-20`）
 *   → `getFileContentWithStatus()`（`lib/github.ts:227`）→ `getAdapter().read()`，
 *   读的是**中枢存储**，不经浏览器，前端手段一概拦不到。
 *   同一套路已在 `e2e/videos-smoke.spec.ts:67-80` 验证过。
 *   PUT 声明 `scope: "admin"`（`apps/api/src/routes/navsphere.ts:111`），但 E2E 跑
 *   `dev-all`（dev 环境），`authRequired` 跟随 NODE_ENV
 *   （`apps/api/src/config.ts:679` `bool("NAVHUB_AUTH_REQUIRED", isProd)`）⇒ 开放模式，
 *   匿名可写。若将来 E2E 改跑 production 构建（`NAVHUB_E2E_PROD=1`）这里会 401，
 *   届时必须改走 admin token，**不得放宽断言**。
 *
 * ⚠️ 本用例为什么需要**跨缓存窗口轮询**（这是本文件最需要注意的一点）：
 *   `site.json` 的读**不是**直读中枢，而是走 Next Data Cache——
 *   `storage-adapter.ts:307` `useDataCache = isRead && revalidateS > 0 && !noStore
 *   && !isDataCacheExempt(url)`，`site.json` 不在豁免名单里（豁免只有
 *   videos.json / resource-metadata.json，见 `:168-171`），所以它带
 *   `revalidate: 60` + `tags: [storage:<path>, HUB_CACHE_TAG]` 进缓存。
 *   失效只能靠写侧 `revalidateTag`，而那条路在 Web 侧：
 *     - `/api/hub/api/storage` PUT —— hub 代理，`scope=admin`
 *       （`lib/hub-route-policy.generated.ts:349`），走 `decideHubRequest`
 *       要求管理员会话（`lib/hub-route-policy.ts:82`），E2E 无登录态 → 403；
 *     - `/api/site` POST —— `verifyAdminSession()`（`app/api/site/route.ts:86`），同上 403；
 *     - 直连中枢（本文件用的这条）—— 写成功，但**不经过 Web 的 revalidateTag**，
 *       所以最多要等一个 60s 缓存窗口 + 一个 ISR 窗口才能看到新值。
 *   ⇒ 因此写入后用 `expect.poll` 跨窗口轮询，而不是 sleep 一下就断言。
 *     这不是「放宽断言」：轮询的**终态断言仍是不存在**，只是给了缓存收敛的时间。
 *     若整段窗口内一直是旧值，说明造数真的不可行 —— 该红就红，报卡点。
 */

const SITE_PATH = 'src/navsphere/content/site.json';
/** 与 `lib/site-settings.ts:27` 的 SITE_CONTENT_PATH 同值 */

/** 缓存收敛窗口：Data Cache 60s + ISR 60s，留余量 */
const CONVERGE_MS = 150_000;
/** 轮询间隔：够密以尽早抓到翻转，又不至于把 dev server 打满 */
const POLL_STEP_MS = 5_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function apiBase(): string {
  return `http://localhost:${Number(process.env.NAVHUB_API_PORT || 8787)}`;
}

/** 读中枢当前 site.json 原值（还原要写回这一份，不是仓库里的构建期基线） */
async function readSiteJson(req: APIRequestContext): Promise<Record<string, unknown>> {
  const res = await req.get(`${apiBase()}/api/storage?path=${encodeURIComponent(SITE_PATH)}`);
  expect(res.status(), `读取中枢 site.json 失败: ${await res.text()}`).toBe(200);
  const body = (await res.json()) as { content?: unknown } | Record<string, unknown>;
  const raw = (body as { content?: unknown }).content ?? body;
  if (typeof raw === 'string') return JSON.parse(raw) as Record<string, unknown>;
  return raw as Record<string, unknown>;
}

/** PUT 中枢 /api/storage（写路径口径见 videos-smoke.spec.ts:73） */
async function putSiteJson(req: APIRequestContext, content: unknown): Promise<void> {
  const res = await req.put(`${apiBase()}/api/storage`, {
    data: { path: SITE_PATH, content: JSON.stringify(content) },
  });
  expect(res.status(), `站点配置写入失败: ${await res.text()}`).toBe(200);
  // 中枢直写不经 Web 写路径失效：按生产口径写后主动再验证
  // （见 helpers.revalidateWebCache），否则收敛靠 60s 窗口顶穿预算。
  await revalidateWebCache(req);
}

/** 首页壳就绪锚点（与 first-visit-trust.spec.ts 同口径） */
async function gotoHomeReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '更多', exact: true })).toBeVisible({
    timeout: 60_000,
  });
}

/** 移动端徽章是否可见（走「切换工作区与快捷功能」下拉） */
async function guideBadgeCount(page: Page): Promise<number> {
  const trigger = page.getByRole('button', { name: '切换工作区与快捷功能', exact: true });
  await expect(trigger).toBeVisible({ timeout: 60_000 });
  await trigger.click();
  // 先等菜单容器打开再数菜单项：click 后固定等 400ms 就 count，慢机上
  // 菜单未挂载时 count 恒 0，会把「还没打开」误判成「徽章已消失」，
  // 关窗收敛假通过、后续断言②在旧缓存页面上失败（2026-12-09 复现）。
  const menu = page.getByRole('menu', { name: '切换工作区与快捷功能' });
  const menuOpen = await menu
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!menuOpen) {
    await trigger.click().catch(() => {});
    await menu.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  }
  const badge = page.getByRole('menuitem', { name: '向导与设首页', exact: true });
  // 菜单已打开，给菜单项一帧挂载时间后读当帧数量
  await page.waitForTimeout(400);
  const count = await badge.count();
  await page.keyboard.press('Escape');
  return count;
}

/**
 * 跨缓存窗口等待某个条件成立。
 * 每次尝试都**重新 goto**：Data Cache 是进程级的，但 SSR 结果还受 ISR 与
 * RSC 缓存影响，重新导航最贴近真实用户「刷新就看新值」的路径。
 */
async function waitForHomeFlag(
  page: Page,
  label: string,
  probe: () => Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + CONVERGE_MS;
  let last = ''
  let attempt = 0;
  while (Date.now() < deadline) {
    attempt += 1;
    try {
      if (await probe()) return;
    } catch (err) {
      last = err instanceof Error ? err.message.split('\n')[0] : String(err);
    }
    await sleep(POLL_STEP_MS);
    await gotoHomeReady(page).catch((err) => {
      last = err instanceof Error ? err.message.split('\n')[0] : String(err);
    });
  }
  throw new Error(
    `${label}：${Math.round(CONVERGE_MS / 1000)}s（${attempt} 次轮询）内未收敛到预期状态` +
      (last ? `；最后一次错误：${last}` : ''),
  );
}

test.describe('AC-1.6b · features.onboarding=false 时徽章与引导卡都不渲染', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('关掉「首访引导卡」后：① 移动端徽章不存在 ② guide Tab 内引导卡不存在', async ({
    page,
    playwright,
  }) => {
    // 关窗收敛 ≤150s + 还原收敛 ≤150s + 断言余量
    test.setTimeout(420_000);

    const req = await playwright.request.newContext();
    let baseline: Record<string, unknown> | null = null;

    try {
      baseline = await readSiteJson(req);
      // 只显式关掉 onboarding，其余 features 项原样保留
      //（normalizeSettings 对缺失项按「全开」处理，见 lib/site-settings.ts:208-211）
      const prevFeatures =
        baseline.features && typeof baseline.features === 'object'
          ? (baseline.features as Record<string, unknown>)
          : {};
      await putSiteJson(req, { ...baseline, features: { ...prevFeatures, onboarding: false } });

      // 自证造数确实写进了中枢（不是「以为写了」）
      const written = await readSiteJson(req);
      expect(
        (written.features as Record<string, unknown> | undefined)?.onboarding,
        '造数失败：中枢 site.json 里 features.onboarding 未变成 false',
      ).toBe(false);

      // ① 徽章：等它消失（跨缓存窗口），依赖 navigation-content.tsx:1669 的
      //    `&& sectionOn('onboarding')`
      await gotoHomeReady(page);
      await waitForHomeFlag(page, 'AC-1.6b 断言①（徽章应消失）', async () => {
        const n = await guideBadgeCount(page);
        return n === 0;
      });
      await expect(
        page.getByRole('menuitem', { name: '向导与设首页', exact: true }),
        'features.onboarding=false 时徽章必须不渲染（AC-1.6b 断言①，F1-① navigation-content.tsx:1669）',
      ).toHaveCount(0);

      // ② 引导卡：外观弹窗切到 guide Tab 后，不该有「新手引导」region
      //    依赖 appearance-guide-dialog.tsx:358 的 `showOnboardingCard` 门控
      await openToolbarMore(page);
      const trigger = page.getByRole('button', { name: '打开外观与阅读设置' }).first();
      await trigger.click();
      await page.getByRole('button', { name: '皮肤、壁纸、新手向导与 DIY 排版' }).click();
      const dialog = page.getByRole('dialog', { name: '外观排版与新手向导' });
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      const guideTab = dialog.getByRole('tab', { name: '新手向导与设首页' });
      await guideTab.click();
      await expect(guideTab).toHaveAttribute('aria-selected', 'true');
      await expect(
        page.getByRole('region', { name: '新手引导' }),
        'features.onboarding=false 时引导卡必须不渲染（AC-1.6b 断言②，F1-② appearance-guide-dialog.tsx:358）',
      ).toHaveCount(0);
    } finally {
      // 还原成中枢原值（不是回写仓库基线——中枢可能已被别的写入改过）
      if (baseline) await putSiteJson(req, baseline).catch(() => {});
      // 还原自证：回读中枢，onboarding 不得还被钉在 false
      if (baseline) {
        const after = await readSiteJson(req).catch(() => null);
        const flags = (after?.features ?? {}) as Record<string, unknown>;
        expect(
          flags.onboarding,
          '还原失败：中枢 features.onboarding 仍为 false，会把本用例状态泄漏给后续 spec',
        ).not.toBe(false);
        // Web 读侧收敛自证：中枢已复原不等于 Web 缓存已复原——并行 worker
        // 里的 first-visit-trust 读的是 Web 侧。等到首页菜单项重新可见
        // 才放行，关窗状态不泄漏给后续 spec（2026-12-05 gate1 集成实证）。
        await waitForHomeFlag(page, '还原后引导菜单项未在收敛窗内恢复可见', async () => {
          const trigger = page.getByRole('button', { name: '切换工作区与快捷功能', exact: true });
          if (!(await trigger.isVisible().catch(() => false))) return false;
          // 菜单打开与挂载在慢机上可超 5s，且重复 click 会把已打开的菜单
          // 关掉（2026-12-09 门槛①本地复现：服务端 10s 已收敛、探针恒
          // 假阴性，终局快照里菜单开着且菜单项在位）。先等菜单容器打开
          // （没打开才补点一次，多为水合未完成），再长等菜单项可见。
          const menu = page.getByRole('menu', { name: '切换工作区与快捷功能' });
          const item = page.getByRole('menuitem', { name: '向导与设首页', exact: true });
          await trigger.click().catch(() => {});
          const menuOpen = await menu
            .waitFor({ state: 'visible', timeout: 5_000 })
            .then(() => true)
            .catch(() => false);
          if (!menuOpen) {
            await trigger.click().catch(() => {});
            await menu.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});
          }
          return item
            .waitFor({ state: 'visible', timeout: 15_000 })
            .then(() => true)
            .catch(() => false);
        });
      }
      await req.dispose();
    }
  });
});
