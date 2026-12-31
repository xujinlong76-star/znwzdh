// 扩展功能已于 2026-12-11 整体删除（William 点选）。本守卫确保删除不回潮：
// extensions/ 目录、/extension 路由、extension API 均不得再出现。
// workflow 令牌到位后，可连同 CI 的 gate-extensions 步骤一并退役本守卫。
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BANNED_EXTENSION_PATHS = [
  'extensions',
  'apps/web-overlay/src/app/extension',
  'apps/web/src/app/extension',
  'apps/api/src/routes/extension.ts',
];

// 锚定脚本所在仓库根目录：旧实现用 cwd 相对路径，从子目录运行会全部判
// 不存在而假绿（gate-extensions 假绿，2027-01-01 fixall 登记候选）。
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function findBannedExtensionPaths(root = REPO_ROOT, exists = existsSync) {
  return BANNED_EXTENSION_PATHS.filter((p) => exists(join(root, p)));
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  const found = findBannedExtensionPaths();
  if (found.length > 0) {
    console.error(`check-extensions: 已删除的扩展路径重新出现: ${found.join(', ')}`);
    process.exit(1);
  }
  console.log('check-extensions: OK（扩展功能已删除且无回潮）');
}
