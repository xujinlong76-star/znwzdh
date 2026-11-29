import { test, expect, type APIRequestContext, type APIResponse, type Page } from '@playwright/test';

/**
 * W6（22:22 自主进化轮）：零结果救援场景 E2E。
 *
 * 验证对象：fix/search-zero-result-rescue-drops-facets-2026-11-29
 * （W4：search-results.tsx :405/:421/:1077/:1093 四处救援链接去掉 facets 与 tag；
 *  :448 热榜 ResultRow facets={{}}）。
 *
 * 造数（beforeAll，经中枢 /api/sites 等公开写接口；E2E 库每轮清空重建，
 * 与生产数据隔离）：只取仓库种子 apps/api/src/seed-data.json 里的真实条目
 * （url/title/description/tags 与种子原文一致；种子文件只含 1 个「未分类」
 * 类目，故类目按标题新建、非种子 slug），pricing 按
 * packages/core/src/pricing-overrides.json 的人工核实值落分面
 * （GitHub freemium、Remove.bg freemium、GitHub Trending free）。
 * Remove.bg 的 status 取 broken——与 live 实测一致（live 中枢查得
 * Remove.bg 为 broken，401/403 反爬所致）：只有这样，
 * q=抠图去背景&f_pricing=paid 在 E2E 里才是真零结果页；
 * 若为 active，中枢一级放宽会把 Remove.bg 捞回来（fallback=filter，
 * 本页 1 条），与 live 前置不符。探针实测见本文件末尾注释。
 *
 * 数据现状（W2 诚实登记，E2E 同样）：suggestions/popular 为空数组
 * （180 天顶查询表为空），换个词/大家在搜两块不渲染；今日热榜在 E2E 里
 * 实测渲染（CI=1 复核：7 条救援链接 = 1 条 didYouMean + 6 条热榜行内 tag
 * chip，均已纳入 href 审计），若某轮取数失败未渲染，审计仍以 didYouMean
 * 为准、不判失败；可点链路以 didYouMean 为准（githb + paid 零页 →
 * didYouMean GitHub，实页 href 应为 /search?q=GitHub）。四处 href 的等值
 * 守护另有 search-page.test.ts 单元断言（W5，45/45）。
 *
 * 限流注意（W7 复核补）：POST /api/sites 路由限流 30/min。beforeAll 正常只跑
 * 3 次（每 project 一次，共 9 次 POST）；但浏览器启动失败会撕掉 worker、
 * 下一个用例重跑 beforeAll，反复重跑会撞满 30/min 而 429（本地缺系统 Chrome
 * 时实测：重跑 11 次后第 11 次 429）。写接口统一走带 429 重试的 requestWrite，
 * 按响应里的 retry 秒数等窗口回满再重试，最多 3 次；happy path 不受影响。
 *
 * 前置修正（E2E 实测，见 test ①a）：W2 的前置页
 * q=抠图去背景&f_pricing=paid 是“零正常结果”页，但不渲染 EmptyResults——
 * Remove.bg（broken）在 broken 补取里经一级放宽命中，进巡检不可用分区，
 * EmptyResults 的渲染门（hits==0 && unavailable==0）不成立，救援链接
 * 本来就不在这页上。能渲染 EmptyResults + 可点救援链的真零结果页是
 * githb + paid（无任何字面匹配，unavailable 为空），href 审计与点击链
 * 都以它为准。live 同理（live 的 Remove.bg 同为 broken）。
 * 本文件为 E2E 新增，未提交。
 */

const ZERO_BG = `/search?q=${encodeURIComponent('抠图去背景')}&f_pricing=paid`;
const ZERO_GITHB = '/search?q=githb&f_pricing=paid';

interface SeedSite {
  url: string;
  title: string;
  description: string;
  tags: string[];
  categoryTitle: string;
  leafTitle: string;
  pricing: string;
  status?: string;
}

// 真实种子条目（apps/api/src/seed-data.json 原文）+ 人工核实 pricing。
const SEED_SITES: SeedSite[] = [
  {
    url: 'https://github.com',
    title: 'GitHub',
    description:
      '全球最大开源社区的代码托管与协作平台，仓库、Issue、Pull Request、Actions 流水线与 Pages 静态站在同一个账号里。',
    tags: ['代码托管', '开源', 'Git', '协作'],
    categoryTitle: '代码托管',
    leafTitle: '代码托管工具',
    pricing: 'freemium',
  },
  {
    url: 'https://www.remove.bg',
    title: 'Remove.bg',
    description: 'AI 一键抠图去背景',
    tags: ['抠图', 'AI'],
    categoryTitle: '设计素材',
    leafTitle: '图片处理',
    pricing: 'freemium',
    status: 'broken', // 与 live 一致（live 中枢：Remove.bg status=broken）
  },
  {
    url: 'https://github.com/trending',
    title: 'GitHub Trending',
    description: '每日热门开源项目榜，追踪技术趋势',
    tags: ['趋势', '开源'],
    categoryTitle: '代码托管',
    leafTitle: '代码托管工具',
    pricing: 'free',
  },
];

async function apiBase(req: APIRequestContext): Promise<string> {
  return `http://127.0.0.1:${Number(process.env.NAVHUB_API_PORT || 8787)}`;
}

/**
 * 写接口 429 重试（W7）：POST /api/sites 等路由限流 30/min；beforeAll
 * 正常只跑 3 次，但 worker 被撕掉重跑时会反复写、撞满限流。429 时按响应
 * 里的 retry 秒数等窗口回满再重试，最多 3 次；非 429 原样返回。
 * 读接口（GET 类目/搜索探针）量小且不限写桶，不走这里。
 */
async function requestWrite(doReq: () => Promise<APIResponse>, label: string): Promise<APIResponse> {
  let last: APIResponse | null = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await doReq();
    if (res.status() !== 429) return res;
    last = res;
    const text = await res.text().catch(() => '');
    const m = text.match(/retry in (\d+) seconds?/);
    const waitSec = Math.min(Math.max(Number(m?.[1] ?? 50) || 50, 5), 60);
    console.log(`[W6-seed] ${label} 429，第 ${attempt}/3 次重试，等待 ${waitSec}s`);
    await new Promise((r) => setTimeout(r, waitSec * 1000));
  }
  return last!;
}

async function ensureCategory(req: APIRequestContext, base: string, title: string, parentId?: string | null): Promise<string> {
  const list = await req.get(`${base}/api/categories`);
  expect(list.status(), '类目列表读取失败').toBe(200);
  const cats = (await list.json()) as Array<{ id: string; title: string; parentId: string | null }>;
  const found = cats.find((c) => c.title === title && (c.parentId ?? null) === (parentId ?? null));
  if (found) return found.id;
  const res = await requestWrite(
    () => req.post(`${base}/api/categories`, { data: { title, parentId: parentId ?? null } }),
    `建类目「${title}」`,
  );
  expect(res.status(), `建类目「${title}」失败: ${await res.text()}`).toBe(201);
  const body = (await res.json()) as { id: string };
  return body.id;
}

async function ensureSite(req: APIRequestContext, base: string, s: SeedSite, categoryId: string): Promise<string> {
  const res = await requestWrite(
    () =>
      req.post(`${base}/api/sites`, {
        data: {
          url: s.url,
          title: s.title,
          description: s.description,
          categoryId,
          tags: s.tags,
          ...(s.status ? { status: s.status } : {}),
        },
      }),
    `建站 ${s.title}`,
  );
  let id: string;
  if (res.status() === 201) {
    id = ((await res.json()) as { id: string }).id;
  } else if (res.status() === 409) {
    id = ((await res.json()) as { siteId: string }).siteId;
    expect(id, `建站 ${s.title} 409 但未回 siteId`).toBeTruthy();
  } else {
    throw new Error(`建站 ${s.title} 失败 ${res.status()}: ${await res.text()}`);
  }
  const fr = await requestWrite(
    () => req.put(`${base}/api/sites/${id}/facets`, { data: { facets: { pricing: [s.pricing] } } }),
    `设分面 ${s.title}`,
  );
  expect(fr.status(), `设分面 ${s.title} 失败: ${await fr.text()}`).toBe(200);
  return id;
}

test.beforeAll(async ({ playwright }) => {
  const req = await playwright.request.newContext();
  try {
    const base = await apiBase(req);
    const leafIds = new Map<string, string>();
    for (const s of SEED_SITES) {
      if (!leafIds.has(s.leafTitle)) {
        const rootId = await ensureCategory(req, base, s.categoryTitle);
        leafIds.set(s.leafTitle, await ensureCategory(req, base, s.leafTitle, rootId));
      }
      const id = await ensureSite(req, base, s, leafIds.get(s.leafTitle)!);
      console.log(`[W6-seed] ${s.title} id=${id} pricing=${s.pricing} status=${s.status ?? 'active'}`);
    }
    // 回读自证：GitHub 至少可搜到（避免写失败但测试假绿）
    const probe = await req.get(`${base}/api/search?q=GitHub&status=active&limit=5&offset=0`);
    expect(probe.status()).toBe(200);
    const body = (await probe.json()) as { hits: Array<{ site?: { title?: string } }> };
    const titles = body.hits.map((h) => h.site?.title);
    console.log(`[W6-seed] 回读 /api/search?q=GitHub hits=${JSON.stringify(titles)}`);
    expect(titles).toContain('GitHub');
  } finally {
    await req.dispose();
  }
});

async function hitsOnPage(page: Page): Promise<number | null> {
  const text = (await page.locator('main').innerText().catch(() => '')) || '';
  const m = text.match(/本页\s*(\d+)\s*条/);
  return m ? Number(m[1]) : null;
}

/** 收集 EmptyResults 内四处救援链接 + 热榜行内 tag chips 的 href。 */
async function collectRescueHrefs(page: Page) {
  const out: { family: string; text: string; href: string }[] = [];
  const pushAll = async (family: string, locator: ReturnType<Page['locator']>) => {
    const n = await locator.count();
    for (let i = 0; i < n; i++) {
      const el = locator.nth(i);
      const href = (await el.getAttribute('href')) ?? '';
      const text = ((await el.innerText().catch(() => '')) || '').trim().slice(0, 30);
      out.push({ family, text, href });
    }
  };
  await pushAll(
    'suggestions',
    page.locator('p:text-is("换个词试试")').locator('xpath=following-sibling::div[1]').locator('a'),
  );
  await pushAll(
    'popular',
    page.locator('p:text-is("大家在搜")').locator('xpath=following-sibling::div[1]').locator('a'),
  );
  await pushAll('correction', page.locator('div.inline-flex:has-text("已替你纠正为") a'));
  await pushAll('didYouMean', page.locator('div.inline-flex:has-text("您是不是想搜") a'));
  await pushAll(
    'hotlist',
    page.locator('div:has(> p:text-is("今日热榜站点")) a[href^="/search"]'),
  );
  return out;
}

/** 零页上的 didYouMean/纠错救援链接（两者二选一；实测 E2E 只有 didYouMean）。 */
function rescueLink(page: Page) {
  return page.locator('main').getByRole('link', { name: 'GitHub', exact: true }).first();
}

test.describe('零结果救援：带分面零结果页（桌面）', () => {
  test('① 抠图去背景 + paid：零正常结果，走巡检不可用分区（EmptyResults 不渲染）', async ({ page }) => {
    await page.goto(ZERO_BG);
    // 零正常结果：状态行点名巡检不可用分区，Remove.bg 在该分区内；
    // EmptyResults 的渲染门是 hits==0 && unavailable==0，本页不成立，
    // 故不以「按当前分面筛选暂时没有站点」断言（见文件头前置修正）。
    await expect(page.getByText(/没有可直接展示的正常站点；有 1 个字面匹配的站点最近巡检打不开/).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.locator('main').getByRole('link', { name: 'Remove.bg', exact: true }).first(),
    ).toBeVisible();
    // 分面确实生效：已选分面芯片可见，URL 仍带分面
    await expect(page.locator('a[aria-label="去掉分面「付费模式：商业付费」"]')).toBeVisible();
    expect(page.url()).toContain('f_pricing=paid');
    const hits = await hitsOnPage(page);
    console.log(`[W6] 抠图去背景+paid：正常结果 hits=${hits}，Remove.bg 在巡检不可用分区`);
    expect(hits).toBeNull();
  });

  test('① githb + paid 真零结果页：渲染出的救援 href 均不含 f_*', async ({ page }) => {
    await page.goto(ZERO_GITHB);
    await expect(page.getByText('按当前分面筛选暂时没有站点')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('a[aria-label="去掉分面「付费模式：商业付费」"]')).toBeVisible();
    expect(page.url()).toContain('f_pricing=paid');

    const hrefs = await collectRescueHrefs(page);
    console.log(`[W6] 零页救援链接共 ${hrefs.length} 条：${JSON.stringify(hrefs)}`);
    for (const h of hrefs) {
      expect(h.href, `${h.family}「${h.text}」href 不应含分面参数：${h.href}`).not.toContain('f_');
    }
    const families = [...new Set(hrefs.map((h) => h.family))];
    console.log(`[W6] 渲染的救援家族：${families.join(',') || '（无：suggestions/popular/热榜均未渲染，与 W2 登记一致）'}`);
    expect(hrefs.length, '至少 didYouMean 救援链接应渲染').toBeGreaterThanOrEqual(1);
  });

  test('① 纠错链可点：githb + paid → 点 didYouMean，落地有结果且 URL 不含 f_', async ({ page }) => {
    await page.goto(ZERO_GITHB);
    await expect(page.getByText('按当前分面筛选暂时没有站点')).toBeVisible({ timeout: 30_000 });
    expect(page.url()).toContain('f_pricing=paid');

    const link = rescueLink(page);
    await expect(link, 'didYouMean 救援链接应在零页渲染').toBeVisible({ timeout: 15_000 });
    const href = (await link.getAttribute('href')) ?? '';
    console.log(`[W6] 纠错救援链接 href=${href}`);
    expect(href, 'didYouMean href 应为 /search?q=GitHub（不含 f_pricing=paid）').toBe('/search?q=GitHub');

    await link.click();
    await page.waitForURL((u) => !u.searchParams.has('f_pricing'), { timeout: 30_000 });
    const landed = page.url();
    expect(landed).not.toContain('f_');
    const hits = await hitsOnPage(page);
    console.log(`[W6] 纠错落地 URL=${landed} hits=${hits}`);
    expect(hits, '纠错落地页应有结果（本页 N 条）').not.toBeNull();
    expect(hits!).toBeGreaterThanOrEqual(1);
  });

  test('② 不带分面行为不变：GitHub 有结果；抠图去背景走巡检不可用分区', async ({ page }) => {
    await page.goto('/search?q=GitHub');
    await expect(page.getByText(/本页\s*\d+\s*条/).first()).toBeVisible({ timeout: 30_000 });
    const hitsGh = await hitsOnPage(page);
    console.log(`[W6] 无分面 GitHub hits=${hitsGh}`);
    expect(hitsGh).not.toBeNull();
    expect(hitsGh!).toBeGreaterThanOrEqual(1);

    // Remove.bg 在 E2E 里按 live 状态为 broken：无分面时正常结果 0 条，
    // 巡检不可用分区如实展示它（与 live 一致的行为，不因本轮修复改变）。
    await page.goto(`/search?q=${encodeURIComponent('抠图去背景')}`);
    await expect(page.getByText(/最近一次健康巡检被对方站点拒绝/).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('main').getByRole('link', { name: 'Remove.bg', exact: true }).first()).toBeVisible();
    const hitsBg = await hitsOnPage(page);
    console.log(`[W6] 无分面 抠图去背景 hits=${hitsBg}（正常结果 0 条，Remove.bg 在巡检不可用分区）`);
    expect(hitsBg).toBeNull();
  });

  test('③ 显式 pricing:free 算子语义不受影响：只留免费站、芯片可见、可清', async ({ page }) => {
    // 算子形态：q 内 pricing:free（W5 单元守护 parseFacetedQuery）。
    // 注意：算子不进 URL facets，故不渲染可清芯片，改为「已理解查询条件」行；
    // 语义证明是 hits 只剩免费站。
    await page.goto(`/search?q=${encodeURIComponent('GitHub pricing:free')}`);
    await expect(page.getByText(/已理解查询条件：付费模式「free」/).first()).toBeVisible({ timeout: 30_000 });
    const hitsOp = await hitsOnPage(page);
    console.log(`[W6] 算子 GitHub pricing:free hits=${hitsOp}`);
    expect(hitsOp).toBe(1); // 仅 GitHub Trending（free）；GitHub（freemium）被滤掉
    await expect(page.locator('main').getByText('GitHub Trending').first()).toBeVisible();

    // URL 分面形态：f_pricing=free 同样只留免费站
    await page.goto('/search?q=GitHub&f_pricing=free');
    await expect(page.locator('a[aria-label="去掉分面「付费模式：完全免费」"]')).toBeVisible({ timeout: 30_000 });
    expect(page.url()).toContain('f_pricing=free');
    const hitsFree = await hitsOnPage(page);
    console.log(`[W6] 显式 f_pricing=free hits=${hitsFree}`);
    expect(hitsFree).toBe(1);

    // 清掉分面芯片：回到无分面结果（URL 不再含 f_，两站都回来）
    await page.locator('a[aria-label="去掉分面「付费模式：完全免费」"]').click();
    await page.waitForURL((u) => !u.search.includes('f_pricing'), { timeout: 30_000 });
    expect(page.url()).not.toContain('f_pricing');
    const hitsAfter = await hitsOnPage(page);
    console.log(`[W6] 清掉 free 分面后 URL=${page.url()} hits=${hitsAfter}`);
    expect(hitsAfter).toBe(2);
  });
});

test.describe('零结果救援：手机端 390px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('④ 手机端救援入口可见、可点，落地有结果且 URL 不含 f_', async ({ page }) => {
    await page.goto(ZERO_GITHB);
    await expect(page.getByText('按当前分面筛选暂时没有站点')).toBeVisible({ timeout: 30_000 });
    const link = rescueLink(page);
    await expect(link).toBeVisible();
    const href = (await link.getAttribute('href')) ?? '';
    console.log(`[W6][mobile] 救援链接 href=${href}`);
    expect(href).toBe('/search?q=GitHub');
    await link.click();
    await page.waitForURL((u) => !u.searchParams.has('f_pricing'), { timeout: 30_000 });
    expect(page.url()).not.toContain('f_');
    const hits = await hitsOnPage(page);
    console.log(`[W6][mobile] 纠错落地 URL=${page.url()} hits=${hits}`);
    expect(hits).not.toBeNull();
    expect(hits!).toBeGreaterThanOrEqual(1);
  });

  test('④ 手机端 chips 高度不低于 24px', async ({ page }) => {
    await page.goto(ZERO_GITHB);
    await expect(page.getByText('按当前分面筛选暂时没有站点')).toBeVisible({ timeout: 30_000 });
    const heights: { where: string; h: number }[] = [];
    // 已选分面芯片本体是 <a aria-label="去掉分面…">（px-2.5 py-1，约 26px）；
    // 量内层文本只能量到行高 16.5px，不是芯片高度。
    const facetChip = page.locator('a[aria-label="去掉分面「付费模式：商业付费」"]');
    await expect(facetChip).toBeVisible();
    const fh = await facetChip.boundingBox();
    if (fh) heights.push({ where: '已选分面芯片(商业付费)', h: Math.round(fh.height * 10) / 10 });
    // 救援 chips（换个词/大家在搜，如渲染）
    const rescueChips = page.locator('section.border-dashed a.rounded-full');
    const n = await rescueChips.count();
    for (let i = 0; i < n; i++) {
      const box = await rescueChips.nth(i).boundingBox();
      if (box) heights.push({ where: `救援chip#${i}`, h: Math.round(box.height * 10) / 10 });
    }
    console.log(`[W6][mobile] chips 高度：${JSON.stringify(heights)}`);
    expect(heights.length, '至少应量到已选分面芯片高度').toBeGreaterThanOrEqual(1);
    for (const { where, h } of heights) {
      expect(h, `${where} 高度 ${h}px 不得低于 24px`).toBeGreaterThanOrEqual(24);
    }
  });

  test('④ 手机端零结果页与落地页无横向溢出', async ({ page }) => {
    await page.goto(ZERO_GITHB);
    await expect(page.getByText('按当前分面筛选暂时没有站点')).toBeVisible({ timeout: 30_000 });
    const overflowZero = await page.evaluate(() => ({
      inner: window.innerWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    console.log(`[W6][mobile] 零页 innerWidth=${overflowZero.inner} scrollWidth=${overflowZero.scroll}`);
    expect(overflowZero.scroll).toBeLessThanOrEqual(overflowZero.inner + 1);

    await page.goto(ZERO_GITHB);
    await expect(page.getByText('按当前分面筛选暂时没有站点')).toBeVisible({ timeout: 30_000 });
    await rescueLink(page).click();
    await page.waitForURL((u) => !u.searchParams.has('f_pricing'), { timeout: 30_000 });
    const overflowLand = await page.evaluate(() => ({
      inner: window.innerWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    console.log(`[W6][mobile] 落地页 innerWidth=${overflowLand.inner} scrollWidth=${overflowLand.scroll}`);
    expect(overflowLand.scroll).toBeLessThanOrEqual(overflowLand.inner + 1);
  });
});

/**
 * 探针实测（2026-11-29，E2E 栈 API :8920 直调 /api/search，造数后）：
 * - 抠图去背景&f_pricing=paid（Remove.bg active）：hits=[Remove.bg]、
 *   fallback=filter、relaxedFacets={pricing:[paid]}——一级放宽捞回，
 *   不是零页。live 为零页是因为 live 的 Remove.bg status=broken
 *   （live 中枢直查证实），active 检索与放宽都够不着它。
 * - 抠图去背景&f_pricing=paid（Remove.bg broken，如 live）：主查询 hits=[]
 *   但 broken 补取经放宽命中 Remove.bg → unavailable=1 条，
 *   页面渲染巡检不可用分区（状态行“没有可直接展示的正常站点；有 1 个
 *   字面匹配的站点最近巡检打不开”），EmptyResults 不渲染——W2 前置页
 *   是零正常结果页，但救援链接本来就不在这页上。
 * - githb&f_pricing=paid：hits=[]、didYouMean=GitHub、correction=null、
 *   suggestions=[]、popular=[]——真零页 + didYouMean 链。
 * - GitHub：hits=[GitHub, GitHub Trending]；GitHub pricing:free：
 *   hits=[GitHub Trending]——算子正常过滤。
 */
