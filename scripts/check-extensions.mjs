// 扩展功能已于 2026-12-11 整体删除（William 点选）。本守卫确保删除不回潮：
// extensions/ 目录、/extension 路由、extension API 均不得再出现。
// workflow 令牌到位后，可连同 CI 的 gate-extensions 步骤一并退役本守卫。
import { existsSync } from 'node:fs';
const banned = [
  'extensions',
  'apps/web-overlay/src/app/extension',
  'apps/web/src/app/extension',
  'apps/api/src/routes/extension.ts',
];
const found = banned.filter((p) => existsSync(p));
if (found.length > 0) {
  console.error(`check-extensions: 已删除的扩展路径重新出现: ${found.join(', ')}`);
  process.exit(1);
}
console.log('check-extensions: OK（扩展功能已删除且无回潮）');
