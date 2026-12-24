import { test, expect, type APIRequestContext, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { clickUntilVisible, loginViaAdmin } from './helpers';

/**
 * 插件批量更新快照闸 + 整批按快照回滚端到端（切片1，线183/223）。
 *
 * 【入库状态】线412 照线348 草案 + 线402 派单包入库，叠切片1
 * feat/plugin-batch-snapshot-1225 head
 * f12ec67a1ec200f15705a22e7d906e7465e97eca（main 898b606c）之上的
 * 新分支 feat/plugin-journey-spec-1225；本文件只触 e2e/，切片1 三文件
 * 未动。playwright.config testDir='./e2e' 自动收录，CI test-e2e
 * 八分片自动执行；禁止打 quarantine 标记——隔离用例不阻塞合并，
 * 打了等于旅程门作废。无 desktop-only/touch 标记，desktop-chrome +
 * desktop-chromium + mobile-narrow 三 project 各跑一遍（线402 口径）。
 * 本 spec 尚未实跑：线223 三跑均为 webServer 超时 / Turbopack stale
 * panic / OOM 环境失败、未触功能断言，旅程结论 INCONCLUSIVE 不变。
 * 首次实跑走 draft PR 触发 CI（线402：只推 feat 分支不触发 CI），
 * 失败按线348 分诊表判环境/功能，跑通前不得据本文件宣称
 * 已验证 / 可合并；retries 转绿记 INCONCLUSIVE（flake），不记通过。
 *
 * TODO-实测 5 处回填处置（线412 入库时点无法实测——不起本地重栈，
 * 以下均保留标注、待 CI 首跑逐处回填结论，不编造）：
 *   1. 卡片级作用域选择器：现用全局版本计数断言，strict 撞车时改
 *      ancestor 卡片定位（见版本断言处 TODO）；
 *   2. Storage.prototype 补丁命中：以内存降级横幅出现为证
 *      （见 addInitScript 处 TODO）；
 *   3. 截图 attach 在 CI artifact 可见性：首跑后核对 junit/
 *      playwright-report/test-results artifact（见 shot() 处 TODO）；
 *   4. 单用例 300s 预算：首跑按实际耗时校准（见 setTimeout 处 TODO）；
 *   5. route 正则与实发 URL 对齐：注入命中计数 ==1 断言兜底，
 *      命中 0 = 测试缺陷、不得记产品通过（见注入段注释）。
 *
 * 全序（承线223 ③探针设计，一条用例走完，状态机逐步断言）：
 *   管理员登录（beforeAll，导入/提交/审核身份）
 *   → 双 site-pack v1 导入 + UI 安装（甲/乙）
 *   → 作者提交 v2 + 管理员审核上架（双包）
 *   → 乙包停用
 *   → 乙包升级请求网络注入 500（必失败项）
 *   → 全部更新 (2)：回执「成功 1 失败 1」+ localStorage 快照含双包 v1
 *     + 甲 v2 / 乙 v1（乙仍停用）
 *   → 按快照回滚：甲回 v1、乙仍停用、快照清除、全部更新回到 (2)
 *   → 乙包 UI 卸载：计数 2→1、全部更新变 (1)
 *   → localStorage 写快照抛错：降级内存横幅明示
 *     → 再全部更新 (1) 甲升 v2 → 按快照回滚甲回 v1
 *
 * 语义对应（切片1，plugin-updates.ts / installed/page.tsx 实读）：
 *   - 写前快照闸：更新前整批 pre-state 落 localStorage
 *     （键 navhub:plugin-batch-update-snapshot），任一项失败不掀翻整批；
 *   - 回滚计划只含已升项（planBatchRollback）：乙未升天然跳过，
 *     回滚回执计数应为 1 不是 2——本用例核心断言；
 *   - 主存写抛错降级内存、persisted:false 横幅明示刷新后不可回滚，
 *     同会话内仍可回滚。
 * 未覆盖（勿误读为全覆盖）：已停用且升级成功的项回滚后再 disable
 * 钉住停用态、两层写都失败的停批文案、失败重试 preserveExistingSnapshot
 * ——三者由 plugin-batch-update.test.ts 单元守卫覆盖（28/28），
 * 本旅程不重复；尤其不要在本序中途点横幅「重试」：重试批只含乙、
 * 乙再失败时新横幅 succeeded=0 不再挂「按快照回滚」入口，
 * 会把回滚入口弄丢（installed/page.tsx handleUpdateAll 实读）。
 *
 * 脚手架口径（与 e2e/plugin-uninstall-rollback.spec.ts 同风格同 helper，
 * 不自创框架；sitePackManifest / clickInstallAndAwaitToast /
 * installSitePackViaUI / readInstalledCount 为同款复制——既有插件 spec
 * 均各自复制一份，入库时若抽 helpers.ts 须另行评估文件锁，不在本单）：
 *   - 空库起栈不播种（global-setup / e2e-web-server 重置独立 E2E 库，
 *     sites=0 是预期，造数全靠本用例导入）；
 *   - 管理员身份只用于导入 / 提交 v2 / 审核（adminRequest 独立 context，
 *     loginViaAdmin 表单登录，口令 env 注入不写死）；
 *     页面 page 保持匿名身份安装——已安装清单与快照都绑 page 的
 *     localStorage 身份，给 page 登录管理员会换身份、计数口径全变；
 *   - v2 提交须作者身份：导入者即作者，提交与审核都走 adminRequest
 *     （与 plugin-uninstall-rollback 版本演进用例同款排布；
 *     发布需管理员批准 review approve 后才上架 v2）；
 *   - 唯一 stamp 造数：重试（retries:1）换新 slug/新身份，
 *     旧包留在市场但不进新身份已安装清单，计数断言不受污染；
 *   - 甲/乙 stamp 必须不同（stampA/stampB）：sitePackManifest 用 stamp
 *     拼站点 URL 与分类名，同 stamp 双包会撞站点/分类。
 *
 * 选择器来源：installed/page.tsx 与 plugin-updates.ts 分支实读
 * （按钮 aria-label、横幅文案、回执文案、快照键名均逐字抄录）。
 * 标 TODO-实测 处为未实跑验证项，首跑失败先按分诊表判环境/功能，
 * 不许为跑绿放宽断言。
 */

/** 快照 localStorage 键（plugin-updates.ts BATCH_UPDATE_SNAPSHOT_KEY 实读）。 */
const SNAPSHOT_KEY = 'navhub:plugin-batch-update-snapshot';

function sitePackManifest(name: string, stamp: string, extraSite?: { url: string; title: string }) {
  return {
    manifestVersion: 1,
    kind: 'site-pack',
    name,
    description: 'Playwright 端到端测试自动生成的网址包（可安全清理）',
    version: '1.0.0',
    tags: ['e2e'],
    payload: {
      categories: [{ title: `E2E 分类 ${stamp}` }],
      sites: [
        {
          url: `https://e2e-${stamp}.example.com`,
          title: `E2E 示例站 ${stamp}`,
          category: `E2E 分类 ${stamp}`,
          tags: ['e2e'],
        },
        ...(extraSite
          ? [{ url: extraSite.url, title: extraSite.title, category: `E2E 分类 ${stamp}`, tags: ['e2e'] }]
          : []),
      ],
    },
  };
}

/** 点击「立即安装」并等待成功 toast（与 plugin-uninstall-rollback 同款，含 429 倒计时等待）。 */
async function clickInstallAndAwaitToast(page: Page, dialog: any, name: string) {
  const toast = page.getByText(`成功安装「${name}」！`);
  for (let attempt = 0; attempt < 6; attempt++) {
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.getByRole('button', { name: '立即安装' }).click().catch(() => {});
    }
    const seen = await expect(toast).toBeVisible({ timeout: 12_000 }).then(() => true).catch(() => false);
    if (seen) return;
    const rateText = await page
      .locator('text=/RATE_LIMITED|太频繁|稍后再试|retry in/')
      .first()
      .textContent()
      .catch(() => null);
    const waitS = rateText?.match(/(\d+)\s*(?:秒|seconds)/)?.[1];
    await page.waitForTimeout(waitS ? Number(waitS) * 1000 + 2000 : 2000);
  }
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole('button', { name: '立即安装' }).click().catch(() => {});
  }
  await expect(toast).toBeVisible({ timeout: 30_000 });
}

/** 详情页走 UI 安装指定插件，直至出现「已安装」态（同款复制）。 */
async function installSitePackViaUI(page: Page, name: string, slug: string) {
  await page.goto(`/marketplace/${slug}`);
  await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(name);
  const dialog = page.getByRole('dialog');
  await clickUntilVisible(
    page.getByRole('button', { name: '立即安装该插件' }),
    dialog.getByText(`确认安装「${name}」`),
  );
  await expect(dialog.getByText(`确认安装「${name}」`)).toBeVisible({ timeout: 15_000 });
  await clickInstallAndAwaitToast(page, dialog, name);
  await expect(page.getByRole('button', { name: /已安装/ })).toBeVisible();
}

/** 读已安装页「全部 (N)」计数；先等加载文案消失防首载假零（同款复制）。 */
async function readInstalledCount(page: Page): Promise<number> {
  await expect(page.getByText('正在加载已安装插件清单…')).toHaveCount(0, { timeout: 30_000 });
  const allTab = page.getByRole('button', { name: /全部 \(\d+\)/ });
  await expect(allTab).toBeVisible({ timeout: 30_000 });
  const text = (await allTab.textContent()) ?? '';
  const m = text.match(/全部 \((\d+)\)/);
  expect(m, `无法从「全部」标签解析计数：${text}`).not.toBeNull();
  return Number(m![1]);
}

/** 读 page localStorage 里的整批快照（无则 null）。形状承 BatchUpdateSnapshot。 */
async function readSnapshot(page: Page): Promise<{
  id: string;
  createdAt: number;
  items: Array<{ slug: string; installedVersion: string; disabled: boolean; kind: string }>;
} | null> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, SNAPSHOT_KEY);
}

/**
 * 截图点（线223 探针 4 张）：attach 进报告 + 落 outputPath，
 * CI 靠 artifact 取回、本机靠 test-results 目录。
 * TODO-实测：CI 分片 artifact 是否含 attach 截图（playwright-report
 * 应含；首跑后核对，缺失则改落盘路径并在执行单登记）。
 */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true }).catch(() => {});
  await testInfo.attach(name, { path, contentType: 'image/png' }).catch(() => {});
}

test.describe('插件市场：批量更新快照闸 + 整批按快照回滚端到端', () => {
  test.describe.configure({ retries: 1 });

  let adminRequest: APIRequestContext;
  let adminContext: BrowserContext | undefined;
  test.beforeAll(async ({ browser }, testInfo) => {
    adminContext = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
    await loginViaAdmin(await adminContext.newPage());
    adminRequest = adminContext.request;
  });
  test.afterAll(async () => {
    await adminContext?.close().catch(() => {});
  });

  test.beforeEach(async ({ page }) => {
    // 诊断通道（同款）：CI 失败时浏览器报错与失败 API 进任务日志。
    // 注意乙包注入 500 会在此打印一条 [API ERROR 500]，属预期注入、非故障。
    page.on('console', msg => console.log(`[BROWSER ${msg.type()}]`, msg.text()));
    page.on('pageerror', err => console.log(`[PAGE ERROR]`, err));
    page.on('response', async res => {
      if (!res.ok() && res.url().includes('/api/')) {
        let body = '';
        try { body = await res.text(); } catch {}
        console.log(`[API ERROR ${res.status()}] ${res.url()} => ${body.slice(0, 200)}`);
      }
    });
  });

  test('双包批量更新一成一败 → 快照含双包 v1 → 按快照回滚 → 卸载乙 → 内存降级再更新再回滚', async ({ page }, testInfo) => {
    // 全序步数多（双导入/双安装/双发版审核/两轮批量+回滚/卸载），
    // 预算高于单包版本演进用例的 180s。
    // TODO-实测：首跑按实际耗时校准，勿无据放大掩盖真挂起。
    test.setTimeout(300_000);
    const stamp = Date.now().toString(36);
    const stampA = `${stamp}a`;
    const stampB = `${stamp}b`;
    const nameA = `E2E 批量甲包 ${stamp}`;
    const nameB = `E2E 批量乙包 ${stamp}`;
    const slugA = `e2e-batch-a-${stamp}`;
    const slugB = `e2e-batch-b-${stamp}`;

    // localStorage 写快照抛错开关：init script 打 Storage.prototype 补丁，
    // 仅当 flag 置位且键为快照键时抛错，其余写入原样透传。
    // 必须在首次 goto 前注册；flag 在末段置位、同页内不导航故不丢失。
    // TODO-实测：补丁是否被页面 bundle 的 localStorage 调用命中
    // （页面传 window.localStorage、persist 内 storage.setItem，
    // 原型补丁理论命中；首跑以内存降级横幅出现为证）。
    await page.addInitScript((key) => {
      const orig = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k: string, v: string) {
        if (k === key && (window as any).__e2eFailSnapshotWrite) {
          throw new DOMException('e2e injected snapshot write failure', 'QuotaExceededError');
        }
        return orig.call(this, k, v);
      };
    }, SNAPSHOT_KEY);

    // —— 双 site-pack v1 导入（管理员）+ UI 安装（page 匿名身份）——
    for (const [name, slug, s] of [
      [nameA, slugA, stampA],
      [nameB, slugB, stampB],
    ] as const) {
      const imported = await adminRequest.post('/api/hub/plugins/import', {
        data: { manifest: sitePackManifest(name, s), slug },
      });
      expect(imported.ok(), `导入 ${slug} 失败 ${imported.status()}: ${await imported.text()}`).toBeTruthy();
    }
    await installSitePackViaUI(page, nameA, slugA);
    await installSitePackViaUI(page, nameB, slugB);

    // —— 作者提交 v2 + 管理员审核上架（双包；v2 各增 1 个独有站点）——
    for (const [name, slug, s] of [
      [nameA, slugA, stampA],
      [nameB, slugB, stampB],
    ] as const) {
      const v2 = {
        ...sitePackManifest(name, s, {
          url: `https://e2e-v2-${s}.example.com`,
          title: `E2E v2 站 ${s}`,
        }),
        version: '2.0.0',
      };
      const submitted = await adminRequest.post(`/api/hub/plugins/${slug}/versions`, {
        data: { manifest: v2, changelog: 'E2E 批量快照测试 v2：新增一个站点' },
      });
      expect(submitted.ok(), `提交 ${slug} v2 失败 ${submitted.status()}: ${await submitted.text()}`).toBeTruthy();
      const approved = await adminRequest.post(`/api/hub/plugins/${slug}/review`, {
        data: { action: 'approve' },
      });
      expect(approved.ok(), `审核 ${slug} v2 失败 ${approved.status()}: ${await approved.text()}`).toBeTruthy();
    }

    // —— 已安装页：双包在列、全部更新 (2)、尚无快照 ——
    await page.goto('/marketplace/installed');
    await expect(page.getByRole('heading', { name: '已安装插件管家' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(nameA, { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(nameB, { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    expect(await readInstalledCount(page)).toBe(2);
    await expect(page.getByRole('button', { name: '全部更新 (2)' })).toBeVisible({ timeout: 15_000 });
    expect(await readSnapshot(page)).toBeNull();

    // —— 乙包停用（停用不删数据、不降版本；仍计入可更新）——
    await clickUntilVisible(
      page.getByRole('button', { name: `停用插件 ${nameB}` }),
      page.getByRole('button', { name: `重新启用插件 ${nameB}` }),
    );
    await expect(page.getByText(`已停用「${nameB}」`)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: '全部更新 (2)' })).toBeVisible();

    // —— 乙包升级注入 500（必失败项）——
    // 浏览器实发 URL = /api/hub/plugins/<slug>/install
    // （navhub-api/core.ts BASE='/api/hub' + hubUrl 归一化实读；
    // installPlugin 走 sendJson POST，非 2xx 抛错进失败回执）。
    // 正则同时容 /api/plugins/ 形态防归一化口径漂移；命中计数断言
    // 保证注入真的打中（命中 0 且乙升级成功 = 注入失效、测试缺陷，
    // 不是产品通过——见分诊表）。
    let injectedHits = 0;
    const installBPattern = new RegExp(`/api/(hub/)?plugins/${slugB}/install(\\?.*)?$`);
    await page.route(installBPattern, async (route) => {
      injectedHits += 1;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'E2E_INJECTED', message: 'E2E 注入的升级失败' }),
      });
    });

    // —— 全部更新 (2)：甲成功、乙失败，整批不掀翻 ——
    // 本页已由停用点击证明水合完成，单点即可；不用 clickUntilVisible
    // 反复点已禁用按钮（更新中按钮文案变「正在更新 d/2」且 disabled）。
    await page.getByRole('button', { name: '全部更新 (2)' }).click();
    const receipt1 = `全部更新完成：成功 1 个，失败 1 个（「${nameB}」），失败的插件仍停留在旧版本。`;
    await expect(page.getByText(receipt1)).toBeVisible({ timeout: 60_000 });
    await page.unroute(installBPattern);
    expect(injectedHits, '乙包升级注入未命中：检查 route 正则与实发 URL').toBe(1);
    // 横幅双入口：失败重试 + 按快照回滚（本序只点回滚，理由见文件头）
    await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '按快照回滚' })).toBeVisible();
    await shot(page, testInfo, '01-batch-receipt-1ok-1fail');

    // 快照断言：双包 v1、乙 disabled:true、甲 disabled:false
    const snap1 = await readSnapshot(page);
    expect(snap1, '批量更新后 localStorage 应有整批快照').not.toBeNull();
    expect(snap1!.items).toHaveLength(2);
    const snapA = snap1!.items.find((i) => i.slug === slugA);
    const snapB = snap1!.items.find((i) => i.slug === slugB);
    expect(snapA).toMatchObject({ installedVersion: '1.0.0', disabled: false, kind: 'site-pack' });
    expect(snapB).toMatchObject({ installedVersion: '1.0.0', disabled: true, kind: 'site-pack' });

    // 版本断言：甲 v2、乙 v1（乙卡片另有「· 最新 v2.0.0」）；
    // 乙仍停用；乙仍可更新故全部更新变 (1)。
    // TODO-实测：卡片级作用域选择器（无 testid；现用全局计数断言，
    // 若首跑出现同文案多命中 strict 撞车，改 ancestor 卡片容器定位
    // 并回填本注释，不许删断言）。
    await expect(page.getByText(/已安装 v2\.0\.0/)).toHaveCount(1);
    await expect(page.getByText(/已安装 v1\.0\.0/)).toHaveCount(1);
    await expect(page.getByRole('button', { name: `重新启用插件 ${nameB}` })).toBeVisible();
    await expect(page.getByRole('button', { name: '全部更新 (1)' })).toBeVisible({ timeout: 15_000 });
    expect(await readInstalledCount(page)).toBe(2);

    // —— 按快照回滚：只回已升的甲（计数 1 不是 2），乙不动仍停用 ——
    await page.getByRole('button', { name: '按快照回滚' }).click();
    await expect(page.getByText('已按快照回滚 1 个插件至批量更新前版本')).toBeVisible({ timeout: 60_000 });
    await shot(page, testInfo, '02-after-snapshot-rollback');
    expect(await readSnapshot(page), '回滚全部成功后快照应清除').toBeNull();
    await expect(page.getByText(/已安装 v2\.0\.0/)).toHaveCount(0);
    await expect(page.getByText(/已安装 v1\.0\.0/)).toHaveCount(2);
    await expect(page.getByRole('button', { name: `重新启用插件 ${nameB}` })).toBeVisible();
    // 双包都回到 v1 且 v2 在架：全部更新回到 (2)
    await expect(page.getByRole('button', { name: '全部更新 (2)' })).toBeVisible({ timeout: 15_000 });
    expect(await readInstalledCount(page)).toBe(2);

    // —— 乙包 UI 卸载（已安装页确认弹窗，同款两段点按）——
    const confirmDialog = page.getByRole('dialog');
    await clickUntilVisible(
      page.getByRole('button', { name: `卸载插件 ${nameB}` }),
      confirmDialog.getByText(`确定要卸载「${nameB}」吗？`),
    );
    await clickUntilVisible(
      confirmDialog.getByRole('button', { name: '卸载', exact: true }),
      page.getByText(`已成功卸载插件「${nameB}」，关联站点与分类已同步清理`),
    );
    await expect(
      page.getByText(`已成功卸载插件「${nameB}」，关联站点与分类已同步清理`),
    ).toBeVisible({ timeout: 15_000 });
    await shot(page, testInfo, '03-after-uninstall-b');
    expect(await readInstalledCount(page)).toBe(1);
    await expect(page.getByText(nameB, { exact: true })).not.toBeVisible();
    // 只剩甲 v1 可更新
    await expect(page.getByRole('button', { name: '全部更新 (1)' })).toBeVisible({ timeout: 15_000 });

    // —— localStorage 写快照抛错 → 降级内存横幅明示 → 再更新 → 再回滚 ——
    await page.evaluate(() => {
      (window as any).__e2eFailSnapshotWrite = true;
    });
    await page.getByRole('button', { name: '全部更新 (1)' }).click();
    const receipt2 =
      '全部更新完成：1 个插件已升至最新版本。（回滚快照仅保存在本次会话内存中，刷新页面后不可回滚）';
    await expect(page.getByText(receipt2)).toBeVisible({ timeout: 60_000 });
    await shot(page, testInfo, '04-memory-degrade-receipt');
    // 主存确未落盘（抛错被降级吸收，不是静默写成功）
    expect(await readSnapshot(page), '内存降级时 localStorage 不应有快照').toBeNull();
    await expect(page.getByText(/已安装 v2\.0\.0/)).toHaveCount(1);
    // 同会话内存快照仍可回滚
    await expect(page.getByRole('button', { name: '按快照回滚' })).toBeVisible();
    await page.getByRole('button', { name: '按快照回滚' }).click();
    await expect(page.getByText('已按快照回滚 1 个插件至批量更新前版本')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/已安装 v2\.0\.0/)).toHaveCount(0);
    await expect(page.getByText(/已安装 v1\.0\.0/)).toHaveCount(1);
    await expect(page.getByRole('button', { name: '全部更新 (1)' })).toBeVisible({ timeout: 15_000 });
    expect(await readSnapshot(page)).toBeNull();
    expect(await readInstalledCount(page)).toBe(1);
    await page.evaluate(() => {
      (window as any).__e2eFailSnapshotWrite = false;
    });
  });
});
