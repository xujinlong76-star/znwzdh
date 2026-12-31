import { expect, test, type Page } from '@playwright/test'

const viewports = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
]

async function expectSingleSearch(page: Page) {
  // 先全页计数再判归属，避免漏掉没有 data-search-input 的第二个框。
  await expect(page.locator('input[type="search"]')).toHaveCount(1)
  const visible = page.locator('input[type="search"]:visible')
  await expect(visible).toHaveCount(1)
  await expect(visible).toHaveAttribute('data-search-input', /.*/)
  await expect(visible).toHaveAttribute('name', 'q')
  await expect(visible).toBeInViewport()
}

// 捕获事件后等它冒泡结束，再核网守是否消费；探针不干预焦点和事件。
async function openWithShortcut(page: Page) {
  const input = page.locator('header input[type="search"][name="q"][data-search-input][role="combobox"]')
  await expect(page.locator('[data-search-input]:focus, [data-search-input][aria-expanded="true"]')).toHaveCount(0)
  const probe = await page.evaluateHandle(() => {
    const events: KeyboardEvent[] = []
    const observe = (event: KeyboardEvent) => {
      if (event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === 'k') {
        events.push(event)
      }
    }
    window.addEventListener('keydown', observe, true)
    return () => {
      window.removeEventListener('keydown', observe, true)
      return events.map(event => ({ trusted: event.isTrusted, prevented: event.defaultPrevented }))
    }
  })
  await page.keyboard.press('Control+k')
  const observed = await probe.evaluate(read => read())
  await probe.dispose()
  expect(observed).toEqual([{ trusted: true, prevented: true }])
  await expect(input).toBeFocused()
  await expect(input).toHaveAttribute('aria-expanded', 'true')
  await expectSingleSearch(page)
  return input
}

for (const viewport of viewports) {
  test(`首页 ${viewport.width}px 只有一个搜索框，Tab 正反向均经过任务`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await page.goto('/')
    await expectSingleSearch(page)
    // 首帧是 GET 表单，不是已接管的 combobox。沿用 first-visit-shortcut 的水合判据。
    const native = page.locator('header form[role="search"][action="/search"][method="get" i] input[type="search"][name="q"][data-search-input]')
    await expect(native).toBeVisible()
    await expect.poll(() => native.evaluate(node => Object.keys(node).some(key => key.startsWith("__reactFiber$")))).toBe(true)
    await expect(native).not.toBeFocused()
    const modes = page.locator('header').getByRole('tablist').filter({ has: page.getByRole('tab', { name: '全站检索', exact: true }) })
    await expect(modes).toBeHidden()
    const input = await openWithShortcut(page)
    await expect(native).toHaveCount(0)
    await expect(modes).toBeVisible()
    const selected = modes.getByRole('tab', { selected: true })
    await expect(selected).toHaveText('全站检索')
    // 组词用的 Tab 交还给输入法，不能只看选中项不变而漏掉 preventDefault。
    const allowed = await input.evaluate(node => [
      { isComposing: true },
      { keyCode: 229, shiftKey: true },
    ].map(options => node.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Tab', bubbles: true, cancelable: true, ...options,
    }))))
    expect(allowed).toEqual([true, true])
    await expect(selected).toHaveText('全站检索')
    for (const [key, names] of [
      ['Tab', ['任务', 'AI 找站', '找相似', '全站检索']],
      ['Shift+Tab', ['找相似', 'AI 找站', '任务', '全站检索']],
    ] as const) {
      for (const name of names) {
        await page.keyboard.press(key)
        await expect(selected).toHaveText(name)
        await expect(input).toBeFocused()
        await expectSingleSearch(page)
      }
    }
    await page.screenshot({ path: testInfo.outputPath('search.png') })
    await input.fill('>')
    await page.keyboard.press('Tab')
    await expect(input).toHaveValue(/^>.+/)
    await page.keyboard.press('Shift+Tab')
    await expect(input).toHaveValue('>')
    await page.keyboard.press('Escape')
    await expect(input).toHaveAttribute('aria-expanded', 'false')
    await expect(input).not.toBeFocused()
    await expectSingleSearch(page)
    await openWithShortcut(page)
    await input.fill('')
    await expect(selected).toHaveText('全站检索')
    await page.keyboard.press('Escape')
    await expect(modes).toBeHidden()
    await expect(input).toHaveAttribute('aria-expanded', 'false')
    await expect(input).not.toBeFocused()
    await expectSingleSearch(page)
  })
}

test('登录卡标题既可见又是唯一的一级标题', async ({ page }, testInfo) => {
  await page.goto('/auth/signin')
  const title = page.getByRole('heading', { level: 1 })
  console.info('登录页 H1', await title.evaluateAll(nodes => nodes.map(node => ({
    text: node.textContent, height: node.getBoundingClientRect().height,
    clip: getComputedStyle(node).clip, main: !!node.closest('main#main-content'),
  }))))
  await expect(page.locator('h1')).toHaveCount(1)
  await expect(title).toHaveCount(1)
  await expect(title).toHaveText('登录58q8')
  await expect(page.locator('main#main-content h1')).toBeInViewport()
  await expect(title).toBeVisible()
  expect(await title.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThan(1)
  await page.screenshot({ path: testInfo.outputPath('signin.png') })
})

test.describe('无 JavaScript 的首页搜索', () => {
  test.use({ javaScriptEnabled: false })
  test('窄屏原生表单回车提交 GET /search?q=', async ({ page }) => {
    await page.setViewportSize(viewports[0])
    await page.goto('/')
    await expectSingleSearch(page)
    const input = page.locator('form[role="search"] input[data-search-input]')
    await input.fill('PPT 模板')
    const request = page.waitForRequest(r => r.isNavigationRequest() && new URL(r.url()).pathname === '/search')
    await input.press('Enter')
    const submitted = await request
    expect(submitted.method()).toBe('GET')
    expect(new URL(submitted.url()).searchParams.get('q')).toBe('PPT 模板')
  })
})
