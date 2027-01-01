import { existsSync, readFileSync, writeFileSync } from 'node:fs';

// 严格解析参数：只接受无参（同步写盘）或单个 --check（只比对）。
// 拼错 --chek / 未知 / 重复参数若静默忽略，就会落入写盘模式覆写两份镜像——
// 本想只读校验却改了文件。必须在读任何文件之前判定；退出码用 1 不用 2
//（check-generated-all 把 2 判为「未装配」本地不红，会藏住拼错）。
const argv = process.argv.slice(2);
if (!(argv.length === 0 || (argv.length === 1 && argv[0] === '--check'))) {
  console.error(`[manifest-parity] 未知参数：${argv.join(' ')}（只接受无参同步或单个 --check 只比对）`);
  process.exit(1);
}
const CHECK_ONLY = argv.length === 1;

// 用法：
//   node scripts/sync-manifest-parity.mjs           # 从 core 重新生成 overlay 与 web 两份镜像
//   node scripts/sync-manifest-parity.mjs --check  # 只比对不写盘（CI / verify 用；NEW-05 收口前
//                                                  # 本脚本是孤儿：全仓无任何入口调用它，修法路径不可发现）

// 工作副本可能是 CRLF（core.autocrlf=true）。旧版脚本按 '…-end\n' 精确查找，
// 在 CRLF 检出下会直接抛「找不到标记」——CI 是 LF 所以一直没暴露。
// 统一归一化为 LF 再切分，保证本地与 CI 行为一致（parity 测试本身也会归一化换行）。
const core = readFileSync('packages/core/src/plugin-manifest.ts', 'utf8').replace(/\r\n/g, '\n');
const END_TAG = '// @plugin-manifest:parity-ignore-end\n';
const idx = core.indexOf(END_TAG);
if (idx === -1) {
  throw new Error('Could not find parity-ignore-end tag in core plugin-manifest.ts');
}

const overlayHeader = `// @plugin-manifest:parity-ignore-start
/**
 * NavHub 插件市场契约（Web 客户端运行时镜像）。
 *
 * 事实源：packages/core/src/plugin-manifest.ts —— 两侧除本头部注释外
 * 必须字节级一致（apps/web/test/plugin-manifest-parity.test.ts 守门）。
 */
// @plugin-manifest:parity-ignore-end
`;

const coreBody = core.slice(idx + END_TAG.length);
const content = overlayHeader + coreBody;

// --check：只比对不写盘。overlay 腿是入库文件，必须一致；apps/web 腿是 vendor 生成物，
// 未 vendor 时跳过（由 check:generated 的 overlay→web 链在 vendor 后复查），不判红。
if (CHECK_ONLY) {
  const problems = [];
  for (const target of [
    'apps/web-overlay/src/lib/plugins/plugin-manifest.ts',
    'apps/web/src/lib/plugins/plugin-manifest.ts',
  ]) {
    if (!existsSync(target)) {
      if (target.startsWith('apps/web/')) {
        console.log(`[manifest-parity] 跳过 ${target}（apps/web 未 vendor，web 腿待装配后复查）`);
        continue;
      }
      problems.push(`生成物缺失：${target}`);
      continue;
    }
    const actual = readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
    if (actual !== content) {
      problems.push(`与事实源不一致：${target}（修复：node scripts/sync-manifest-parity.mjs）`);
    }
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(`[manifest-parity] ❌ ${p}`);
    process.exit(1);
  }
  console.log('[manifest-parity] ✅ overlay 插件清单与 core 事实源一致');
  process.exit(0);
}

writeFileSync('apps/web-overlay/src/lib/plugins/plugin-manifest.ts', content, 'utf8');
writeFileSync('apps/web/src/lib/plugins/plugin-manifest.ts', content, 'utf8');
console.log('Successfully synced plugin-manifest.ts to web-overlay and web!');
