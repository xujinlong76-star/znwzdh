import { expect, test } from '@playwright/test';
import { awaitContentReady } from './helpers';

/**
 * 算法实验室冒烟（第五批 A1 安全网）：12 个实验区逐个切换，
 * 每区断言其标志性标题可见——拆分（2216 行巨石 → 12 面板）前后行为等价的运行级证明。
 */

const SECTIONS: Array<{ tab: string; anchor: string }> = [
  { tab: 'LinUCB', anchor: 'LinUCB 情境自适应多臂融合实时推演' },
  { tab: '庞加莱平替', anchor: '庞加莱双曲圆盘（Poincaré Disk）平替拓扑推导' },
  { tab: '文本熵巡检', anchor: 'Shannon 文本信息熵与防虚假 200 巡检引擎' },
  { tab: '0-RTT 推测', anchor: '0-RTT 推测意图预执行试验台' },
  // 6920e4f1 已删“零知识”绝对词：渲染标题是“本地优先 E2EE 端到端加密金库”，
  // 锚点须与渲染标题一致（此前旧锚点致冒烟用例在金库 tab 超时）。
  { tab: 'E2EE 金库', anchor: '本地优先 E2EE 端到端加密金库' },
  { tab: '知识星图', anchor: '技术栈知识拓扑图谱与双向 Dijkstra 寻路' },
  { tab: '视觉指纹', anchor: '视觉指纹分析与 WCAG 2.1 色彩和谐度' },
  { tab: 'WebMCP', anchor: '浏览器端端侧 WebMCP JSON-RPC 2.0 通信总线' },
  { tab: '差分隐私', anchor: '本地差分隐私 (LDP Laplace) 协同推荐引擎' },
  { tab: '推测预渲染', anchor: 'W3C Speculation Rules 自适应推测预渲染编译器' },
  { tab: '工具合成', anchor: '动态 WebMCP 工具合成器与严苛 SSRF 纵深防护沙箱' },
  { tab: 'P2P共识', anchor: 'P2P Mesh 去中心化 CRDT 状态向量共识测试台' },
];

test('算法实验室：12 个实验区逐区渲染各自标志内容', async ({ page }) => {
  await page.goto('/algorithms', { waitUntil: 'domcontentloaded' });
  await awaitContentReady(page, page.getByText('前沿自适应算法与认知引擎全景测试台'));

  // 首个 tab（LinUCB）默认渲染
  await expect(page.getByText(SECTIONS[0]!.anchor)).toBeVisible({ timeout: 30_000 });

  for (const { tab, anchor } of SECTIONS.slice(1)) {
    await page.getByRole('tab', { name: new RegExp(tab) }).click();
    await expect(page.getByText(anchor).first()).toBeVisible({ timeout: 15_000 });
  }
  // 切回第一个，确认来回切换不丢状态/不崩
  await page.getByRole('tab', { name: /^LinUCB/ }).click();
  await expect(page.getByText(SECTIONS[0]!.anchor)).toBeVisible({ timeout: 15_000 });
});
test('推测预渲染阈值同步：上方改 0.9，下方沙箱同步跟随', async ({ page }) => {
  await page.goto('/algorithms', { waitUntil: 'domcontentloaded' });
  await awaitContentReady(page, page.getByText('前沿自适应算法与认知引擎全景测试台'));

  await page.getByRole('tab', { name: /推测预渲染/ }).click();
  await expect(page.getByText('W3C Speculation Rules 自适应推测预渲染编译器')).toBeVisible({ timeout: 15_000 });

  // 默认 0.82 / 0.45；标题不再谎称“统一”
  await expect(page.getByText('当前：预渲染 ≥ 0.82、预取 ≥ 0.45')).toBeVisible();
  await expect(page.getByText('统一 0.82')).toHaveCount(0);

  // 上方点 0.9 → 下方沙箱“当前”显示、按钮激活态、候选分类同步变化
  await page.getByTestId('speculation-threshold-0.9').click();
  await expect(page.getByText('当前：预渲染 ≥ 0.90')).toBeVisible();
  await expect(page.getByTestId('trajectory-threshold-0.9')).toHaveAttribute('data-active', 'true');
  // /admin（0.82）在 0.82 时够预渲染档，0.9 时只够预取档
  await expect(page.getByTestId('trajectory-rule-note-admin')).toContainText('≥ 预取阈值 0.45');

  // 预取阈值同理：上方点 0.65 → 下方同步，/collections（0.52）掉出预取
  await page.getByTestId('speculation-prefetch-threshold-0.65').click();
  await expect(page.getByText('预取 ≥ 0.65')).toBeVisible();
  await expect(page.getByTestId('trajectory-rule-note-collections')).toContainText('< 预取阈值 0.65');

  // 规则代码预览跟随：上方点 0.95，/algorithms（0.92）掉出 prerender，脚本不再含 prerender 块
  await page.getByTestId('speculation-threshold-0.95').click();
  await expect(page.getByTestId('trajectory-rules-script')).not.toContainText('"prerender"');
});

test('文本熵文案与实测一致：停放样本 H ≈ 4.25，靠关键词检出', async ({ page }) => {
  await page.goto('/algorithms', { waitUntil: 'domcontentloaded' });
  await awaitContentReady(page, page.getByText('前沿自适应算法与认知引擎全景测试台'));

  await page.getByRole('tab', { name: /文本熵巡检/ }).click();
  await expect(page.getByText('Shannon 文本信息熵与防虚假 200 巡检引擎')).toBeVisible({ timeout: 15_000 });

  // 默认停放样本：文案不再声称停放页 H < 2.0，改说实测值与检出方式
  await expect(page.getByText('停放样本实测 H ≈ 4.25')).toBeVisible();
  await expect(page.getByText('靠停放关键词检出而非熵值')).toBeVisible();
  await expect(page.getByText('停放页 H < 2.0')).toHaveCount(0);

  // 默认停放样本实测 H = 4.2554，状态为疑似停放，信号行写明是关键词命中
  await expect(page.getByText('4.2554')).toBeVisible();
  await expect(page.getByText('判定信号：关键词')).toBeVisible();
});

test('E2EE 金库空密码：点加密后“口令至少 6 位”紧贴按钮正下方、无需滚动', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/algorithms', { waitUntil: 'domcontentloaded' });
  await awaitContentReady(page, page.getByText('前沿自适应算法与认知引擎全景测试台'));

  await page.getByRole('tab', { name: /E2EE 金库/ }).click();
  await expect(page.getByText('本地优先 E2EE 端到端加密金库')).toBeVisible({ timeout: 15_000 });

  // 密码框留空点加密：报错应紧贴按钮正下方（100px 内）且在视口内，同时不生成密文包
  const encryptButton = page.getByRole('button', { name: '执行 AES-256-GCM 加密' });
  await expect(encryptButton).toBeVisible();
  await encryptButton.click();

  const error = page.getByText('口令至少 6 位');
  await expect(error).toBeVisible({ timeout: 5_000 });
  const buttonBox = await encryptButton.boundingBox();
  const errorBox = await error.boundingBox();
  expect(buttonBox).not.toBeNull();
  expect(errorBox).not.toBeNull();
  expect(errorBox!.y - (buttonBox!.y + buttonBox!.height)).toBeLessThan(100);
  expect(errorBox!.y).toBeLessThan(844);
  await expect(page.getByText('密封封包已生成')).toHaveCount(0);
});
