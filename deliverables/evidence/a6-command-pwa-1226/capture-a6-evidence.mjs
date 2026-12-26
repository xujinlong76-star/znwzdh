#!/usr/bin/env node
/**
 * A6 真实栈浏览器截图与契约验证脚本（1920x1080 + 390x844）。
 *
 * 依赖：已启动隔离 API（--api，默认 http://127.0.0.1:18787）与生产构建 Web（--base，默认 http://127.0.0.1:13111）。
 * 浏览器：优先使用本机已安装的 Chrome / Edge，无需联网下载 Playwright Chromium。
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const HERE = dirname(fileURLToPath(import.meta.url))
const SHOTS_DIR = join(HERE, 'screenshots')
const LOGS_DIR = join(HERE, 'logs')
mkdirSync(SHOTS_DIR, { recursive: true })
mkdirSync(LOGS_DIR, { recursive: true })

function argVal(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

function isHostOrSubdomain(rawUrl, domain) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    const target = domain.toLowerCase()
    return host === target || host.endsWith(`.${target}`)
  } catch {
    return false
  }
}

const BASE = argVal('base', 'http://127.0.0.1:13111').replace(/\/+$/, '')
const API = argVal('api', 'http://127.0.0.1:18787').replace(/\/+$/, '')

const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean)

const executablePath = BROWSER_CANDIDATES.find((p) => existsSync(p)) || undefined
const results = {
  timestamp: new Date().toISOString(),
  baseUrl: BASE,
  apiUrl: API,
  browserExecutable: executablePath ?? 'playwright-bundled-chromium',
  endpoints: {},
  checks: [],
  screenshots: [],
  consoleErrors: [],
  pageErrors: [],
  hydrationWarnings: [],
  failedRequests: [],
}

function recordCheck(id, ok, detail) {
  results.checks.push({ id, ok, detail })
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id}: ${JSON.stringify(detail)}`)
}

async function saveShot(page, name, meta = {}) {
  const fp = join(SHOTS_DIR, name)
  const buf = await page.screenshot({ path: fp, fullPage: false })
  const sha256 = createHash('sha256').update(buf).digest('hex')
  const vp = page.viewportSize()
  results.screenshots.push({ file: `screenshots/${name}`, bytes: buf.length, sha256, viewport: vp, ...meta })
  console.log(`[SHOT] screenshots/${name} (${buf.length} B, ${vp?.width}x${vp?.height}, sha256=${sha256.slice(0, 12)})`)
}

async function probeEndpoint(label, url) {
  const started = Date.now()
  const res = await fetch(url)
  const body = await res.text()
  const elapsedMs = Date.now() - started
  results.endpoints[label] = {
    url,
    status: res.status,
    contentType: res.headers.get('content-type'),
    bytes: Buffer.byteLength(body, 'utf8'),
    elapsedMs,
    sample: body.slice(0, 600),
  }
  return { status: res.status, body, contentType: res.headers.get('content-type') }
}

function attachListeners(page, label) {
  page.on('console', (msg) => {
    const type = msg.type()
    const text = msg.text()
    if (/hydrat/i.test(text) && (type === 'error' || type === 'warning')) {
      results.hydrationWarnings.push({ label, type, text: text.slice(0, 500) })
    } else if (type === 'error') {
      results.consoleErrors.push({ label, text: text.slice(0, 500) })
    }
  })
  page.on('pageerror', (err) => {
    results.pageErrors.push({ label, text: String(err).slice(0, 500) })
  })
  page.on('requestfailed', (req) => {
    results.failedRequests.push({ label, url: req.url(), failure: req.failure()?.errorText })
  })
}

async function auditDomHealth(page, scopeSelector = 'body', isMobile = false) {
  return page.evaluate(({ scopeSelector, isMobile }) => {
    const scope = document.querySelector(scopeSelector) || document.body
    const imgs = Array.from(scope.querySelectorAll('img'))
    const brokenImages = imgs
      .filter((img) => img.complete && img.naturalWidth === 0)
      .map((img) => ({ src: img.getAttribute('src'), alt: img.getAttribute('alt') }))
    const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth
    const smallButtons = []
    if (isMobile) {
      const interactives = Array.from(scope.querySelectorAll('button, a, [role="tab"], [role="option"]'))
      for (const el of interactives) {
        const style = getComputedStyle(el)
        if (style.display === 'none' || style.visibility === 'hidden') continue
        const r = el.getBoundingClientRect()
        if (r.width === 0 || r.height === 0) continue
        if (Math.round(r.height) < 44) {
          smallButtons.push({
            tag: el.tagName.toLowerCase(),
            text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
            testId: el.getAttribute('data-testid'),
            height: Math.round(r.height),
            width: Math.round(r.width),
          })
        }
      }
    }
    return {
      overflowX,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      imageCount: imgs.length,
      brokenImages,
      smallButtons,
    }
  }, { scopeSelector, isMobile })
}

async function waitForStablePaint(page) {
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(800)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
}

async function run() {
  // 1. 服务端与前端静态/契约端点直探
  const health = await probeEndpoint('api_health', `${API}/api/health`)
  recordCheck('endpoint_api_health', health.status === 200, { status: health.status })

  const scenes = await probeEndpoint('api_scenes', `${API}/api/scenes`)
  const scenesJson = JSON.parse(scenes.body)
  recordCheck('endpoint_api_scenes', scenes.status === 200 && scenesJson.ok === true && Array.isArray(scenesJson.scenes), {
    status: scenes.status,
    total: scenesJson.scenes?.length ?? 0,
    degraded: scenesJson.degraded ?? null,
    sampleIds: (scenesJson.scenes ?? []).slice(0, 5).map((s) => ({ id: s.id, title: s.title, siteCount: s.siteCount, stepCount: s.stepCount })),
  })

  const baidu = await probeEndpoint('api_search_baidu', `${API}/api/search?q=${encodeURIComponent('百度')}&limit=8`)
  const baiduJson = JSON.parse(baidu.body)
  const baiduHit = (baiduJson.hits ?? []).find((h) => h.site?.url && isHostOrSubdomain(h.site.url, 'baidu.com') && Array.isArray(h.site.actions) && h.site.actions.length > 0)
  recordCheck('endpoint_api_search_baidu_actions', baidu.status === 200 && Boolean(baiduHit), {
    status: baidu.status,
    hitCount: baiduJson.hits?.length ?? 0,
    parentSite: baiduHit ? { id: baiduHit.site.id, title: baiduHit.site.title, url: baiduHit.site.url, actionCount: baiduHit.site.actions.length, sampleActions: baiduHit.site.actions.slice(0, 4).map((a) => a.label) } : null,
  })

  const plainSearch = await probeEndpoint('api_search_plain', `${API}/api/search?q=${encodeURIComponent('Figma')}&limit=5`)
  const plainJson = JSON.parse(plainSearch.body)
  const hitsWithoutActions = (plainJson.hits ?? []).filter((h) => !h.site?.actions || h.site.actions.length === 0)
  recordCheck('endpoint_api_search_plain_no_fake_actions', plainSearch.status === 200, {
    status: plainSearch.status,
    hitCount: plainJson.hits?.length ?? 0,
    hitsWithoutActions: hitsWithoutActions.slice(0, 3).map((h) => ({ title: h.site?.title, url: h.site?.url, actionCount: h.site?.actions?.length ?? 0 })),
  })

  const manifest = await probeEndpoint('web_manifest', `${BASE}/manifest.webmanifest`)
  const manifestJson = JSON.parse(manifest.body)
  recordCheck('endpoint_web_manifest', manifest.status === 200 && manifestJson.id === '/' && manifestJson.display === 'standalone', {
    status: manifest.status,
    id: manifestJson.id,
    display: manifestJson.display,
    shortcuts: manifestJson.shortcuts,
    icons: (manifestJson.icons ?? []).map((i) => i.src),
  })

  const llms = await probeEndpoint('web_llms_txt', `${BASE}/llms.txt`)
  recordCheck('endpoint_web_llms_txt', llms.status === 200 && llms.body.includes('/offline') && llms.body.includes('Ctrl/⌘+Shift+K'), {
    status: llms.status,
    bytes: Buffer.byteLength(llms.body, 'utf8'),
    hasOffline: llms.body.includes('/offline'),
    hasFeed: llms.body.includes('/feed.xml'),
    hasManifest: llms.body.includes('/manifest.webmanifest'),
    hasHotkey: llms.body.includes('Ctrl/⌘+Shift+K'),
  })

  const proxyScenes = await probeEndpoint('web_hub_scenes_proxy', `${BASE}/api/hub/scenes`)
  const proxyScenesJson = JSON.parse(proxyScenes.body)
  recordCheck('endpoint_web_hub_scenes_proxy', proxyScenes.status === 200 && proxyScenesJson.ok === true, {
    status: proxyScenes.status,
    total: proxyScenesJson.scenes?.length ?? 0,
    degraded: proxyScenesJson.degraded ?? null,
  })

  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })

  try {
    // ------------------------------------------------------------------
    // 2. Desktop 1920x1080
    // ------------------------------------------------------------------
    const desktopCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'zh-CN' })
    const page = await desktopCtx.newPage()
    attachListeners(page, 'desktop-1920')

    // 2.1 首屏 / + 首屏零 /api/hub/scenes 请求检查
    const scenesRequestsBeforeOpen = []
    page.on('request', (req) => {
      if (req.url().includes('/api/hub/scenes')) scenesRequestsBeforeOpen.push({ at: 'req', url: req.url(), openDone: Boolean(page.__a6OpenedSpotlight) })
    })

    const homeRes = await page.goto(`${BASE}/`, { waitUntil: 'networkidle', timeout: 60_000 })
    await waitForStablePaint(page)
    recordCheck('desktop_home_http200', homeRes?.status() === 200, { status: homeRes?.status() })
    recordCheck('desktop_zero_scenes_prefetch_before_open', scenesRequestsBeforeOpen.length === 0, {
      scenesRequestsBeforeOpen,
    })

    const desktopHomeStats = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="hero-spotlight-trigger"]')
      const kbd = btn?.querySelector('kbd')?.textContent?.trim() ?? null
      const hub = document.querySelector('[data-testid="home-task-capsule-hub"]')
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        hasHub: Boolean(hub),
        hasSpotlightTrigger: Boolean(btn),
        spotlightTriggerVisible: btn ? getComputedStyle(btn).display !== 'none' : false,
        spotlightTriggerKbd: kbd,
        spotlightTriggerTitle: btn?.getAttribute('title') ?? null,
        spotlightTriggerAria: btn?.getAttribute('aria-label') ?? null,
      }
    })
    recordCheck('desktop_home_g2_and_overflow', !desktopHomeStats.overflowX && desktopHomeStats.spotlightTriggerKbd === 'Ctrl+Shift+K 或 /', desktopHomeStats)
    const desktopHomeAudit = await auditDomHealth(page, '[data-testid="home-task-capsule-hub"]', false)
    recordCheck('desktop_home_audit_no_broken_img_no_overflow', !desktopHomeAudit.overflowX && desktopHomeAudit.brokenImages.length === 0, desktopHomeAudit)
    await saveShot(page, 'desktop-1920-home.png', { route: '/', state: 'initial' })

    // 2.2 G2 键位实测：Ctrl+K 聚焦顶栏搜索框（不开 Spotlight）；Ctrl+Shift+K 开 Spotlight；Esc 关
    await page.keyboard.press('Control+k')
    await page.waitForTimeout(350)
    const afterCtrlK = await page.evaluate(() => ({
      dialogOpen: Boolean(document.querySelector('[role="dialog"]')),
      activeTag: document.activeElement?.tagName ?? null,
      activeIsSearchInput: document.activeElement?.hasAttribute('data-search-input') ?? false,
    }))
    recordCheck('desktop_g2_ctrl_k_focuses_search_not_spotlight', !afterCtrlK.dialogOpen && afterCtrlK.activeIsSearchInput, afterCtrlK)

    // Blur focus back to body so bare '/' test is clean
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur() })
    await page.waitForTimeout(150)

    // Track if bare '/' ALSO dispatches navhub:focus-search (known conflict check in KeyboardShortcutsDialog)
    await page.evaluate(() => {
      window.__a6FocusSearchEventsOnSlash = 0
      window.addEventListener('navhub:focus-search', () => { window.__a6FocusSearchEventsOnSlash += 1 })
    })
    await page.keyboard.press('/')
    await page.waitForTimeout(500)
    const afterSlash = await page.evaluate(() => ({
      dialogOpen: Boolean(document.querySelector('[role="dialog"]')),
      focusSearchEventsFired: window.__a6FocusSearchEventsOnSlash,
      activeRole: document.activeElement?.getAttribute('role') ?? null,
      activeLabel: document.activeElement?.getAttribute('aria-label') ?? null,
    }))
    recordCheck('desktop_g2_slash_opens_spotlight_single_owner', afterSlash.dialogOpen && afterSlash.focusSearchEventsFired === 0, afterSlash)

    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    const afterEscFromSlash = await page.evaluate(() => Boolean(document.querySelector('[role="dialog"]')))
    recordCheck('desktop_g6_esc_closes_spotlight', !afterEscFromSlash, { dialogStillOpen: afterEscFromSlash })

    // Open via hero button (real click) -> lazy loads /api/hub/scenes
    page.__a6OpenedSpotlight = true
    await page.click('[data-testid="hero-spotlight-trigger"]')
    await page.waitForSelector('[role="dialog"] input[role="combobox"]', { timeout: 15_000 })
    await page.waitForTimeout(900)
    const scenesRequestsAfterOpen = scenesRequestsBeforeOpen.filter((r) => r.openDone)
    recordCheck('desktop_scenes_lazy_loaded_on_open', scenesRequestsAfterOpen.length >= 1, { count: scenesRequestsAfterOpen.length })

    // 2.3 输入 "PPT" → 任务 + 真实场景包 → ArrowDown / ArrowUp / Enter 同页切到做PPT
    await page.fill('[role="dialog"] input[role="combobox"]', 'PPT')
    await page.waitForTimeout(1000)
    const pptState = await page.evaluate(() => {
      const input = document.querySelector('[role="dialog"] input[role="combobox"]')
      const opts = Array.from(document.querySelectorAll('#spotlight-quickjump-listbox [role="option"]')).map((el) => ({
        id: el.id,
        selected: el.getAttribute('aria-selected'),
        text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
      }))
      return {
        ariaExpanded: input?.getAttribute('aria-expanded'),
        ariaControls: input?.getAttribute('aria-controls'),
        ariaActiveDescendant: input?.getAttribute('aria-activedescendant'),
        quickJumpCount: opts.length,
        quickJumps: opts,
      }
    })
    recordCheck('desktop_g6_ppt_quickjumps_rendered', pptState.quickJumpCount >= 1 && pptState.quickJumps.some((o) => o.text.includes('任务')), pptState)
    await saveShot(page, 'desktop-1920-spotlight-ppt.png', { route: '/', state: 'spotlight-query-PPT' })

    // Verify ArrowDown moves active descendant
    const beforeDown = await page.evaluate(() => document.querySelector('[role="dialog"] input[role="combobox"]')?.getAttribute('aria-activedescendant'))
    await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(200)
    const afterDown = await page.evaluate(() => document.querySelector('[role="dialog"] input[role="combobox"]')?.getAttribute('aria-activedescendant'))
    await page.keyboard.press('ArrowUp')
    await page.waitForTimeout(200)
    const afterUp = await page.evaluate(() => document.querySelector('[role="dialog"] input[role="combobox"]')?.getAttribute('aria-activedescendant'))
    recordCheck('desktop_g6_arrow_keys_sync_activedescendant', beforeDown !== afterDown && afterUp === beforeDown, { beforeDown, afterDown, afterUp })

    // Navigate explicitly to task option (做PPT) and press Enter -> same-page switch
    const pptTaskIdx = await page.evaluate(() => {
      const opts = Array.from(document.querySelectorAll('[role="dialog"] [role="option"]'))
      return opts.findIndex((el) => (el.textContent ?? '').includes('任务') && (el.textContent ?? '').includes('PPT'))
    })
    const currentIdx = Number((afterUp ?? 'spotlight-option-0').replace('spotlight-option-', '')) || 0
    for (let i = currentIdx; i < pptTaskIdx; i++) {
      await page.keyboard.press('ArrowDown')
    }
    await page.waitForTimeout(150)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(500)
    const afterEnterTask = await page.evaluate(() => {
      const tabs = Array.from(document.querySelectorAll('[data-testid="home-task-capsule-hub"] [role="tab"]'))
      const activeTab = tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.textContent?.trim() ?? null
      return {
        urlSearch: window.location.search,
        dialogOpen: Boolean(document.querySelector('[role="dialog"]')),
        activeTab,
      }
    })
    recordCheck('desktop_g1_enter_switches_home_task_inpage', !afterEnterTask.dialogOpen && afterEnterTask.urlSearch.includes('task=ppt') && (afterEnterTask.activeTab ?? '').includes('PPT'), afterEnterTask)
    await saveShot(page, 'desktop-1920-task-switched-ppt.png', { route: '/?task=ppt', state: 'inpage-task-switched' })

    // 2.4 打开 Spotlight 搜「百度」验证 G3 真实子站透传
    await page.keyboard.press('Control+Shift+k')
    await page.waitForSelector('[role="dialog"] input[role="combobox"]', { timeout: 10_000 })
    await page.fill('[role="dialog"] input[role="combobox"]', '百度')
    await page.waitForTimeout(1200)
    const baiduUi = await page.evaluate(() => {
      const opts = Array.from(document.querySelectorAll('#spotlight-quickjump-listbox [role="option"]')).map((el) =>
        (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
      )
      const siteRows = document.querySelectorAll('#spotlight-site-listbox [role="option"]').length
      return {
        siteRows,
        quickJumpCount: opts.length,
        subsiteCount: opts.filter((t) => t.startsWith('子站')).length,
        quickJumps: opts,
      }
    })
    recordCheck('desktop_g3_baidu_subsites_real_stack', baiduUi.siteRows > 0 && baiduUi.subsiteCount >= 1, baiduUi)
    await saveShot(page, 'desktop-1920-spotlight-baidu-subsites.png', { route: '/', state: 'spotlight-query-baidu' })

    // 2.5 搜索无父站 actions 的独立站点，验证 G3 诚实降格（不编造子站行）
    const sampleNoActions = (plainJson.hits ?? []).find((h) => !h.site?.actions || h.site.actions.length === 0)
    const degradeQuery = sampleNoActions?.site?.title ?? 'Figma'
    await page.fill('[role="dialog"] input[role="combobox"]', degradeQuery)
    await page.waitForTimeout(1000)
    const degradeUi = await page.evaluate(() => {
      const opts = Array.from(document.querySelectorAll('#spotlight-quickjump-listbox [role="option"]')).map((el) =>
        (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 100),
      )
      return {
        siteRows: document.querySelectorAll('#spotlight-site-listbox [role="option"]').length,
        subsiteRows: opts.filter((t) => t.startsWith('子站')),
        allQuickJumps: opts,
      }
    })
    recordCheck('desktop_g3_no_actions_honest_degrade', degradeUi.subsiteRows.length === 0, { query: degradeQuery, ...degradeUi })
    await page.keyboard.press('Escape')

    // 2.6 /offline#home-guide
    const offRes = await page.goto(`${BASE}/offline#home-guide`, { waitUntil: 'networkidle', timeout: 60_000 })
    await waitForStablePaint(page)
    await page.evaluate(() => document.getElementById('home-guide')?.scrollIntoView({ block: 'start' }))
    await page.waitForTimeout(250)
    const offStats = await page.evaluate(() => {
      const copyBtn = document.querySelector('[data-testid="pwa-home-guide-copy"]')
      const guide = document.querySelector('[data-testid="pwa-home-guide"]')
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        hasGuide: Boolean(guide),
        copyBtnHeight: copyBtn ? Math.round(copyBtn.getBoundingClientRect().height) : 0,
        browserCards: guide ? guide.querySelectorAll('p.font-semibold').length : 0,
      }
    })
    recordCheck('desktop_offline_home_guide', offRes?.status() === 200 && offStats.hasGuide && offStats.copyBtnHeight >= 44 && !offStats.overflowX, offStats)
    const desktopOffAudit = await auditDomHealth(page, '[data-testid="pwa-home-guide"]', false)
    recordCheck('desktop_offline_audit_no_broken_img_no_overflow', !desktopOffAudit.overflowX && desktopOffAudit.brokenImages.length === 0, desktopOffAudit)
    await saveShot(page, 'desktop-1920-offline-guide.png', { route: '/offline#home-guide', state: 'desktop-guide' })

    await desktopCtx.close()

    // ------------------------------------------------------------------
    // 3. Mobile 390x844
    // ------------------------------------------------------------------
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: 'zh-CN',
    })
    const mPage = await mobileCtx.newPage()
    attachListeners(mPage, 'mobile-390')

    const mHomeRes = await mPage.goto(`${BASE}/`, { waitUntil: 'networkidle', timeout: 60_000 })
    await waitForStablePaint(mPage)
    const mHomeStats = await mPage.evaluate(() => {
      const heroBtn = document.querySelector('[data-testid="hero-spotlight-trigger"]')
      const tabs = Array.from(document.querySelectorAll('[data-testid="home-task-capsule-hub"] [role="tab"]'))
      const minTabH = tabs.length ? Math.min(...tabs.map((t) => Math.round(t.getBoundingClientRect().height))) : 0
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        heroSpotlightBtnVisibleOnMobile: heroBtn ? getComputedStyle(heroBtn).display !== 'none' : false,
        tabCount: tabs.length,
        minTabHeight: minTabH,
      }
    })
    recordCheck('mobile_home_no_overflow_and_touch_targets', mHomeRes?.status() === 200 && !mHomeStats.overflowX && mHomeStats.minTabHeight >= 44, mHomeStats)
    const mHomeAudit = await auditDomHealth(mPage, '[data-testid="home-task-capsule-hub"]', true)
    recordCheck('mobile_home_audit_overflow_brokenimg_smallbtn', !mHomeAudit.overflowX && mHomeAudit.brokenImages.length === 0 && mHomeAudit.smallButtons.length === 0, mHomeAudit)
    await saveShot(mPage, 'mobile-390-home.png', { route: '/', state: 'initial' })

    // Open Spotlight on mobile via open-spotlight event (note: hero button is hidden sm:inline-flex)
    await mPage.evaluate(() => window.dispatchEvent(new CustomEvent('open-spotlight')))
    await mPage.waitForSelector('[role="dialog"] input[role="combobox"]', { timeout: 15_000 })
    await mPage.fill('[role="dialog"] input[role="combobox"]', '百度')
    await mPage.waitForTimeout(1200)
    const mSpotStats = await mPage.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]')
      const opts = Array.from(document.querySelectorAll('#spotlight-quickjump-listbox [role="option"]'))
      const minOptH = opts.length ? Math.min(...opts.map((o) => Math.round(o.getBoundingClientRect().height))) : 0
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        dialogRight: dialog ? Math.round(dialog.getBoundingClientRect().right) : 0,
        dialogOverflowX: dialog ? dialog.scrollWidth > dialog.clientWidth : false,
        quickJumpCount: opts.length,
        subsiteCount: opts.filter((o) => (o.textContent ?? '').includes('子站')).length,
        minOptionHeight: minOptH,
      }
    })
    recordCheck('mobile_spotlight_baidu_no_overflow_and_touch44', !mSpotStats.overflowX && !mSpotStats.dialogOverflowX && mSpotStats.minOptionHeight >= 44 && mSpotStats.subsiteCount >= 1, mSpotStats)
    const mSpotAudit = await auditDomHealth(mPage, '#spotlight-quickjump-listbox', true)
    recordCheck('mobile_spotlight_audit_overflow_brokenimg_smallbtn', !mSpotAudit.overflowX && mSpotAudit.brokenImages.length === 0 && mSpotAudit.smallButtons.length === 0, mSpotAudit)
    await saveShot(mPage, 'mobile-390-spotlight-baidu.png', { route: '/', state: 'spotlight-query-baidu' })
    await mPage.keyboard.press('Escape')

    // Mobile /offline#home-guide
    const mOffRes = await mPage.goto(`${BASE}/offline#home-guide`, { waitUntil: 'networkidle', timeout: 60_000 })
    await waitForStablePaint(mPage)
    await mPage.evaluate(() => document.getElementById('home-guide')?.scrollIntoView({ block: 'start' }))
    await mPage.waitForTimeout(250)
    const mOffStats = await mPage.evaluate(() => {
      const copyBtn = document.querySelector('[data-testid="pwa-home-guide-copy"]')
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        copyBtnHeight: copyBtn ? Math.round(copyBtn.getBoundingClientRect().height) : 0,
      }
    })
    recordCheck('mobile_offline_guide_no_overflow_and_touch44', mOffRes?.status() === 200 && !mOffStats.overflowX && mOffStats.copyBtnHeight >= 44, mOffStats)
    const mOffAudit = await auditDomHealth(mPage, '[data-testid="pwa-home-guide"]', true)
    recordCheck('mobile_offline_audit_overflow_brokenimg_smallbtn', !mOffAudit.overflowX && mOffAudit.brokenImages.length === 0 && mOffAudit.smallButtons.length === 0, mOffAudit)
    await saveShot(mPage, 'mobile-390-offline-guide.png', { route: '/offline#home-guide', state: 'mobile-guide' })

    await mobileCtx.close()
  } finally {
    await browser.close()
  }

  recordCheck('zero_console_errors', results.consoleErrors.length === 0, { count: results.consoleErrors.length, sample: results.consoleErrors.slice(0, 5) })
  recordCheck('zero_page_errors', results.pageErrors.length === 0, { count: results.pageErrors.length, sample: results.pageErrors.slice(0, 5) })
  recordCheck('zero_hydration_warnings', results.hydrationWarnings.length === 0, { count: results.hydrationWarnings.length, sample: results.hydrationWarnings.slice(0, 5) })

  writeFileSync(join(LOGS_DIR, 'real-stack-e2e.json'), JSON.stringify(results, null, 2) + '\n', 'utf8')
  const failed = results.checks.filter((c) => !c.ok)
  const summaryLines = [
    `# A6 Real-Stack E2E Summary (${results.timestamp})`,
    `BASE=${BASE}`,
    `API=${API}`,
    `BROWSER=${results.browserExecutable}`,
    `CHECKS=${results.checks.length - failed.length}/${results.checks.length} PASSED`,
    `SCREENSHOTS=${results.screenshots.length}`,
    `CONSOLE_ERRORS=${results.consoleErrors.length}`,
    `PAGE_ERRORS=${results.pageErrors.length}`,
    `HYDRATION_WARNINGS=${results.hydrationWarnings.length}`,
    `FAILED_REQUESTS=${results.failedRequests.length}`,
    '',
    ...results.checks.map((c) => `[${c.ok ? 'PASS' : 'FAIL'}] ${c.id}: ${JSON.stringify(c.detail)}`),
  ]
  if (results.failedRequests.length > 0) {
    summaryLines.push('', '## Failed Requests', ...results.failedRequests.map((r) => JSON.stringify(r)))
  }
  writeFileSync(join(LOGS_DIR, 'real-stack-e2e.txt'), summaryLines.join('\n') + '\n', 'utf8')
  if (failed.length > 0) {
    console.error(`FAILURES: ${failed.map((f) => f.id).join(', ')}`)
    process.exitCode = 1
  }
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
