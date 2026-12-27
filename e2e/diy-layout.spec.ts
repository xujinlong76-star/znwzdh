import fs from 'node:fs';
import { acquireNavReadLock, ensureBaselineHome } from './helpers';
import { test, expect, type Page, type Locator } from '@playwright/test';

// 导航读锁：settings 单分类播种 / degrade 降级桩窗口内首页数据被改写，
// 本文件让行等待（写者恢复基线后放行），避免读到中途数据假红
let releaseNavReadLock: (() => void) | undefined;
test.beforeAll(async ({ playwright }) => {
  test.setTimeout(900_000);
  releaseNavReadLock = await acquireNavReadLock();
  const req = await playwright.request.newContext();
  try {
    await ensureBaselineHome(req);
  } finally {
    await req.dispose();
  }
});
test.afterAll(async () => {
  releaseNavReadLock?.();
});

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:3000';
// 移动端首页首个 layout-block 可能是只有 1 张卡的置顶/小组件区块；
// 拖拽类用例须选第一个卡数 >=3 的区块（桌面端即首区块，行为不变）。
async function richBlockIndex(page: Page): Promise<number> {
  return page.evaluate(() => {
    const blocks = [...document.querySelectorAll('[data-testid="layout-block"]')];
    const counts = blocks.map((b) => b.querySelectorAll('[data-testid="site-card"]').length);
    const rich = counts.findIndex((c) => c >= 3);
    if (rich >= 0) return rich;
    let best = 0;
    counts.forEach((c, i) => { if (c > (counts[best] ?? 0)) best = i; });
    return best;
  });
}
async function richBlock(page: Page): Promise<Locator> {
  return page.getByTestId('layout-block').nth(await richBlockIndex(page));
}

// 兼容本地 macOS 与 GitHub Actions Linux CI 的快捷键修饰符
const MOD_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';
// 本仓实际 DIY 布局持久化 Key
const LAYOUT_STORAGE_KEY = 'navhub_home_diy_config_v3';
const FEATURE_MASK_KEY = 'navhub_feature_mask_v1';
const LOCAL_PACKS_KEY = 'navhub_local_layout_packs_v2';

// ============================================================================
// 通用拖拽与辅助工具（专为 @dnd-kit + react-grid-layout 调优）
// ============================================================================

/**
 * 拟真平滑拖拽到目标元素
 * 解决 @dnd-kit activationConstraint (distance: 6) 与 RGL 指针碰撞丢帧问题
 */
async function smoothDragTo(
  page: Page,
  source: Locator,
  target: Locator,
  options?: {
    targetPosition?: { xRatio?: number; yRatio?: number };
    steps?: number;
    holdMs?: number;
  }
) {
  await source.scrollIntoViewIfNeeded();
  const srcBox = await source.boundingBox();
  const dstBox = await target.boundingBox();
  if (!srcBox || !dstBox) {
    throw new Error('拖拽元素或目标元素未渲染（boundingBox 为空）');
  }

  const startX = srcBox.x + srcBox.width / 2;
  const startY = srcBox.y + srcBox.height / 2;
  const endX = dstBox.x + dstBox.width * (options?.targetPosition?.xRatio ?? 0.5);
  const endY = dstBox.y + dstBox.height * (options?.targetPosition?.yRatio ?? 0.5);

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // 先微移 10px 稳定触发 PointerSensor 的 distance 阈值
  await page.mouse.move(startX + 10, startY + 2, { steps: 3 });
  await page.waitForTimeout(150);
  // 分步平滑移动至目标点，触发容器碰撞检测与占位槽计算
  await page.mouse.move(endX, endY, { steps: options?.steps ?? 36 });
  // 拖拽中 sortable 以 transform 移位目标卡：驻留期间跟踪目标当前中心，
  // 避免指针停在旧坐标上导致悬停合并计时重置/落点漂移
  for (let i = 0; i < 3; i++) {
    const cur = await target.boundingBox().catch(() => null);
    if (cur) {
      await page.mouse.move(
        cur.x + cur.width * (options?.targetPosition?.xRatio ?? 0.5),
        cur.y + cur.height * (options?.targetPosition?.yRatio ?? 0.5),
        { steps: 4 },
      );
    }
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(options?.holdMs ?? 600);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

/** 按相对像素位移平滑拖拽（适用于 RGL 区块移位与边缘缩放手柄） */
async function smoothDragByDelta(
  page: Page,
  handle: Locator,
  deltaX: number,
  deltaY: number,
  steps = 16
) {
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  if (!box) throw new Error('抓手元素未渲染');

  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;

  await page.mouse.move(startX, startY);
  await page.waitForTimeout(120);
  await page.mouse.down();
  await page.mouse.move(startX + 6, startY + 2, { steps: 2 });
  await page.waitForTimeout(150);
  await page.mouse.move(startX + deltaX, startY + deltaY, { steps });
  await page.waitForTimeout(200);
  await page.mouse.up();
  await page.waitForTimeout(500);
}

/** 合成 MouseEvent 拖拽兜底：与 react-draggable/resizable 的 document 监听链同路。 */
async function syntheticDragByDelta(
  page: Page,
  handle: Locator,
  deltaX: number,
  deltaY: number,
) {
  await handle.scrollIntoViewIfNeeded();
  await handle.evaluate(
    async (el, { dx, dy }) => {
      const rect = el.getBoundingClientRect();
      const startX = rect.x + rect.width / 2;
      const startY = rect.y + rect.height / 2;
      // RGL v2 的拖拽/缩放监听走 Pointer Events：只发 MouseEvent 时
      // pointerdown 监听收不到事件、整段拖拽无声失效（2026-12-09 CI
      // DIY 2.3/1.2 五次重试全落空实证）。真实输入会同时产生 pointer
      // 与 mouse 两套事件，这里成对派发并在步进间等一帧，让 RGL 的
      // 状态机逐帧处理（同步连发会被批处理吞掉中间位移）。
      const fire = (type: string, x: number, y: number, target: EventTarget) => {
        const up = type.endsWith('up');
        target.dispatchEvent(
          new PointerEvent(type.replace('mouse', 'pointer'), {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: up ? 0 : 1,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true,
          }),
        );
        target.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: up ? 0 : 1,
          }),
        );
      };
      fire('mousedown', startX, startY, el);
      const steps = 16;
      for (let i = 1; i <= steps; i++) {
        fire('mousemove', startX + (dx * i) / steps, startY + (dy * i) / steps, document);
        await new Promise((r) => requestAnimationFrame(r));
      }
      fire('mouseup', startX + dx, startY + dy, document);
    },
    { dx: deltaX, dy: deltaY },
  );
  await page.waitForTimeout(500);
}


async function scrollRevealAll(page: Page) {
  await page.evaluate(async () => {
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 200));
    for (let i = 0; i < 80; i++) {
      window.scrollBy(0, Math.floor(window.innerHeight * 1.0));
      await new Promise((r) => setTimeout(r, 60));
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 10) break;
    }
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 300));
  });
}

// 首页胶囊改版：旧分类默认折叠，DIY 用例先展开传统分类再断言 layout-block
async function expandLegacyCategories(page: Page) {
  const toggle = page.getByTestId('toggle-legacy-categories');
  await page
    .waitForFunction(
      () =>
        document.querySelector('[data-testid="toggle-legacy-categories"]') !== null ||
        document.querySelector('[data-testid="layout-block"]') !== null,
      undefined,
      { timeout: 25_000 },
    )
    .catch(() => {});
  // 水合前点击无响应：重试点击直到 layout-block 出现（最多约 25 秒）
  for (let attempt = 0; attempt < 25; attempt++) {
    if ((await page.getByTestId('layout-block').count()) > 0) break;
    if (await toggle.isVisible().catch(() => false)) {
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
        await toggle.scrollIntoViewIfNeeded().catch(() => {});
        await toggle.click().catch(() => {});
      }
    }
    await page.waitForTimeout(1_000);
  }
}

async function reloadPage(page: Page) {
  // 重载偶发 ERR_ABORTED（帧在导航中途被拆）：回退到整页 goto，断言不变
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(async () => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  });
  await expandLegacyCategories(page);
}

async function openPackPanel(page: Page) {
  const textarea = page.getByTestId('pack-import-textarea');
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await textarea.isVisible().catch(() => false)) break;
    await page.getByTestId('diy-btn-pack').click().catch(() => {});
    const shown = await expect(textarea).toBeVisible({ timeout: 15_000 }).then(() => true).catch(() => false);
    if (shown) break;
  }
  await expect(textarea).toBeVisible({ timeout: 15_000 });
  await textarea.scrollIntoViewIfNeeded().catch(() => {});
}

async function enterDiyMode(page: Page) {
  test.setTimeout(240_000); // 进入重试+45s 补卡轮询+拖拽，90s 全局预算不够
  const toolbar = page.getByTestId('diy-toolbar');
  if (await toolbar.isVisible().catch(() => false)) return;

  // 进入期间收 console/pageerror/请求失败：工具栏 chunk 加载失败、挂载期
  // 抛错只会让工具栏静默不出现；失败时把证据贴进报告附件，下次不用再猜。
  const entryEvidence: string[] = [];
  const onConsole = (msg: any) => {
    if (msg.type() === 'error') entryEvidence.push(`console.error: ${msg.text()}`.slice(0, 300));
  };
  const onPageError = (err: any) =>
    entryEvidence.push(`pageerror: ${String((err && err.stack) || err)}`.slice(0, 1500));
  const onRequestFailed = (req: any) =>
    entryEvidence.push(
      `requestfailed: ${req.url()} ${req.failure()?.errorText || ''}`.slice(0, 300),
    );
  // 403 只走 response 不走 requestfailed：把 4xx/5xx 的 URL 与响应体都记下来，
  // 否则只知道“有两次 403”却不知道是哪道门（CSRF / 策略 / 身份 / 中枢 R31）。
  const onResponse = (res: any) => {
    if (res.status() >= 400) {
      entryEvidence.push(`response: ${res.status()} ${res.url()}`.slice(0, 300));
      // 响应头是同步可读的：403 出自代理还是中枢，x-request-id 有无即分
      // （Run 4 证实 response.text() 会在该 403 上挂 57s 直到用例结束，
      // 故响应体改走 3s 竞速，超时则记 hung，不再无声丢失）。
      try {
        entryEvidence.push(
          `response-headers: ${res.status()} ${JSON.stringify(res.headers())}`.slice(0, 500),
        );
      } catch {}
      Promise.race([
        res
          .text()
          .then((t: string) => (t ? `response-body: ${res.status()} ${t.slice(0, 200)}` : null)),
        page.waitForTimeout(3000).then(() => `response-body: ${res.status()} (body unread after 3s)`),
      ])
        .then((line) => {
          if (line) entryEvidence.push(line);
        })
        .catch(() => {});
    }
  };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('requestfailed', onRequestFailed);
  page.on('response', onResponse);
  // 入口状态快照：开关个数/可见性/遮挡、aria-pressed（= isEditingLayout）、
  // 打开的对话框、data-diy-editing。只读 DOM，不碰应用状态。
  const dumpEntryState = async (label: string) => {
    const state = await page
      .evaluate(() => {
        const btns = [...document.querySelectorAll('[data-testid="diy-toggle-btn"]')];
        const btn = btns[0] as HTMLElement | undefined;
        const rect = btn?.getBoundingClientRect();
        const hit =
          rect && rect.width > 0
            ? (
                document.elementFromPoint(
                  rect.x + rect.width / 2,
                  rect.y + rect.height / 2,
                ) as HTMLElement | null
              )?.outerHTML?.slice(0, 200) ?? null
            : null;
        return {
          toggleCount: btns.length,
          toggleVisible: btn
            ? btn.offsetParent !== null && getComputedStyle(btn).visibility !== 'hidden'
            : false,
          togglePressed: btn?.getAttribute('aria-pressed'),
          toggleBox: rect
            ? {
                x: Math.round(rect.x),
                y: Math.round(rect.y),
                w: Math.round(rect.width),
                h: Math.round(rect.height),
              }
            : null,
          hitAtCenter: hit,
          dialogs: [...document.querySelectorAll('[role="dialog"]:not([aria-hidden="true"])')].map(
            (el) => (el as HTMLElement).outerHTML.slice(0, 200),
          ),
          diyEditingAttr: document.documentElement.getAttribute('data-diy-editing'),
          toolbarPresent: !!document.querySelector('[data-testid="diy-toolbar"]'),
          mainContentPresent: !!document.querySelector('#main-content'),
          domNodes: document.querySelectorAll('*').length,
        };
      })
      .catch((e) => ({ error: String(e) }));
    entryEvidence.push(`${label}: ${JSON.stringify(state)}`);
  };

  const toggleBtn = page.getByTestId('diy-toggle-btn').first();

  // 等待客户端水合完成（避免在 SSR 静态 HTML 上提前点击导致 onClick 尚未绑定）
  const waitForHydration = async () => {
    const hydratedPill = page.getByText('实时协同就绪').first();
    // 正向锚点：count() 快照有竞态（pill 尚未进 DOM 时误判不存在、
    // 退化成固定 800ms 睡眠，水合慢时仍提前点）。直接等 pill 可见，
    // 超时不致命（个别布局无 pill，后续 toggle 等待兜底）。
    await hydratedPill.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  };

  try {
    await waitForHydration();

    // 单分类聚焦态会收起顶部 NavigationToolbar，只保留 focused-category-bar。
    // 先展开顶栏，否则 DIY toggle 不在 DOM 中；桌面与移动端均覆盖此入口状态。
    // （取自 main 7d0848ac：聚焦态下 toggleBtn.waitFor 会空等 15s 超时。）
    const focusedToolsToggle = page.getByTestId('focused-tools-dropdown-toggle');
    if (await focusedToolsToggle.isVisible().catch(() => false)) {
      await focusedToolsToggle.click();
      await page.getByTestId('diy-toggle-btn').first().waitFor({ state: 'visible', timeout: 10_000 });
    }

    // main(#487): 先等开关可见再交互，避免对未挂载/隐藏节点操作。
    await toggleBtn.waitFor({ state: 'visible', timeout: 15_000 });

    // 「开启 DIY」确认对话框已不存在（U-155 后入口是顶栏双态开关直切编排态，
    // 全仓无 accessible name 恰为「开启 DIY」的按钮）：旧逻辑每轮白等 12s
    // 抢对话框，永远等不到；只等工具栏本身。
    // 另修两处：① 点击失败不再静默吞掉——被遮挡/不可点时记下原因进证据；
    // ② 快捷键补救前先读 aria-pressed（= isEditingLayout）：已开就只等工具栏
    // 挂载，不再按 Ctrl+E 把刚打开的编排态又关回去（双切抵消）。
    let reloads = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await toolbar.isVisible().catch(() => false)) break;
      // 崩溃页（React #185 被页级错误边界接住，整页被「页面渲染遇到错误」
      // 替换、顶栏随之下线）：对死页点 3 轮开关毫无意义。错误卡片自述
      // 「重新加载通常可以恢复」——按它说的做：重载后重新等水合再进，最多 2 次。
      if (
        reloads < 2 &&
        (await page.getByText('页面渲染遇到错误').first().isVisible().catch(() => false))
      ) {
        reloads++;
        entryEvidence.push(`attempt ${attempt}: error boundary detected, reloading (${reloads}/2)`);
        await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await waitForHydration();
        continue;
      }
      if (await toggleBtn.isVisible().catch(() => false)) {
        // 先读真实状态：已是打开态就只等工具栏挂载，绝不再点（双切抵消）。
        // 未开才点一次：直接对 DOM 节点触发 click（取自 main 7d0848ac——
        // 顶栏窄屏/聚焦态响应式重排时 Playwright click 的 hover 稳定性等待
        // 可能超时；DOM click 无此等待，随后仍以 aria-pressed 为准）。
        const pressedBefore = await toggleBtn.getAttribute('aria-pressed').catch(() => null);
        if (pressedBefore !== 'true') {
          // 首击可能落在 React 水合完成前（workers 提升后 CI 负载下实测：
          // evaluate click 后 aria-pressed 恒 false）——每轮点按前先读真实
          // 状态，只在关闭时补击，避免把已打开的编辑态点关；断言面不变。
          // （#505 87d6b15 的轮询补击并入 #497 的三轮重试：单轮内 30s 轮询，
          // 超时则落回下方的 pressed 重读与快捷键兜底。）
          await expect
            .poll(
              async () => {
                if ((await toggleBtn.getAttribute('aria-pressed').catch(() => null)) === 'true')
                  return 'true';
                await toggleBtn
                  .evaluate((button) => (button as HTMLButtonElement).click())
                  .catch(() => {});
                return (await toggleBtn.getAttribute('aria-pressed').catch(() => null)) ?? 'false';
              },
              { timeout: 30_000 },
            )
            .toBe('true')
            .catch(() => {});
        }
        const pressed = await toggleBtn.getAttribute('aria-pressed').catch(() => null);
        if (pressed === 'true') {
          // 已是打开态，只等工具栏挂载，不再补快捷键
          const ok = await toolbar
            .waitFor({ state: 'visible', timeout: 12_000 })
            .then(() => true)
            .catch(() => false);
          if (ok) break;
        } else {
          // 点击未翻转状态（onClick 未绑定/被吞），再补一次快捷键
          await page.keyboard.press(`${MOD_KEY}+e`);
          const ok = await toolbar
            .waitFor({ state: 'visible', timeout: 12_000 })
            .then(() => true)
            .catch(() => false);
          if (ok) break;
        }
      } else {
        await dumpEntryState(`attempt ${attempt}: toggle not visible`);
        await page.locator('body').click({ position: { x: 10, y: 10 } }).catch(() => {});
        await page.keyboard.press(`${MOD_KEY}+e`);
        const ok = await toolbar
          .waitFor({ state: 'visible', timeout: 12_000 })
          .then(() => true)
          .catch(() => false);
        if (ok) break;
      }
    }
    await dumpEntryState('before final expect');
    // main(#487): 工具栏 DOM 在 aria-pressed 翻转后挂载，终检放宽到 45s。
    await expect(toolbar).toBeVisible({ timeout: 45_000 });
  } catch (e) {
    // 失败时把入口证据贴进报告附件（附件留全文）；同时把最关键的一行快照
    // 塞进重抛的错误消息——artifact 下载不到时 annotation 也能直接点名原因。
    try {
      await test
        .info()
        .attach('diy-entry-evidence.txt', {
          body: entryEvidence.join('\n'),
          contentType: 'text/plain',
        });
    } catch {}
    const stateLine = [...entryEvidence].reverse().find((l) => l.startsWith('before final expect')) || '';
    const clicks = entryEvidence.filter((l) => l.includes('click failed')).join(' | ');
    const consoleErrs = entryEvidence
      .filter(
        (l) =>
          l.startsWith('console.error') ||
          l.startsWith('pageerror') ||
          l.startsWith('requestfailed') ||
          l.startsWith('response:'),
      )
      .join(' | ');
    throw new Error(
      `DIY entry failed. ${stateLine} ${clicks ? `CLICKS: ${clicks}. ` : ''}${consoleErrs ? `ERRORS: ${consoleErrs}. ` : ''}orig: ${(e as Error)?.message ?? e}`.slice(0, 2000),
    );
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    page.off('requestfailed', onRequestFailed);
    page.off('response', onResponse);
  }
  await expect(page.locator('[data-bento-canvas="rgl"]')).toBeVisible({ timeout: 20_000 });
  // 渐进渲染下首区块卡片逐帧补齐：拖拽/计数断言前等首区块至少 3 张卡落地
  // 渐进渲染的补卡由可见性驱动：静态轮询不滚动时首区块卡数恒为 1（CI 实测）。
  // 轮询中把首区块滚入视口触发揭示，直到至少 3 张卡落地。
  {
    const deadline = Date.now() + 90_000;
    let count = 0;
    for (;;) {
      count = await (await richBlock(page)).getByTestId('site-card').count();
      if (count >= 3 || Date.now() >= deadline) break;
      await (await richBlock(page)).scrollIntoViewIfNeeded().catch(() => {});
      // 移动端折叠预览每子组只渲染 2 张：展开子组让可拖卡数达标
      await (await richBlock(page)).getByRole('button', { name: /展开全部/ }).first().click({ noWaitAfter: true }).catch(() => {});
      await scrollRevealAll(page);
      await page.waitForTimeout(600);
    }
    expect(count, '首区块 90 秒内仍不足 3 张卡（渐进渲染未补齐）').toBeGreaterThanOrEqual(3);
  }

  // 拖拽前等首网格布局稳定：渐进渲染补卡会让卡片位移，拖拽落点随之漂移
  // （CI 实测重排结果错位）。连续两次采样卡序一致才放行，断言不变。
  {
    const deadline = Date.now() + 30_000;
    let prev = '';
    for (;;) {
      const cur = await page.evaluate(() => {
        const grid = document.querySelector('[data-testid="layout-block"], [data-nav-grid]');
        if (!grid) return '';
        return Array.from(grid.querySelectorAll('[data-testid="site-card"], [data-diy-draggable]'))
          .map((el) => el.getAttribute('data-diy-draggable') || el.getAttribute('data-site-id') || '')
          .join(',');
      });
      if (cur && cur === prev) break;
      prev = cur;
      if (Date.now() > deadline) break;
      await page.waitForTimeout(300);
    }
  }

}

/**
 * 展开区块内全部折叠子分组（“展开全部 N 个”）：编辑态下子分组只渲染窗口内
 * 的卡片（navigation-category-section :1828，data-grid-folded），
 * getCardIdsInBlock 读到的是渲染数不是真实数——跨块拖拽后目标组总数明明
 * 已 +1（截图里“展开全部 8 个”→“9 个”），渲染数却被窗口顶住不动。
 * 计数断言前先全部展开，让 DOM 反映真实列表；不改断言本身。
 */
async function expandAllSubgroups(page: Page, block: Locator) {
  // fail-closed：展开按钮清零才返回。旧写法点击/等待失败全被
  // .catch(() => undefined) 吞掉、12 次上限后直接返回，展开未完成
  // 被当真实计数——main E2E 1.2/3.3 确定性假红（拖拽前快照只读到
  // 窗口渲染数 16，拖拽后展开成功读到 174，Expected 15 Received 174）。
  // 上限放宽到 60：源块真实成员约 175 张、子分组数可能超过旧上限 12，
  // 旧上限本身就可能在展开未完成时截断。超限仍有按钮则抛错带剩余数，
  // 让失败指向展开环节而不是计数断言。
  // 渐进揭示由可见性驱动（enterDiyMode 注释实证：静态轮询不滚动卡数恒定）：
  // 刷新后 CI 实测 fail-closed 版仍红——拖拽前快照 16、拖拽后 174，展开按钮
  // 已清零但卡片未揭示完。故展开前先把区块滚入视口触发揭示，展开后再等
  // 卡数连续稳定（见函数尾），计数口径才归一。断言不动。
  await block.scrollIntoViewIfNeeded().catch(() => undefined);
  await page.waitForTimeout(300);
  for (let i = 0; i < 60; i++) {
    const expandBtns = block.getByRole('button', { name: /展开全部/ });
    const beforeCount = await expandBtns.count();
    if (beforeCount === 0) return;
    const btn = expandBtns.first();
    // 点击失败重试（滚入视口再点），三次仍失败则抛错，不静默放行。
    let clicked = false;
    let lastError: unknown;
    for (let attempt = 0; attempt < 3 && !clicked; attempt++) {
      try {
        await btn.scrollIntoViewIfNeeded({ timeout: 5_000 });
        await btn.click({ timeout: 5_000 });
        clicked = true;
      } catch (error) {
        lastError = error;
        await page.waitForTimeout(300);
      }
    }
    if (!clicked) {
      throw new Error(
        `expandAllSubgroups: 「展开全部」按钮点击 3 次均失败（剩余 ${beforeCount} 个）：${String(lastError)}`,
      );
    }
    // 正向等待：展开生效后该组「展开全部」按钮消失（计数下降）；
    // 固定 250ms 在负载下不够、空转时又白等。超时即抛错（fail-closed），
    // 不再吞掉后拿未展开的渲染数去比对。
    await expect
      .poll(() => block.getByRole('button', { name: /展开全部/ }).count(), { timeout: 5_000 })
      .toBeLessThan(beforeCount);
  }
  const remaining = await block.getByRole('button', { name: /展开全部/ }).count();
  if (remaining > 0) {
    throw new Error(`expandAllSubgroups: 展开 60 次后仍剩 ${remaining} 个「展开全部」按钮，计数口径未归一化`);
  }
  // 等渐进揭示补齐：区块滚入视口后卡数按帧增长，连续 3 次采样（间隔
  // 400ms）不变才算揭示完成；增长中途的快照会少读（16 vs 真实 175）。
  // 超时不抛错——后续计数断言仍按原口径判定，不掩盖真实失败。
  let prevCount = -1;
  let stableRounds = 0;
  for (let i = 0; i < 50 && stableRounds < 3; i++) {
    const curCount = await block.getByTestId('site-card').count();
    if (curCount === prevCount) {
      stableRounds++;
    } else {
      prevCount = curCount;
      stableRounds = 0;
      await block
        .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior }))
        .catch(() => undefined);
    }
    await page.waitForTimeout(400);
  }
}

async function getCardIdsInBlock(block: Locator): Promise<string[]> {
  return block.getByTestId('site-card').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-site-id') || el.textContent?.trim() || '')
  );
}

/**
 * 等卡片清单稳定（连续两次读数一致）再返回：渐进渲染/子组展开未稳时
 * 快照会少读（round23 1.3 实证：before 少 151 张，Undo 后清单变全，
 * 精确相等断言假红）。只等稳定，不改变断言口径。
 */
async function stableCardIds(page: Page, block: Locator): Promise<string[]> {
  let prev = await getCardIdsInBlock(block);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(300);
    const cur = await getCardIdsInBlock(block);
    if (cur.length === prev.length && cur.every((v, idx) => v === prev[idx])) return cur;
    prev = cur;
  }
  return prev;
}

/**
 * 展开区块内全部子分类（渐进渲染下折叠子分类只渲染前 N 张卡，
 * 直接数 DOM 卡片会低估真实数量——3.3 实测批量移动成功后 dst 渲染计数不变）。
 * 计数类断言前先展开，使 DOM 计数等于数据计数。
 */
async function expandAllSubcategoriesInBlock(page: Page, block: Locator) {
  for (let round = 0; round < 4; round++) {
    const expandBtns = block.getByRole('button', { name: /展开全部/ });
    const count = await expandBtns.count();
    if (count === 0) break;
    for (let i = 0; i < count; i++) {
      await expandBtns.nth(i).click({ noWaitAfter: true }).catch(() => {});
    }
    await page.waitForTimeout(250);
  }
}

/**
 * 等 RGL 布局稳定：连续两次采样（间隔 150ms）两块的外框（x/y/w/h）都纹丝不动才返回。
 * 2.2/2.3/2.5 曾共用一个抖动源——缩放/拖拽后只等固定 350ms 就断言，RGL 回流未完成时
 * data-bento-w、boundingBox 读到的还是中间态；此处以“外框不再变化”为准再放行。
 */
async function waitForBlocksSettled(page: Page, blockA: Locator, blockB: Locator, timeout = 15_000) {
  const started = Date.now();
  let prev = '';
  while (Date.now() - started < timeout) {
    const [a, b] = await Promise.all([blockA.boundingBox(), blockB.boundingBox()]);
    if (a && b) {
      const cur = [a.x, a.y, a.width, a.height, b.x, b.y, b.width, b.height]
        .map((v) => v.toFixed(1))
        .join(',');
      if (prev === cur) return;
      prev = cur;
    }
    await page.waitForTimeout(150);
  }
}

/**
 * 展开区块内全部子组的「展开全部」截断。
 * 子组默认只渲染前 N 张（navigation-category-section 的 slice limit），
 * 扩站后子组站点数超过 limit 时，DOM 卡片计数与真实站点数脱钩：
 * 在组首插入一张卡，渲染数仍是 limit（末尾一张被挤出窗口）。
 * 计数型断言前先全展开，渲染数才等于真实数。
 */
async function expandBlockFully(block: Locator) {
  const expandBtns = block.getByRole('button', { name: /展开全部/ });
  for (let guard = 0; guard < 20; guard++) {
    const count = await expandBtns.count();
    if (count === 0) return;
    await expandBtns.first().click({ noWaitAfter: true });
    await expect
      .poll(async () => expandBtns.count(), { timeout: 5_000 })
      .toBeLessThan(count)
      .catch(() => {});
  }
}


/**
 * 若批量栏可见（上一次缩放误触拉出了框选），先取消全选：残留选区会把后续
 * “单卡拖拽”变成“批量拖拽”，导致 1.2 的数量断言按 3 张而不是 1 张算。
 */
async function clearBatchSelectionIfAny(page: Page) {
  const batchBar = page.getByTestId('batch-toolbar');
  if (!(await batchBar.isVisible().catch(() => false))) return;
  const cancelBtn = page.getByRole('button', { name: '取消全选' });
  if ((await cancelBtn.count()) > 0) {
    await cancelBtn.first().click({ timeout: 3_000 }).catch(() => {});
    await page.waitForTimeout(200);
  }
}

/** 手动短轮询 data-bento-w（重试循环内用，避免 expect.poll 抛错打断重试） */
async function blockWidthAtMost(page: Page, block: Locator, maxW: number, timeoutMs: number) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const w = Number(await block.getAttribute('data-bento-w'));
    if (w <= maxW) return true;
    await page.waitForTimeout(200);
  }
  return false;
}

/**
 * 把单个区块缩为 6 列（拖 E 手柄半宽）。
 *
 * 实测抖动源：手柄坐标在布局未稳时读到的是旧位置，mouse.down 落到手柄外、
 * 空白容器上会拉出框选（3 张卡被选中、批量栏弹出），data-bento-w 纹丝不动
 * （1.2/2.3 曾因此在 15s 轮询里一直读到 12）。对策：先等稳定再拖，
 * 失败则清掉误触选区、重测手柄位置再拖，最多 5 次（round21 负载下
 * 3 次仍全落空）；五次都不成就按原口径报错。
 */
async function resizeBlockHalf(page: Page, block: Locator, other: Locator) {
  for (let attempt = 0; attempt < 5; attempt++) {
    await clearBatchSelectionIfAny(page);
    await waitForBlocksSettled(page, block, other);
    const box = (await block.boundingBox())!;
    if (attempt < 2) {
      await smoothDragByDelta(page, block.getByTestId('block-resize-e'), -(box.width * 0.5), 0);
    } else {
      // 真实鼠标拖在高负载下会被 RGL 漏接（round21/23 实证：5 次全落空）；
      // 合成 MouseEvent 序列走同一 mousedown→document mousemove→mouseup
      // 监听链，不依赖 CDP 输入节奏，作兜底拖法（断言口径不变）。
      await syntheticDragByDelta(page, block.getByTestId('block-resize-e'), -(box.width * 0.5), 0);
    }
    if (await blockWidthAtMost(page, block, 7, 3_000)) return;
  }
  await expect
    .poll(async () => Number(await block.getAttribute('data-bento-w')), { timeout: 15_000 })
    .toBeLessThanOrEqual(7);
}

/** 将前两块设为 6+6 左右并排（优先直接用右侧边缩放手柄 e，再拖块 B 抓手到块 A 右侧） */
async function arrangeFirstTwoSideBySide(page: Page) {
  const blockA = page.getByTestId('layout-block').nth(0);
  const blockB = page.getByTestId('layout-block').nth(1);
  await expect(blockA).toBeVisible({ timeout: 15_000 });
  await expect(blockB).toBeVisible({ timeout: 15_000 });

  const initialBoxA = (await blockA.boundingBox())!;

  // 1) 缩放区块 A 为 6 列，并等待 AutoHeightObserver (120ms debounce) 稳定后再定位区块 B
  await resizeBlockHalf(page, blockA, blockB);
  await page.waitForTimeout(350);
  await waitForBlocksSettled(page, blockA, blockB);

  // 2) 将区块 B 顶部滚到视口上方（避开右中侧边缘 tab 与底部工具栏），再缩放为 6 列
  await blockB.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior }));
  await page.waitForTimeout(200);
  await resizeBlockHalf(page, blockB, blockA);
  await page.waitForTimeout(350);
  await waitForBlocksSettled(page, blockA, blockB);

  const resizedBoxA = (await blockA.boundingBox())!;
  const resizedBoxB = (await blockB.boundingBox())!;
  expect(resizedBoxA.width).toBeLessThan(initialBoxA.width * 0.65);
  expect(resizedBoxB.width).toBeLessThan(initialBoxA.width * 0.65);

  if (Math.abs(resizedBoxA.y - resizedBoxB.y) > 20 || resizedBoxB.x <= resizedBoxA.x + 100) {
    await page.getByTestId('diy-btn-outline').click();
    await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'true');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
    await page.waitForTimeout(350);

    for (let attempt = 0; attempt < 2; attempt++) {
      const oBoxA = (await blockA.boundingBox())!;
      const oBoxB = (await blockB.boundingBox())!;
      if (Math.abs(oBoxA.y - oBoxB.y) <= 20 && oBoxB.x > oBoxA.x + 100) break;
      const handleB = blockB.getByTestId('block-drag-handle');
      const hBBox = (await handleB.boundingBox())!;
      const targetRightX = oBoxA.x + oBoxA.width + 100;
      const targetTopY = oBoxA.y + oBoxA.height / 2;

      await smoothDragByDelta(
        page,
        handleB,
        targetRightX - (hBBox.x + hBBox.width / 2),
        targetTopY - (hBBox.y + hBBox.height / 2),
        20
      );
      await page.waitForTimeout(250);
    }

    await page.getByTestId('diy-btn-outline').click();
    await expect(page.locator('[data-bento-canvas="rgl"]')).toHaveAttribute('data-bento-outline', 'false');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
    await page.waitForTimeout(450);
  }

  await waitForBlocksSettled(page, blockA, blockB);
  const finalA = (await blockA.boundingBox())!;
  const finalB = (await blockB.boundingBox())!;
  expect(Math.abs(finalA.y - finalB.y)).toBeLessThanOrEqual(20);
  expect(finalB.x).toBeGreaterThan(finalA.x + 100);

  // 计数口径归一化：折叠子分组只渲染窗口卡片，getCardIdsInBlock 读到的是渲染数
  // 不是真实成员数（1.2 曾因此 8→8、3.3 批量落位 8→8）；展开全部子分组后
  // 再放行，后续计数断言读到的才是真实成员数。只改 helper、不动任何断言。
  // 展开必须放在最后的滚回顶部之前：展开点击会把页面滚下去（实测 scrollY=537，
  // 块顶跑到视口上方 y=-308），若滚回顶部先执行，arrange 结束时 scrollY≠0，
  // 后续卡片拖拽起手点落在视口外、拖拽中触发 115px 自动滚动，2.3 因此失败。
  await expandAllSubgroups(page, blockA);
  await expandAllSubgroups(page, blockB);
  await waitForBlocksSettled(page, blockA, blockB);

  // 归一化滚动位置：第 2 步的 scrollIntoView 会把页面滚下去（实测 scrollY≈1181，
  // 两块随之跑到视口上方、boundingBox.y 为负）；后续用例若直接按视口坐标起手
  // （3.3 框选、2.3 卡片拖拽的 scrollIntoView），会落到画布外或触发整页滚动
  // （2.3 曾因此出现 |Δy|=2349 的跳变）。统一起手点：滚回顶部再放行。
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
  await page.waitForTimeout(200);
  await waitForBlocksSettled(page, blockA, blockB);
}

/** 在首跳前清理本地存储（用 sessionStorage 守卫，保证测试内 reload() 时持久化不被清空） */
async function armCleanStorageOnce(page: Page, clearLocalPacks = false) {
  await page.addInitScript(
    ({ k1, k2, k3, wipePacks }) => {
      if (!sessionStorage.getItem('__e2e_diy_layout_clean__')) {
        localStorage.removeItem(k1);
        localStorage.removeItem(k2);
        if (wipePacks) localStorage.removeItem(k3);
        sessionStorage.setItem('__e2e_diy_layout_clean__', '1');
      }
    },
    { k1: LAYOUT_STORAGE_KEY, k2: FEATURE_MASK_KEY, k3: LOCAL_PACKS_KEY, wipePacks: clearLocalPacks }
  );
}

// ============================================================================
// Phase 1：卡片自由排序、跨组精准落位、撤销重做、回收站与 UI 精修验证
// ============================================================================

test.describe('DIY 排版工坊 - Phase 1', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    // 诊断首页卡片信号接口的 403：浏览器 Trace 只能证明状态码和请求头，
    // 不能稳定保存压缩后的上游错误体。仅记录该只读接口的短错误体，不记录其他请求。
    page.on('response', async (response) => {
      if (!response.url().includes('/api/hub/sites/decision-batch') || response.status() < 400) return;
      const detail = await response.text().catch(() => '<response body unavailable>');
      console.error(
        `[DIY-E2E decision-batch] status=${response.status()} body=${detail.slice(0, 600)}`,
      );
    });
    if (!testInfo.project.name.includes('mobile')) {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expandLegacyCategories(page);
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
  });

  test('1.1 同分类内自由拖拽排序并持久化生效', async ({ page }) => {
    await enterDiyMode(page);

    const firstBlock = await richBlock(page);
    const initialOrder = await getCardIdsInBlock(firstBlock);
    expect(initialOrder.length).toBeGreaterThanOrEqual(3);

    const card0 = firstBlock.getByTestId('site-card').nth(0);
    const card2 = firstBlock.getByTestId('site-card').nth(2);

    // 拖前先把目标卡滚入视口：探针 probe-11trace-r1 实测 card2 盒 y=883..1008，
    // 落点 (296,946) 在 844 高视口外，拖中页面自动滚动幅度决定成败
    // （scrollY 32/37px → 拖拽无操作、77px → 成功），3 次取样 2 败。
    // 与 2-files R4 的 1.1-mobile 同根因同修法（该线修后连过 4 轮）。
    // 断言不动；smoothDragTo 随后重读 fresh 盒坐标。
    await card2.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);

    await smoothDragTo(page, card0, card2, {
      targetPosition: { xRatio: 0.8, yRatio: 0.5 },
    });

    const reordered = await getCardIdsInBlock(firstBlock);
    expect(reordered[0]).not.toBe(initialOrder[0]);
    expect(reordered.indexOf(initialOrder[0])).toBeGreaterThanOrEqual(2);

    await page.waitForTimeout(450);
    await reloadPage(page);
    await expect
      .poll(
        async () => {
          // 重载后卡片重新渐进揭示：轮询中把目标区块滚入视口再读序
          await (await richBlock(page)).scrollIntoViewIfNeeded().catch(() => {});
          return (await getCardIdsInBlock(await richBlock(page))).slice(0, 3);
        },
        { timeout: 60_000 },
      )
      .toEqual(reordered.slice(0, 3));
  });

  test('1.2 跨分类拖拽精准落位（数量变化 + 指定索引插入） @desktop-only', async ({ page }) => {
    test.setTimeout(150_000);
    await enterDiyMode(page);
    await arrangeFirstTwoSideBySide(page);

    const sourceBlock = page.getByTestId('layout-block').nth(0);
    const targetBlock = page.getByTestId('layout-block').nth(1);

    await expandAllSubgroups(page, sourceBlock);
    await expandAllSubgroups(page, targetBlock);
    await waitForBlocksSettled(page, sourceBlock, targetBlock);

    const srcBefore = await stableCardIds(page, sourceBlock);
    const dstBefore = await stableCardIds(page, targetBlock);
    const draggedSiteId = srcBefore[0];

    await smoothDragTo(
      page,
      sourceBlock.getByTestId('site-card').nth(0),
      targetBlock.getByTestId('site-card').nth(0),
      { targetPosition: { xRatio: 0.2, yRatio: 0.5 }, steps: 24 }
    );

    await expandAllSubgroups(page, sourceBlock);
    await expandAllSubgroups(page, targetBlock);
    await waitForBlocksSettled(page, sourceBlock, targetBlock);

    const srcAfter = await stableCardIds(page, sourceBlock);
    const dstAfter = await stableCardIds(page, targetBlock);

    expect(srcAfter.length).toBe(srcBefore.length - 1);
    expect(srcAfter).not.toContain(draggedSiteId);
    expect(dstAfter.length).toBe(dstBefore.length + 1);
    expect(dstAfter.indexOf(draggedSiteId)).toBeLessThanOrEqual(1);
  });

  test('1.3 快捷键 Undo / Redo 历史栈精确回滚与恢复', async ({ page }) => {
    await enterDiyMode(page);

    const block = await richBlock(page);
    await expandAllSubcategoriesInBlock(page, block);
    const before = await stableCardIds(page, block);

    await smoothDragTo(
      page,
      block.getByTestId('site-card').nth(0),
      block.getByTestId('site-card').nth(1),
      { targetPosition: { xRatio: 0.85, yRatio: 0.5 } }
    );

    const afterDrag = await stableCardIds(page, block);
    expect(afterDrag).not.toEqual(before);

    // 渐进渲染会在快照后继续补卡（2026-12-09 CI 分片 1/2 实证：
    // undo 后列表比 before 多 7 张尾卡）。Undo/Redo 的语义是恢复
    // 拖拽前后的相对序，断言按快照集合过滤后比对相对序，
    // 新渲染的卡不参与（其相对序由数据序决定，不受历史栈影响）。
    const relativeOrder = async (snapshot: string[]) => {
      const keep = new Set(snapshot);
      return (await getCardIdsInBlock(block)).filter((id) => keep.has(id));
    };
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect.poll(() => relativeOrder(before)).toEqual(before);

    await page.keyboard.press(`${MOD_KEY}+Shift+Z`);
    await expect.poll(() => relativeOrder(afterDrag)).toEqual(afterDrag);
  });

  test('1.4 悬停胶囊隐藏卡片至回收站并支持原位还原', async ({ page }, testInfo) => {
    await enterDiyMode(page);

    const block = await richBlock(page);
    const initialIds = await getCardIdsInBlock(block);
    const targetId = initialIds[0];

    const firstCard = block.getByTestId('site-card').nth(0);
    await firstCard.hover();
    const hideBtn = firstCard.getByTestId('card-action-hide');
    await expect(hideBtn).toBeVisible();
    await hideBtn.click();

    await expect.poll(() => getCardIdsInBlock(block)).not.toContain(targetId);

    // 窄屏（<768px）下 diy-btn-trash 按设计隐藏（hidden md:inline-flex），
    // 回收站入口收进「更多」菜单（home-diy-toolbar :861-867）；桌面仍点直出按钮。
    const trashBtn = page.getByTestId('diy-btn-trash');
    if (await trashBtn.isVisible().catch(() => false)) {
      await trashBtn.click();
    } else {
      await page.getByTestId('diy-toolbar-more').click();
      await page.getByRole('menuitem', { name: /^回收站/ }).click();
    }
    await page.getByTestId('trash-restore-btn').first().click();

    await expect.poll(() => getCardIdsInBlock(block)).toContain(targetId);
  });

  test('1.5 窄视口（390x844）底部工具栏零溢出 & 分类 Tag 无竖排折字', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expandLegacyCategories(page);
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 20_000 });
    await enterDiyMode(page);

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    expect(hasHorizontalOverflow).toBe(false);

    const doneBtn = page.getByTestId('diy-btn-done');
    await expect(doneBtn).toBeVisible();
    const doneBox = await doneBtn.boundingBox();
    expect(doneBox).not.toBeNull();
    expect(doneBox!.x).toBeGreaterThanOrEqual(0);
    expect(doneBox!.x + doneBox!.width).toBeLessThanOrEqual(390);

    const tags = page.getByTestId('category-tag');
    const tagCount = await tags.count();
    for (let i = 0; i < Math.min(tagCount, 10); i++) {
      const tag = tags.nth(i);
      if (await tag.isVisible()) {
        const box = await tag.boundingBox();
        const whiteSpace = await tag.evaluate((el) => getComputedStyle(el).whiteSpace);
        expect(whiteSpace).toBe('nowrap');
        expect(box!.height).toBeLessThan(36);
      }
    }
  });
});

// ============================================================================
// Phase 2：V1->V2 迁移、12 列自由缩放并排、双层拖拽隔离、大纲态与断点隔离
// ============================================================================

test.describe('DIY 排版工坊 - Phase 2', () => {
  test('2.1 V1 旧版布局数据自动无损迁移至 WorkspaceLayoutV2', async ({ page }) => {
    const mockV1Layout = {
      version: 1,
      categoryOrder: ['ai-tools', 'dev-resources'],
      hiddenSites: ['legacy-hidden-site-1'],
      customSiteOrders: {
        'ai-tools': ['site-b', 'site-a'],
      },
    };

    await page.addInitScript(
      ({ key, data }) => {
        localStorage.setItem(key, JSON.stringify(data));
      },
      { key: LAYOUT_STORAGE_KEY, data: mockV1Layout }
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });

    await expect
      .poll(
        async () =>
          page.evaluate((key) => {
            const raw = localStorage.getItem(key);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return parsed.workspaceLayoutV2 ?? parsed;
          }, LAYOUT_STORAGE_KEY),
        { timeout: 10_000 }
      )
      .toMatchObject({
        version: 2,
        gridConfig: { columns: 12 },
      });

    const migrated = await page.evaluate((key) => {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed.workspaceLayoutV2 ?? parsed;
    }, LAYOUT_STORAGE_KEY);

    expect(Array.isArray(migrated.breakpoints?.lg)).toBe(true);
    expect(Array.isArray(migrated.breakpoints?.md)).toBe(true);
    expect(Array.isArray(migrated.breakpoints?.sm)).toBe(true);
    expect(JSON.stringify(migrated)).toContain('legacy-hidden-site-1');
    expect(JSON.stringify(migrated)).toContain('site-b');
  });

  test('2.2 12 列自由缩放 + 左右并排摆放 + 刷新持久化 @desktop-only', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expandLegacyCategories(page);
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
    await enterDiyMode(page);

    await arrangeFirstTwoSideBySide(page);

    const blockA = page.getByTestId('layout-block').nth(0);
    const blockB = page.getByTestId('layout-block').nth(1);
    const boxA = (await blockA.boundingBox())!;
    const boxB = (await blockB.boundingBox())!;

    expect(Math.abs(boxA.y - boxB.y)).toBeLessThan(16);
    expect(boxB.x).toBeGreaterThanOrEqual(boxA.x + boxA.width - 4);

    await page.waitForTimeout(450);
    await reloadPage(page);
    await expect
      .poll(async () => page.getByTestId('layout-block').nth(0).getAttribute('data-bento-w'), {
        timeout: 10_000,
      })
      .toBe('6');
    const persistedA = (await page.getByTestId('layout-block').nth(0).boundingBox())!;
    const persistedB = (await page.getByTestId('layout-block').nth(1).boundingBox())!;
    expect(Math.abs(persistedA.y - persistedB.y)).toBeLessThan(16);
    expect(persistedB.x).toBeGreaterThanOrEqual(persistedA.x + persistedA.width - 4);
  });

  test('2.3 双层拖拽事件隔离：拖卡片不动区块，拖区块不乱卡片 @desktop-only', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expandLegacyCategories(page);
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
    await enterDiyMode(page);
    await arrangeFirstTwoSideBySide(page);

    const blockA = page.getByTestId('layout-block').nth(0);
    const blockB = page.getByTestId('layout-block').nth(1);
    const blockAId = await blockA.getAttribute('data-block-id');

    // 2349px 跳变定性：boundingBox 是视口相对坐标，页面滚动也会让 y 跳变；
    // 先记 scrollY，拖拽后 scrollY 不变而 y 跳才是 RGL 真把块移走了。
    const scrollBefore = await page.evaluate(() => window.scrollY);
    const blockABefore = (await blockA.boundingBox())!;
    const blockBBefore = (await blockB.boundingBox())!;

    await smoothDragTo(
      page,
      blockA.getByTestId('site-card').nth(0),
      blockB.getByTestId('site-card').nth(0),
      { steps: 20 }
    );

    await waitForBlocksSettled(page, blockA, blockB);
    const blockAAfterCardDrag = (await blockA.boundingBox())!;
    const blockBAfterCardDrag = (await blockB.boundingBox())!;
    expect(Math.abs(blockAAfterCardDrag.x - blockABefore.x)).toBeLessThan(4);
    expect(Math.abs(blockAAfterCardDrag.y - blockABefore.y)).toBeLessThan(4);
    expect(Math.abs(blockBAfterCardDrag.x - blockBBefore.x)).toBeLessThan(4);
    const scrollAfter = await page.evaluate(() => window.scrollY);
    expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThan(4);

    const cardsInABefore = await getCardIdsInBlock(blockA);
    const handleA = blockA.getByTestId('block-drag-handle');
    await smoothDragByDelta(page, handleA, blockABefore.width + 120, 0, 20);

    const movedBlockA = page.locator(`[data-testid="layout-block"][data-block-id="${blockAId}"]`);
    const cardsInAAfter = await getCardIdsInBlock(movedBlockA);
    expect(cardsInAAfter).toEqual(cardsInABefore);
  });

  test('2.4 大纲全景模式切换与拖动落位不跳变', async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expandLegacyCategories(page);
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
    await enterDiyMode(page);

    const firstBlock = page.getByTestId('layout-block').nth(0);
    const firstBlockId = await firstBlock.getAttribute('data-block-id');
    const expandedHeight = (await firstBlock.boundingBox())!.height;

    await page.getByTestId('diy-btn-outline').click();
    await expect
      .poll(async () => (await firstBlock.boundingBox())!.height)
      .toBeLessThan(Math.min(expandedHeight, 140));

    const handle0 = firstBlock.getByTestId('block-drag-handle');
    await smoothDragByDelta(page, handle0, 0, 140, 15);
    await page.getByTestId('diy-btn-outline').click();

    const movedBlock = page.locator(`[data-testid="layout-block"][data-block-id="${firstBlockId}"]`);
    await expect
      .poll(async () => (await movedBlock.boundingBox())!.height)
      .toBeGreaterThanOrEqual(expandedHeight * 0.8);
  });

  test('2.5 多断点独立记忆：窄屏自动单列，切回宽屏保留并排坐标 @desktop-only', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await armCleanStorageOnce(page);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expandLegacyCategories(page);
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
    await enterDiyMode(page);

    await arrangeFirstTwoSideBySide(page);

    const blockA = page.getByTestId('layout-block').nth(0);
    const blockB = page.getByTestId('layout-block').nth(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(async () => page.locator('[data-bento-canvas]').getAttribute('data-bento-bp'), {
        timeout: 8_000,
      })
      .toBe('sm');

    await waitForBlocksSettled(page, blockA, blockB);
    const mobileA = (await blockA.boundingBox())!;
    const mobileB = (await blockB.boundingBox())!;
    expect(mobileB.y).toBeGreaterThanOrEqual(mobileA.y + mobileA.height - 4);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect
      .poll(async () => page.locator('[data-bento-canvas]').getAttribute('data-bento-bp'), {
        timeout: 8_000,
      })
      .toBe('lg');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(250);

    await waitForBlocksSettled(page, blockA, blockB);
    const restoredA = (await blockA.boundingBox())!;
    const restoredB = (await blockB.boundingBox())!;
    expect(Math.abs(restoredA.y - restoredB.y)).toBeLessThan(16);
    expect(restoredB.x).toBeGreaterThanOrEqual(restoredA.x + restoredA.width - 4);
  });
});

// ============================================================================
// Phase 3 专属辅助函数
// ============================================================================

/**
 * 拖至目标卡片中心热区并持续悬停，触发合并文件夹意图
 */
async function dragAndHoverToMerge(
  page: Page,
  source: Locator,
  target: Locator,
  holdMs = 520
) {
  await source.scrollIntoViewIfNeeded();
  const srcBox = (await source.boundingBox())!;
  const dstBox = (await target.boundingBox())!;

  const startX = srcBox.x + srcBox.width / 2;
  const startY = srcBox.y + srcBox.height / 2;
  // 严格命中目标卡片中间 50% 热区
  const centerX = dstBox.x + dstBox.width * 0.5;
  const centerY = dstBox.y + dstBox.height * 0.5;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 10, startY + 2, { steps: 3 });
  await page.waitForTimeout(60);
  await page.mouse.move(centerX, centerY, { steps: 16 });
  // 持续悬停超过 400ms 阈值，等待合并意图态激活
  await page.waitForTimeout(holdMs);
  await expect(target).toHaveAttribute('data-merge-intent', 'true');
  await page.mouse.up();
  await page.waitForTimeout(220);
}

// ============================================================================
// Phase 3：Bento 异形卡、悬停合并文件夹、框选批量拖拽与插件包安全闭环
// ============================================================================

test.describe('DIY 排版工坊 - Phase 3', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    if (!testInfo.project.name.includes('mobile')) {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    await armCleanStorageOnce(page, true);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expandLegacyCategories(page);
    await expect(page.getByTestId('layout-block').first()).toBeVisible({ timeout: 25_000 });
  });

  test('3.1 Bento 2x1 / 2x2 变形、窄容器防溢出降级与持久化 @desktop-only', async ({ page }) => {
    await enterDiyMode(page);

    const block = await richBlock(page);
    const card0 = block.getByTestId('site-card').nth(0);
    const card1 = block.getByTestId('site-card').nth(1);
    const card0Id = (await card0.getAttribute('data-site-id'))!;

    const baseBox = (await card0.boundingBox())!;

    // 1) 通过 Hover 胶囊切换为 2x2 焦点卡
    await card0.hover();
    await card0.getByTestId('card-span-2x2').click();
    const card0Active = block.locator(`[data-testid="site-card"][data-site-id="${card0Id}"]`);
    await expect(card0Active).toHaveAttribute('data-span', '2x2');

    const bentoBox = (await card0Active.boundingBox())!;
    const siblingBox = (await card1.boundingBox())!;
    // 2x2 宽高均应明显大于普通 1x1 卡片
    expect(bentoBox.width).toBeGreaterThan(siblingBox.width * 1.6);
    expect(bentoBox.height).toBeGreaterThan(baseBox.height * 1.6);

    // 2) 拖拽异形卡调序并验证刷新持久化
    await smoothDragTo(page, card0Active, block.getByTestId('site-card').nth(2), {
      targetPosition: { xRatio: 0.85, yRatio: 0.5 },
    });
    await page.waitForTimeout(450);
    await reloadPage(page);
    const persistedCard = page
      .locator(`[data-testid="site-card"][data-site-id="${card0Id}"]`)
      .first();
    await expect(persistedCard).toHaveAttribute('data-span', '2x2', { timeout: 15_000 });

    // 3) 切换至窄视口（单列容器），验证 2x2 自动降级不撑破所属区块边框
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);

    const narrowBlockBox = (await page.getByTestId('layout-block').first().boundingBox())!;
    const narrowCardBox = (await persistedCard.boundingBox())!;
    expect(narrowCardBox.x + narrowCardBox.width).toBeLessThanOrEqual(
      narrowBlockBox.x + narrowBlockBox.width + 2
    );
  });

  test('3.2 450ms 中心悬停合并文件夹、重命名、移出自动解散与撤销', async ({ page }) => {
    await enterDiyMode(page);

    const block = await richBlock(page);
    const initialIds = await getCardIdsInBlock(block);
    const cardAId = initialIds[0];
    const cardBId = initialIds[1];

    // 1) 将卡片 A 拖到卡片 B 中心悬停 520ms 合并为微型文件夹
    await dragAndHoverToMerge(
      page,
      block.getByTestId('site-card').nth(0),
      block.getByTestId('site-card').nth(1),
      520
    );

    const folder = block.getByTestId('site-folder').first();
    await expect(folder).toBeVisible();

    // 2) 点击打开文件夹浮层，验证内部包含 A 与 B 并完成重命名
    await folder.click();
    const popover = page.getByTestId('folder-popover');
    await expect(popover).toBeVisible();
    await expect(
      popover.locator(`[data-testid="site-card"][data-site-id="${cardAId}"]`)
    ).toBeVisible();
    await expect(
      popover.locator(`[data-testid="site-card"][data-site-id="${cardBId}"]`)
    ).toBeVisible();

    const titleInput = popover.getByTestId('folder-title-input');
    await titleInput.fill('核心AI工具组');
    await titleInput.press('Enter');
    await expect(folder).toContainText('核心AI工具组');

    // 3) 将卡片 A 移出文件夹，剩余 1 张卡时文件夹应自动解散还原为普通卡片
    const innerCardA = popover.locator(
      `[data-testid="site-card"][data-site-id="${cardAId}"]`
    );
    await innerCardA.hover();
    await innerCardA.getByTestId('folder-item-eject').click();

    await expect(block.getByTestId('site-folder')).toHaveCount(0);
    await expect.poll(() => getCardIdsInBlock(block)).toEqual(
      expect.arrayContaining([cardAId, cardBId])
    );

    // 4) 单次 Undo 撤销「移出解散」，文件夹应完整恢复
    await page.keyboard.press(`${MOD_KEY}+z`);
    await expect(block.getByTestId('site-folder')).toHaveCount(1);
    await expect(block.getByTestId('site-folder').first()).toContainText('核心AI工具组');
  });

  test('3.3 画布框选、批量拖拽叠层徽章与单次原子撤销 @desktop-only', async ({ page }) => {
    await enterDiyMode(page);
    await arrangeFirstTwoSideBySide(page);

    const srcBlock = page.getByTestId('layout-block').nth(0);
    const dstBlock = page.getByTestId('layout-block').nth(1);

    // 先展开子分组再计数：与 1.2 同因，折叠窗口会让 DOM 计数漏卡
    // （协调者 layout 轮 3.3：目标组读到 8 而不是 10）。断言不动。
    await expandAllSubgroups(page, srcBlock);
    await expandAllSubgroups(page, dstBlock);
    await waitForBlocksSettled(page, srcBlock, dstBlock);
    const srcBefore = await stableCardIds(page, srcBlock);
    const dstBefore = await stableCardIds(page, dstBlock);
    expect(srcBefore.length).toBeGreaterThanOrEqual(4);

    // 1) Alt+拉框覆盖前 2+ 张卡片。
    // arrange 后页面停在深滚动位置（实测 scrollY≈7217），源区块在视口上方：
    // boundingBox 的 y 为负，mouse 按负坐标按下命中 HTML 根元素，框选层
    // root.contains 不成立、选框永不出现。区块比视口高，scrollIntoViewIfNeeded
    // 只滚到区块边缘、card0 仍在视口外；把 card0 本身滚到视口中央再取坐标。
    await srcBlock
      .getByTestId('site-card')
      .nth(0)
      .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior }));
    await page.waitForTimeout(250);
    // 无 Alt 时起点必须落在非交互空白处：区块头是区块拖拽抓手、卡片左上角
    // 有拖拽把手，满屏卡片的空隙起手极易误触拖拽（marquee 在拖拽层激活时
    // 直接放弃，marquee-box 永不出现）。产品为此支持 Alt+任意位置起手框选
    // （bento-marquee-overlay 注释），测试按此起手：card0 左上内侧按下。
    await waitForBlocksSettled(page, srcBlock, dstBlock);
    const card0Box = (await srcBlock.getByTestId('site-card').nth(0).boundingBox())!;
    const card1Box = (await srcBlock.getByTestId('site-card').nth(1).boundingBox())!;

    const marqueeStartX = card0Box.x + 10;
    const marqueeStartY = card0Box.y + 10;
    const marqueeEndX = card1Box.x + card1Box.width - 6;
    const marqueeEndY = card1Box.y + card1Box.height - 4;

    // 起手点紧贴首卡：无 Alt 时命中 site-card 会被框选守卫直接 return
    //（bento-marquee-overlay:171-172），故按住 Alt 起手（实现明文支持）。
    await page.keyboard.down('Alt');
    await page.mouse.move(marqueeStartX, marqueeStartY);
    await page.keyboard.down('Alt');
    await page.mouse.down();
    await page.mouse.move(marqueeEndX, marqueeEndY, { steps: 12 });
    // 校验框选过程中出现半透明选框
    await expect(page.getByTestId('marquee-box')).toBeVisible();
    await page.mouse.up();
    await page.keyboard.up('Alt');

    // 若因容器间隙差异未精确命中 >=2 张，则用 Mod+Click 补齐
    const initialSelectedCount = await srcBlock
      .locator('[data-testid="site-card"][data-selected="true"]')
      .count();
    if (initialSelectedCount < 2) {
      await srcBlock.getByTestId('site-card').nth(0).click({ modifiers: [MOD_KEY] });
      await srcBlock.getByTestId('site-card').nth(1).click({ modifiers: [MOD_KEY] });
    }

    const batchBar = page.getByTestId('batch-toolbar');
    await expect(batchBar).toBeVisible();
    const selectedIds = await srcBlock
      .locator('[data-testid="site-card"][data-selected="true"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-site-id')!));
    expect(selectedIds.length).toBeGreaterThanOrEqual(2);

    // 2) 拖动任意一张已选卡片至右侧目标分组，中途校验 DragOverlay 计数徽章
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
    await page.waitForTimeout(200);
    const dragAnchor = srcBlock
      .locator('[data-testid="site-card"][data-selected="true"]')
      .first();
    const targetCard = dstBlock.getByTestId('site-card').first();

    const anchorBox = (await dragAnchor.boundingBox())!;
    const dstBox = (await targetCard.boundingBox())!;

    await page.mouse.move(anchorBox.x + anchorBox.width / 2, anchorBox.y + anchorBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(anchorBox.x + anchorBox.width / 2 + 12, anchorBox.y + 10, { steps: 4 });
    await page.waitForTimeout(80);
    await expect(page.getByTestId('drag-overlay-badge')).toContainText(
      String(selectedIds.length)
    );

    await page.mouse.move(dstBox.x + dstBox.width * 0.25, dstBox.y + dstBox.height * 0.5, {
      steps: 20,
    });
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(250);

    // 校验所有选中项一次性移入目标分类且保持相对顺序
    await expandAllSubgroups(page, srcBlock);
    await expandAllSubgroups(page, dstBlock);
    await waitForBlocksSettled(page, srcBlock, dstBlock);
    const srcAfter = await stableCardIds(page, srcBlock);
    const dstAfter = await stableCardIds(page, dstBlock);
    expect(srcAfter.length).toBe(srcBefore.length - selectedIds.length);
    expect(dstAfter.length).toBe(dstBefore.length + selectedIds.length);
    for (const id of selectedIds) {
      expect(dstAfter).toContain(id);
    }

    // 3) 仅按一次 Cmd/Ctrl + Z，全部批量移动必须原子撤销（不可拆分多步）
    await page.keyboard.press(`${MOD_KEY}+z`);
    // 撤销后按展开态读数再比对（与上面两次计数同一口径）
    await expandAllSubgroups(page, srcBlock);
    await expandAllSubgroups(page, dstBlock);
    await waitForBlocksSettled(page, srcBlock, dstBlock);
    await expect.poll(() => getCardIdsInBlock(srcBlock)).toEqual(srcBefore);
    await expect.poll(() => getCardIdsInBlock(dstBlock)).toEqual(dstBefore);
  });

  test('3.4 插件包导出、XSS 恶意协议拦截、覆盖/追加双模式导入与本地市场联动 @desktop-only', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await enterDiyMode(page);

    const block = await richBlock(page);

    // 准备一个含 2x2 异形卡 + 微型文件夹的定制画布
    const firstCard = block.getByTestId('site-card').nth(0);
    await firstCard.hover();
    await firstCard.getByTestId('card-span-2x2').click();
    await dragAndHoverToMerge(
      page,
      block.getByTestId('site-card').nth(1),
      block.getByTestId('site-card').nth(2),
      520
    );

    // 1) 打开打包弹窗：保存至本地插件精选 + 导出 JSON 文件
    await openPackPanel(page);
    await page.getByTestId('pack-save-local-btn').click();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('pack-export-btn').click(),
    ]);
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();

    const exportedRaw = fs.readFileSync(downloadPath!, 'utf-8');
    const exportedPack = JSON.parse(exportedRaw);
    expect(exportedPack.packSchemaVersion).toBe(2);
    expect(exportedPack.meta?.stats?.folderCount).toBeGreaterThanOrEqual(1);
    expect(exportedPack.meta?.stats?.bentoCardCount).toBeGreaterThanOrEqual(1);

    // 2) XSS 安全红线验证：向插件包注入 javascript: 恶意链接，必须拦截拒绝导入
    const maliciousPack = structuredClone(exportedPack);
    maliciousPack.inlineCustomSites = {
      'evil-site': {
        title: 'XSS Probe',
        url: 'javascript:alert(document.cookie)',
      },
    };
    await page.getByTestId('pack-import-textarea').fill(JSON.stringify(maliciousPack), { timeout: 60_000 });
    await page.getByTestId('pack-import-overwrite').click();

    await expect(page.getByTestId('pack-import-error')).toBeVisible();
    const hasEvilHref = await page.locator('a[href^="javascript:"]').count();
    expect(hasEvilHref).toBe(0);

    // 3) 干净环境下验证「覆盖应用」完整复现异形卡与文件夹（保留本地插件库 Key）
    await page.evaluate((key) => localStorage.removeItem(key), LAYOUT_STORAGE_KEY);
    await reloadPage(page);
    await enterDiyMode(page);

    const blocksBeforeOverwrite = await page.getByTestId('layout-block').count();
    await openPackPanel(page);
    await page.getByTestId('pack-import-textarea').fill(exportedRaw, { timeout: 60_000 });
    await page.getByTestId('pack-import-overwrite').click();

    await expect(page.locator('[data-testid="site-card"][data-span="2x2"]')).toHaveCount(1);
    await expect(page.getByTestId('site-folder')).toHaveCount(1);

    // 4) 验证「追加合并」会重映射 ID 并增加区块数量，不破坏现有画布
    const countBeforeAppend = await page.getByTestId('layout-block').count();
    await page.getByTestId('diy-btn-pack').click();
    await page.getByTestId('pack-import-textarea').fill(exportedRaw, { timeout: 60_000 });
    await page.getByTestId('pack-import-append').click();

    await expect
      .poll(() => page.getByTestId('layout-block').count(), { timeout: 10_000 })
      .toBeGreaterThan(countBeforeAppend);
    expect(blocksBeforeOverwrite).toBeGreaterThan(0);

    // 5) 验证刚才保存的本地创作包已出现在「插件精选」市场列表中
    await page.getByTestId('diy-btn-done').click();
    await expect(page.getByTestId('plugin-market-item').first()).toBeVisible();
  });
});
