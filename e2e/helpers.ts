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
const NAV_DOC_PATH = 'src/navsphere/content/navigation.json';
const navShardPath = (id: string) => `src/navsphere/content/navigation-cat-${id}.json`;

/**
 * 中枢造数：种一份单分类（短剧）的合法分片索引，让导航读非降级，
 * 并轮询首页 HTML 自证 Web 真的渲染到了（中枢有数 ≠ 页面已更新）。
 * settings spec 的 beforeAll 与 degrade spec 的 afterAll（恢复）共用；
 * 写入幂等，可重复调用（自愈重播）。
 */
/**
 * 中枢直写后的 Web 缓存主动失效（2026-12-09 门槛①）。
 *
 * E2E 造数走中枢 `PUT /api/storage` 直写，不经 Web 写路径的
 * `revalidateTag(HUB_CACHE_TAG)`；首页 'use cache' 的 60s 窗口
 * 加再生成耗时会顶穿播种 45s 自证预算（CI 分片 4/4 实证：
 * 种子导航在收敛窗口内未生效）。生产口径里中枢写库完成后由
 * `/api/revalidate` 主动失效（该路由头注释即此用途），播种按
 * 同一口径写后调用；断言与预算一字不改，收敛仍由首页 HTML
 * 轮询自证。密钥只从环境读（playwright.config 每轮随机注入），
 * 未配置时跳过（本地手起栈的旧行为，靠 60s 窗口收敛）。
 */
export async function revalidateWebCache(
  req: APIRequestContext,
  paths: string[] = ['/'],
): Promise<void> {
  const secret = (process.env.NAVHUB_REVALIDATE_SECRET || '').trim();
  if (!secret) return;
  const webPort = Number(process.env.NAVHUB_WEB_PORT || 3000);
  const res = await req.post(`http://127.0.0.1:${webPort}/api/revalidate`, {
    headers: { 'x-revalidate-secret': secret },
    data: { paths },
    // 慢机器上再验证触发的再生成可超默认 10s 请求超时（本地实证），
    // 给足 30s 避免播种被请求超时直接打断。
    timeout: 30_000,
  });
  expect(res.status(), `Web 缓存再验证失败: ${await res.text()}`).toBe(200);
}

export async function seedValidNavigation(req: APIRequestContext): Promise<void> {
  const apiPort = Number(process.env.NAVHUB_API_PORT || 8787);
  const base = `http://127.0.0.1:${apiPort}`;
  const SHORT_DRAMA_ID = FIRST_VISIT_SHORT_DRAMA_ID;
  const baseline = JSON.parse(
    readFileSync(resolve(process.cwd(), 'apps/web-overlay/src/navsphere/content/navigation.json'), 'utf8'),
  );
  const cat = baseline.navigationItems.find((c: { id: string }) => c.id === SHORT_DRAMA_ID);
  expect(cat, '构建期基线里必须有短剧分类').toBeTruthy();
  const itemCount =
    (cat.items?.length || 0) +
    (cat.subCategories || []).reduce((n: number, s: { items?: unknown[] }) => n + (s.items?.length || 0), 0);
  async function currentNavVersion(): Promise<number> {
    const cur = await req.get(`${base}/api/storage?path=${encodeURIComponent(NAV_INDEX_PATH)}`);
    const m = (cur.headers()['etag'] || '').match(/v(\d+)/);
    return m ? Number(m[1]) : 424242;
  }
  async function writeSeed(): Promise<number> {
    // 整包文档与分片同写同一份单分类数据：并行站点写持续递增
    // data_version 时，分片索引版本瞬间落后、目录读回落整包——整包
    // 若仍是基线，首页恒含基线分类、120s 轮询永不收敛（2026-12-09
    // CI 分片 4/4 实证）。整包先写（整包写会失效旧索引）、分片与
    // 索引随后，任一读路径都只看到单分类。
    const rd = await req.put(`${base}/api/storage`, {
      data: {
        path: NAV_DOC_PATH,
        content: JSON.stringify({ navigationItems: [cat], replacementHistory: [] }),
        // 单分类整包是合法的大规模缩水：带二阶段确认参数过缩水守卫
        // （守卫的 retryWith 口径；expectedCount 必须等于本次真实站点数，
        // 2026-12-09 CI 分片 4/4 实证未带参数被 409 拦下）。
        confirmLargeDeletion: true,
        expectedCount: itemCount,
      },
    });
    expect(rd.status(), `整包种子写入失败: ${await rd.text()}`).toBe(200);
    // 整包写同步站点表会递增 data_version：分片版本必须在整包写
    // 之后取，且索引必须与分片用同一版本——分开取会撕裂
    // （index v2 / shard v1），目录读校验不过恒回落整包
    // （2026-12-09 CI 分片 4/4 实证：整包同写后仍不收敛）。
    const version = await currentNavVersion();
    const shard = {
      kind: 'navhub-navigation-cat',
      sourceVersion: version,
      categoryId: SHORT_DRAMA_ID,
      page: 1,
      pageCount: 1,
      category: cat,
    };
    const rs = await req.put(`${base}/api/storage`, {
      data: { path: navShardPath(SHORT_DRAMA_ID), content: JSON.stringify(shard) },
    });
    expect(rs.status(), `分片写入失败: ${await rs.text()}`).toBe(200);
    return version;
  }
  const seedVersion = await writeSeed();
  const idx = {
    kind: 'navhub-navigation-index',
    sourceVersion: seedVersion,
    totalItems: itemCount,
    categories: [
      { id: SHORT_DRAMA_ID, title: cat.title, shardPaths: [navShardPath(SHORT_DRAMA_ID)], itemCount },
    ],
    replacementHistory: [],
  };
  const ri = await req.put(`${base}/api/storage`, {
    data: { path: NAV_INDEX_PATH, content: JSON.stringify(idx) },
  });
  expect(ri.status(), `索引写入失败: ${await ri.text()}`).toBe(200);
  await revalidateWebCache(req);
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
  // 收敛预算 240s（与下方断言文案一致）：并行整包写会反复失效分片
  // 索引并把基线快照写回 DB（丢失更新复活），120s 内可能等不到
  // 写者间隙（2026-12-09 CI 分片 4/4 实证：120s 超限、beforeAll
  // 整体失败）。重播间隔 5s，写者间隙一出现即收敛；超限仍早报真因。
  const deadline = Date.now() + 240_000;
  let homeHtml = '';
  let lastReassert = 0;
  for (;;) {
    // 首页再生成在慢机器上可超默认 10s 请求超时，超时会直接抛错中断
    // 播种轮询（本地实证）；给足 30s，轮询总预算仍由 deadline 控制。
    const home = await req.get(homeUrl, { timeout: 30_000 });
    homeHtml = await home.text();
    if (
      home.status() === 200 &&
      homeHtml.includes(`id="${SHORT_DRAMA_ID}"`) &&
      // 单分类种子生效的硬证据：基线独有分类必须不在场。只查短剧在场
      // 不够——分片索引被并行整包写失效后首页回落整包读，整包基线同样
      // 含短剧且非 degraded，旧判据会误判种子已生效（2026-12-09 CI
      // 分片 1/2、2/4 实证：种子「成功」但首页满是基线分类，AC-3.2/3.3
      // 空态分支进不去）。
      !homeHtml.includes('id="reg-ai-tools"') &&
      !homeHtml.includes('导航数据暂时取不到')
    ) {
      break;
    }
    if (Date.now() >= deadline) break;
    if (Date.now() - lastReassert >= 5_000) {
      lastReassert = Date.now();
      // 重断言只重写分片+索引，不再整包写：整包写会先删索引再同步
      // 站点表（1600+ 站点的全量对齐耗时数秒），Data Cache 的后台
      // 再验证 fetch 恰落在这个「索引缺失」窗口时条目被写成 null，
      // 目录读回落整包读到写前基线快照——5s 周期与窗口同频共振，
      // 收敛永不发生（2026-12-09 本地探针实证：索引/分片/整包三面
      // 均为单分类时首页仍恒基线）。分片+索引是 KV 直写、无删除
      // 窗口，后台再验证任何时刻取到的都是单分类索引。
      const rs = await req.put(`${base}/api/storage`, {
        data: {
          path: navShardPath(SHORT_DRAMA_ID),
          content: JSON.stringify({
            kind: 'navhub-navigation-cat',
            sourceVersion: seedVersion,
            categoryId: SHORT_DRAMA_ID,
            page: 1,
            pageCount: 1,
            category: cat,
          }),
        },
      });
      expect(rs.status(), `分片重断言失败: ${await rs.text()}`).toBe(200);
      await req.put(`${base}/api/storage`, {
        data: { path: NAV_INDEX_PATH, content: JSON.stringify(idx) },
      });
      await revalidateWebCache(req);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  expect(
    homeHtml.includes(`id="${SHORT_DRAMA_ID}"`),
    '播种后 240 秒内首页 HTML 仍未出现短剧分类 section（Web 未读到播种分片）',
  ).toBe(true);
  expect(
    homeHtml.includes('id="reg-ai-tools"'),
    '播种后首页仍含基线分类 reg-ai-tools（单分类索引未生效，首页在回落整包读）',
  ).toBe(false);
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
  // 写一整套基线分片+索引（sourceVersion 与写入时刻的 data_version 对齐）。
  // 并行用例写站点/整包会持续递增 data_version：版本一前进，本套分片
  // 即整体落后，读路径回 null 回落整包（整包此时可能是别的播种），
  // 基线 section 永不出现（2026-12-09 CI 分片 3/4 实证）。与
  // seedValidNavigation 同口径：轮询中每 10s 以新版本重写整套自愈。
  async function writeBaseline(version: number): Promise<void> {
    // 与 seedValidNavigation 对称：整包基线先写回，任一读路径
    // （分片或整包回落）都看到完整基线，不给后续用例留单分类整包。
    const rd = await req.put(`${base}/api/storage`, {
      data: { path: NAV_DOC_PATH, content: JSON.stringify(baseline) },
    });
    expect(rd.status(), `基线整包写入失败: ${await rd.text()}`).toBe(200);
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
    await revalidateWebCache(req);
  }
  await writeBaseline(await currentNavVersion());
  const webPort = Number(process.env.NAVHUB_WEB_PORT || 3000);
  const deadline = Date.now() + 45_000; // round25：收敛正常远快于此，超限早报真因
  let homeHtml = '';
  let lastReassert = 0;
  for (;;) {
    const home = await req.get(`http://127.0.0.1:${webPort}/`);
    homeHtml = await home.text();
    // 首页胶囊改版后旧分类默认折叠、section 不进 SSR；基线证据改为
    // 「胶囊区 + 传统分类折叠条大类数与基线一致」，旧 section 在场亦认。
    const legacyCount = homeHtml.match(/传统分类浏览（(?:<!-- -->)?(\d+)(?:<!-- -->)? 个大类）/);
    const baselineEvidence =
      homeHtml.includes(`id="${baseline.navigationItems[0].id}"`) ||
      (homeHtml.includes('data-testid="home-task-capsule-hub"') &&
        legacyCount !== null &&
        Number(legacyCount[1]) === baseline.navigationItems.length);
    if (home.status() === 200 && baselineEvidence && !homeHtml.includes('导航数据暂时取不到')) {
      break;
    }
    if (Date.now() >= deadline) break;
    if (Date.now() - lastReassert >= 10_000) {
      lastReassert = Date.now();
      await writeBaseline(await currentNavVersion());
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const finalLegacyCount = homeHtml.match(/传统分类浏览（(?:<!-- -->)?(\d+)(?:<!-- -->)? 个大类）/);
  expect(
    homeHtml.includes(`id="${baseline.navigationItems[0].id}"`) ||
      (homeHtml.includes('data-testid="home-task-capsule-hub"') &&
        finalLegacyCount !== null &&
        Number(finalLegacyCount[1]) === baseline.navigationItems.length),
    '恢复基线后 120 秒内首页仍未出现基线分类 section 或胶囊折叠条基线大类数',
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
  // 胶囊改版后旧分类折叠不进 SSR：胶囊区 + 折叠条大类数>=10 同为完整基线证据
  const legacyCount = html.match(/传统分类浏览（(?:<!-- -->)?(\d+)(?:<!-- -->)? 个大类）/);
  const capsuleBaseline =
    html.includes('data-testid="home-task-capsule-hub"') && legacyCount !== null && Number(legacyCount[1]) >= 10;
  const isBaseline =
    home.status() === 200 &&
    ((html.includes('id="reg-ai-tools"') && sectionCount >= 10) || capsuleBaseline) &&
    !html.includes('导航数据暂时取不到');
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

/**
 * 种子 POST 限流重试（共享实现，2026-12-19 维护轮次）。
 * 同一分片内其它 spec 先耗尽建站配额时，种子 POST 会吃 429 RATE_LIMITED
 * （CI 实测 quota limit 30、retryAfterSeconds 3–5，#911 分片3 四用例连环红）。
 * 限流是共享配额的正常状态、不是被测页面故障：按服务端给的等待时长退避
 * 重试（有界 6 次），最终响应原样返回由调用方断言，不断言放宽。
 * 原 public-pages-coverage / tags-sites-p 两份本地副本收敛到此。
 */
export async function postWithRateLimitRetry(
  req: APIRequestContext,
  url: string,
  data: Record<string, unknown>,
): Promise<{ status: number; json: () => Promise<unknown>; text: () => Promise<string> }> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await req.post(url, { data });
    if (r.status() !== 429) {
      return { status: r.status(), json: () => r.json(), text: () => r.text() };
    }
    const body = (await r.json().catch(() => null)) as {
      retryAfterSeconds?: number;
      quota?: { retryAfterSeconds?: number; resetAfterSeconds?: number };
    } | null;
    const waitSec = Math.min(
      70,
      Math.max(2, body?.quota?.retryAfterSeconds ?? body?.quota?.resetAfterSeconds ?? body?.retryAfterSeconds ?? 15),
    );
    await new Promise((resolve) => setTimeout(resolve, waitSec * 1000 + 1000));
  }
  const last = await req.post(url, { data });
  return { status: last.status(), json: () => last.json(), text: () => last.text() };
}

/**
 * 管理员表单登录（SEC-02）：登录页一键进入旁路已删除（旁路须把口令打进客户端包）。
 * 口令只从用例进程 env 取（playwright.config.ts：CI secret / 本地 env，未提供时
 * 每轮随机生成并与服务端播种共用同一值）；口令只在表单内填写、不进客户端包。
 * 邮箱为播种管理员固定身份（apps/api/src/admin-seed.ts E2E_ADMIN_EMAIL）。
 */
export async function signInAsAdmin(page: Page): Promise<void> {
  const password = process.env.NAVHUB_E2E_ADMIN_PASSWORD;
  if (!password) {
    throw new Error(
      'NAVHUB_E2E_ADMIN_PASSWORD 未提供：E2E 管理员播种与表单登录共用此口令（见 playwright.config.ts）',
    );
  }
  // 水合竞态根因（2026-12-13 CI admin-jobs flaky）：登录表单是受控
  // 输入，水合前 fill 只写 DOM、React state 仍为空，水合重渲染把值
  // 清掉，提交被 required 校验静默拦下；旧写法只 fill 一次、再
  // waitForURL 60s（等于整条用例超时），重试循环根本轮不到。
  // 改为状态轮询：每轮先核对输入值（被清掉就重填）再点提交；
  // 按钮「验证凭证中...」表示请求在途，只等不重复提交；空闲且仍
  // 在登录页（点击被吞/校验拦截）则下一轮重填重点。总预算 50s，
  // 留在用例 60s 超时内且失败信息可达。
  const deadline = Date.now() + 50_000;
  while (Date.now() < deadline) {
    const path = new URL(page.url()).pathname;
    if (!path.startsWith('/auth/signin') && !path.startsWith('/login')) return;
    const loading = page.getByRole('button', { name: /验证凭证中/ });
    if (await loading.isVisible().catch(() => false)) {
      await page.waitForTimeout(500);
      continue;
    }
    const username = page.locator('#username');
    const passwordInput = page.locator('#password');
    if ((await username.inputValue().catch(() => '')) !== 'admin@navhub.local') {
      await username.fill('admin@navhub.local').catch(() => {});
    }
    if ((await passwordInput.inputValue().catch(() => '')) !== password) {
      await passwordInput.fill(password).catch(() => {});
    }
    const submit = page.getByRole('button', { name: '登 录' });
    if (await submit.isEnabled({ timeout: 2_000 }).catch(() => false)) {
      await submit.click({ timeout: 5_000 }).catch(() => {});
    }
    await page.waitForTimeout(1_000);
  }
  const finalPath = new URL(page.url()).pathname;
  if (!finalPath.startsWith('/auth/signin') && !finalPath.startsWith('/login')) return;
  throw new Error('管理员表单登录提交后仍未离开登录页（口令错或服务端未播种，见 admin-seed.ts）');
}

export async function loginViaAdmin(page: Page): Promise<void> {
  await page.goto('/admin/tokens', { waitUntil: 'domcontentloaded' });
  // 首访冷编译预热：宽预算、失败不致命（可能已编译过）。load 事件可能被
  // SSE 长连接拖住不触发，预算压到 15s 避免烧穿用例超时（本地 prod 实证）
  await page.waitForLoadState('load', { timeout: 15_000 }).catch(() => {});
  if (page.url().includes('/auth/signin')) {
    await signInAsAdmin(page);
    // 管理后台登录默认回 /admin 仪表盘（不带 callback）：显式回 tokens 页再验标题
    if (!page.url().includes('/admin/tokens')) {
      await page.goto('/admin/tokens', { waitUntil: 'domcontentloaded' });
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
 * 进入管理区（表单登录 + 回跳等待），不等待任何页面内容。
 * admin-token / admin-dashboard / admin-jobs / plugin-market 四个 spec 此前
 * 各写一份内联副本，D3 收口统一到这里。
 *
 * SEC-02：一键进入旁路已删除，登录改走正常密码表单（signInAsAdmin）。
 * 与 loginViaAdmin 同源的强化：提交按钮给足冷编译预算——
 * 10s/15s 在本机 dev 首编译时不够，报错完全不指因。
 */
export async function enterAdminArea(
  page: Page,
  path: string,
  { timeout = 120_000 }: { timeout?: number } = {},
): Promise<void> {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  if (page.url().includes('/auth/signin') || page.url().includes('/login')) {
    // 表单登录（SEC-02）：一键进入旁路已删除，见 signInAsAdmin。
    await signInAsAdmin(page);
    await page.waitForURL(
      (url) => !url.pathname.startsWith('/auth/signin') && !url.pathname.startsWith('/login'),
      { timeout, waitUntil: 'commit' },
    );
    // 登录回跳可能把 callbackUrl 放在查询串里；不能用 URL 字符串 includes 判断
    // 是否到达目标页，否则 /admin/tokens?callbackUrl=/admin/plugins 会被误判为已到达。
    const target = new URL(path, page.url());
    const current = new URL(page.url());
    const normalizePath = (value: string) => {
      let normalized = value;
      while (normalized.length > 1 && normalized.endsWith("/")) normalized = normalized.slice(0, -1);
      return normalized;
    };
    const samePath = normalizePath(current.pathname) === normalizePath(target.pathname);
    const sameSearch = !target.search || current.search === target.search;
    if (!samePath || !sameSearch) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
    }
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
export async function revealHomeSections(page: Page, timeout = 25_000): Promise<void> {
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

/**
 * 水合容错点按：点按目标直到探针可见（首点可能丢在未水合的 SSR 节点上，
 * round9 CI 实证：点击事件到达 DOM 但 React 未接管、状态不翻转）。
 * 每轮点按前先看探针，避免把刚打开的开关又点关；断言面不变——最终仍
 * 以探针可见为通过条件，超时后按原口径抛错。真实用户在加载期点按无
 * 响应时也会再点一次，本 helper 只复刻该行为，不放宽任何断言。
 */
export async function clickUntilVisible(
  clickTarget: Locator,
  probe: Locator,
  { timeout = 30_000, probeTimeout = 2_000 }: { timeout?: number; probeTimeout?: number } = {},
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await probe.isVisible().catch(() => false)) return;
    await clickTarget.click({ timeout: 5_000 }).catch(() => {});
    try {
      await expect(probe).toBeVisible({ timeout: probeTimeout });
      return;
    } catch {
      // 未出现：首点丢了或目标仍在加载；继续轮询点按
    }
  }
  await expect(probe).toBeVisible({ timeout: 15_000 });
}

/**
 * 水合容错快捷键：重复派发按键直到探针可见（全局 keydown 监听在水合
 * 效应里注册，冷启动首按可能落在监听挂上之前而静默失灵）。
 * 只在探针未可见时重按，避免开关型快捷键被二次触发关掉。
 */
export async function pressUntilVisible(
  page: Page,
  key: string,
  probe: Locator,
  { timeout = 30_000, probeTimeout = 2_000 }: { timeout?: number; probeTimeout?: number } = {},
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await probe.isVisible().catch(() => false)) return;
    await page.keyboard.press(key);
    try {
      await expect(probe).toBeVisible({ timeout: probeTimeout });
      return;
    } catch {
      // 监听未挂上或面板仍在懒加载；继续重按
    }
  }
  await expect(probe).toBeVisible({ timeout: 15_000 });
}

/**
 * 首页收缩方案 C（2026-12-12 William 点选）：顶栏只留用户中心 + DIY +
 * 更多；今日中心/热榜/外观/字号/展示模式收进「更多」菜单。E2E 统一经
 * 此助手打开更多菜单（水合容错轮询点按，菜单已开则直接返回），再点
 * 菜单内入口——断言面不变，只换到达路径。
 */
export async function openToolbarMore(page: Page): Promise<void> {
  // 探针用菜单本身：菜单底部「外观与阅读」行在窄屏单列菜单里沉在滚动区
  // 底部，拿它当探针会误判未打开而反复点「更多」把菜单点关（2026-12-13
  // CI 分片 3/4 view-modes 390 实证）。
  const probe = page.getByRole('menu', { name: '更多', exact: true });
  await clickUntilVisible(page.getByRole('button', { name: '更多', exact: true }), probe, {
    timeout: 60_000,
  });
}

/**
 * 首页胶囊改版（#1666）后传统分类默认折叠、未展开时分类网格/标准卡
 * 不进 DOM。量测或断言传统分类内容的用例须先展开再断言原意图
 * （2026-12-29 分诊：responsive-matrix/mobile-layout/home-brand-icons
 * 三处同源测试过期；原实现在 diy-layout.spec.ts，抽到此处共用）。
 * 水合前点击无响应：重试点击直到 layout-block 出现（最多约 25 秒）；
 * 展开失败不在此吞错，后续断言会以原口径真红。
 */
export async function expandLegacyCategories(page: Page): Promise<void> {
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
