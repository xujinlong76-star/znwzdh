import { test, expect } from '@playwright/test';
import { gotoAdminPage } from './helpers';

test.describe('核心旅程 3：管理端 API Token 签发与生命周期管理', () => {
  test.beforeEach(async ({ page }) => {
    // 登录与标题等待收口到 helpers（D3）：注释与竞态规避见 gotoAdminPage
    await gotoAdminPage(page, '/admin/tokens', 'API Token 访问凭据管理');
    // 正向锚点：新建按钮随列表数据渲染；等「正在加载…」不可见在文案
    // 尚未渲染时会假就绪，后续点击与水合/数据到达竞态。
    await expect(page.getByRole('button', { name: /创建新 Token/ })).toBeVisible({ timeout: 30_000 });
  });

  test('管理端凭据页面正常加载并展示标题与新建按钮', async ({ page }) => {
    // 标题断言限定到 heading：页面标题在 <h1> 内，text= 会同时命中 Next.js 路由播报器
    // #__next-route-announcer__（role=alert，回显标题文本）而 strict mode 报错
    await expect(page.getByRole('heading', { name: 'API Token 访问凭据管理' })).toBeVisible();
    const createBtn = page.getByRole('button', { name: /创建新 Token/ });
    await expect(createBtn).toBeVisible();
  });

  test('完整创建流程：表单输入校验、Token 签发、明文弹窗呈现与同名拦截', async ({ page }) => {
    const testTokenName = `pw-token-${Date.now().toString(36)}`;

    // 1. 打开创建弹窗
    await page.getByRole('button', { name: /创建新 Token/ }).click();
    await expect(page.locator('text=生成新的 API 访问凭据')).toBeVisible();

    // 2. 填写 Token 名称并回车提交签发（权限默认即为读写）
    const nameInput = page.getByPlaceholder(/例如: claude-desktop-agent/);
    await nameInput.fill(testTokenName);
    await nameInput.press('Enter');

    // 4. 验证安全明文弹窗出现
    await expect(page.locator('text=Token 明文（仅此一次）')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: /复制 Token 明文/ })).toBeVisible();

    // 关闭明文弹窗
    await page.keyboard.press('Escape');

    // 5. 验证列表中存在新创建的 Token
    await expect(page.locator(`text=${testTokenName}`)).toBeVisible();

    // 6. 同名冲突拦截：再次尝试创建完全同名的 Token 应被前端与后端安全拦截
    await page.getByRole('button', { name: /创建新 Token/ }).click();
    await nameInput.fill(testTokenName);
    await nameInput.press('Enter');

    // 验证出现同名冲突提示
    await expect(page.getByText('名称已存在', { exact: true })).toBeVisible();
  });
});
