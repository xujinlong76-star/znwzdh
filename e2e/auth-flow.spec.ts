import { expect, test } from '@playwright/test';

/**
 * 认证全流程旅程（R3-70/N6）：signin / signup / forgot-password /
 * reset-password / verify-email 五个页面此前无专属 E2E spec。
 *
 * 口径：只覆盖渲染 + 客户端校验 + 错误分支，不创建真实账号、不发邮件。
 * 文案锚点均取自页面源码（2026-12-08，main be564fec）：
 * - signin：h1「登录58q8」，Tabs「账号密码」（GitHub 账号 tab 仅在 providers
 *   探针确认已配置时出现，CI 未配置故不断言），字段「邮箱 / 密码」，
 *   提交「登 录」；错凭证文案来自 lib/signin-failure.ts 的
 *   PASSWORD_MISMATCH：「邮箱或密码不匹配。请重新输入。」
 *   （2026-12-13 按 main f80211b7 登录页改版更新锚点）
 * - signup：h1「创建账号」，描述「填写信息即可完成注册，我们会发送验证邮件」。
 * - forgot：h1「重置密码」，描述「输入注册邮箱，我们会发送重置链接」。
 * - reset：h1「设置新密码」；无 token 时警告「缺少重置令牌，请通过邮件中的
 *   链接进入本页面」且提交按钮 disabled；客户端校验「密码至少 8 个字符」/
 *   「两次输入的密码不一致」。
 * - verify-email：h1「邮箱验证」；无 token 时「缺少验证令牌，请通过邮件中的
 *   链接进入本页面」。
 * 注意：各页 sr-only h1 与 CardTitle 标题文本重复，heading 断言一律取 .first()。
 */

test.describe('认证全流程', () => {
  test('登录页渲染：账号密码通道与表单字段', async ({ page }) => {
    await page.goto('/auth/signin');
    await expect(page.getByRole('heading', { name: '登录58q8' }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('tab', { name: '账号密码' })).toBeVisible();
    await expect(page.getByLabel('邮箱')).toBeVisible();
    await expect(page.getByLabel('密码', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /登\s*录/ })).toBeVisible();
    await expect(page.getByRole('link', { name: '注册新账号' })).toBeVisible();
    await expect(page.getByRole('link', { name: '忘记密码' })).toBeVisible();
  });

  test('登录页：错误凭证不跳转，显示凭证不匹配', async ({ page }) => {
    await page.goto('/auth/signin');
    await page.getByLabel('邮箱').fill('e2e-no-such-user@example.com');
    await page.getByLabel('密码', { exact: true }).fill('e2e-wrong-password');
    await page.getByRole('button', { name: /登\s*录/ }).click();
    await expect(page.getByText('邮箱或密码不匹配。请重新输入。')).toBeVisible({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/auth\/signin/);
  });

  test('注册页渲染：三字段与返回登录入口', async ({ page }) => {
    await page.goto('/auth/signup');
    await expect(page.getByRole('heading', { name: '创建账号' }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('填写信息即可完成注册，我们会发送验证邮件')).toBeVisible();
    await expect(page.getByLabel('用户名')).toBeVisible();
    await expect(page.getByLabel('邮箱')).toBeVisible();
    await expect(page.getByLabel('密码')).toBeVisible();
    await expect(page.getByRole('button', { name: '注册', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: /已有账号？返回登录/ })).toBeVisible();
  });

  test('注册页：慢速加载时不接受会丢失的输入，就绪后控件可触达', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let releaseScripts!: () => void;
    const scriptsMayLoad = new Promise<void>((resolve) => { releaseScripts = resolve; });
    await page.route('**/_next/**', async (route) => {
      if (route.request().resourceType() === 'script') await scriptsMayLoad;
      await route.continue();
    });
    const username = page.getByLabel('用户名');
    const email = page.getByLabel('邮箱');
    const password = page.getByLabel('密码', { exact: true });
    const submit = page.getByRole('button', { name: /^(注册|正在准备表单…)$/ });
    try {
      await page.goto('/auth/signup', { waitUntil: 'commit' });
      await expect(username).toBeVisible();
      await expect(username).toBeDisabled();
      await expect(email).toBeDisabled();
      await expect(password).toBeDisabled();
      await expect(submit).toBeDisabled();
    } finally {
      releaseScripts();
    }
    await expect(username).toBeEnabled();
    await expect(submit).toBeEnabled();
    await username.fill('navhub-e2e');
    await email.fill('navhub-e2e@example.com');
    await password.fill('navhub-local-test');
    await expect(username).toHaveValue('navhub-e2e');
    for (const control of [username, email, password, submit]) {
      expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(43.5);
    }
  });

  test('注册页：非法邮箱格式不提交（浏览器原生校验拦截）', async ({ page }) => {
    await page.goto('/auth/signup');
    await page.getByLabel('用户名').fill('e2e-user');
    await page.getByLabel('邮箱').fill('not-an-email');
    await page.getByLabel('密码').fill('12345678');
    await page.getByRole('button', { name: '注册', exact: true }).click();
    // type=email 的原生校验拦截提交：仍在注册页，未跳走
    await expect(page).toHaveURL(/\/auth\/signup/);
    await expect(page.getByRole('heading', { name: '创建账号' }).first()).toBeVisible();
  });

  test('忘记密码页渲染：字段与提交按钮', async ({ page }) => {
    await page.goto('/auth/forgot-password');
    await expect(page.getByRole('heading', { name: '重置密码' }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('输入注册邮箱，我们会发送重置链接')).toBeVisible();
    await expect(page.getByLabel('注册邮箱')).toBeVisible();
    await expect(page.getByRole('button', { name: '发送重置链接' })).toBeVisible();
    await expect(page.getByRole('link', { name: '返回登录' })).toBeVisible();
  });

  test('重置密码页：无 token 显示警告且提交按钮禁用', async ({ page }) => {
    await page.goto('/auth/reset-password');
    await expect(page.getByRole('heading', { name: '设置新密码' }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('缺少重置令牌，请通过邮件中的链接进入本页面')).toBeVisible();
    await expect(page.getByRole('button', { name: '重置密码' })).toBeDisabled();
  });

  test('重置密码页：客户端校验（过短 / 两次不一致）', async ({ page }) => {
    await page.goto('/auth/reset-password?token=e2e-dummy-token');
    await expect(page.getByRole('heading', { name: '设置新密码' }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: '重置密码' })).toBeEnabled();
    await page.getByLabel('新密码', { exact: true }).fill('short');
    await page.getByLabel('确认新密码', { exact: true }).fill('short');
    await page.getByRole('button', { name: '重置密码' }).click();
    await expect(page.getByText('密码至少 8 个字符')).toBeVisible();
    await page.getByLabel('新密码', { exact: true }).fill('12345678');
    await page.getByLabel('确认新密码', { exact: true }).fill('87654321');
    await page.getByRole('button', { name: '重置密码' }).click();
    await expect(page.getByText('两次输入的密码不一致')).toBeVisible();
  });

  test('邮箱验证页：无 token 显示缺失令牌错误与返回登录', async ({ page }) => {
    await page.goto('/auth/verify-email');
    await expect(page.getByRole('heading', { name: '邮箱验证' }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('缺少验证令牌，请通过邮件中的链接进入本页面')).toBeVisible();
    await expect(page.getByRole('link', { name: '返回登录' })).toBeVisible();
  });

  test('邮箱验证页：无效 token 走失败态，不显示成功引导', async ({ page }) => {
    await page.goto('/auth/verify-email?token=e2e-bogus-token');
    await expect(page.getByRole('heading', { name: '邮箱验证' }).first()).toBeVisible({ timeout: 30_000 });
    // 失败态：返回登录入口出现，成功态的「现在可以使用邮箱和密码登录」不出现
    await expect(page.getByRole('link', { name: '返回登录' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('现在可以使用邮箱和密码登录')).toHaveCount(0);
  });

  test('认证页互链成环：登录 → 注册 → 登录 → 忘记密码 → 登录', async ({ page }) => {
    await page.goto('/auth/signin');
    await page.getByRole('link', { name: '注册新账号' }).click();
    await expect(page).toHaveURL(/\/auth\/signup/);
    await expect(page.getByRole('heading', { name: '创建账号' }).first()).toBeVisible();
    await page.getByRole('link', { name: /已有账号？返回登录/ }).click();
    await expect(page).toHaveURL(/\/auth\/signin/);
    await expect(page.getByRole('heading', { name: '登录58q8' }).first()).toBeVisible();
    await page.getByRole('link', { name: '忘记密码' }).click();
    await expect(page).toHaveURL(/\/auth\/forgot-password/);
    await expect(page.getByRole('heading', { name: '重置密码' }).first()).toBeVisible();
    await page.getByRole('link', { name: '返回登录' }).click();
    await expect(page).toHaveURL(/\/auth\/signin/);
  });
});
