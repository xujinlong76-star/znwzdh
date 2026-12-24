#!/usr/bin/env node
/**
 * CI/CD 发布产物隔离构建与指纹校验脚本
 *
 * 在 CI（ubuntu-latest）或本地发布机上构建：
 *   1. Web standalone 产物（.next + server.js + public + .gz 预压缩 + 关键指纹校验）
 *   2. API 单文件 ESM bundle（main.mjs + node --check 语法校验）
 *
 * 用法：
 *   node scripts/ci-build-release.mjs --target=both --out-dir=.release-dist
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { builtinModules } from 'node:module';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const opts = { target: 'both', outDir: '.release-dist', skipTypecheck: false };
  for (const arg of argv) {
    if (arg.startsWith('--target=')) opts.target = arg.slice('--target='.length);
    else if (arg.startsWith('--out-dir=')) opts.outDir = arg.slice('--out-dir='.length);
    else if (arg === '--skip-typecheck') opts.skipTypecheck = true;
  }
  if (!['both', 'web', 'api'].includes(opts.target)) {
    throw new Error(`Invalid --target=${opts.target}, expected both|web|api`);
  }
  return opts;
}

function run(cmd, args, extraEnv = {}, cwd = ROOT) {
  const isWin = process.platform === 'win32';
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: isWin && (cmd === 'pnpm' || cmd === 'tar'),
    env: { ...process.env, ...extraEnv },
  });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function getVersionAndSha() {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = String(pkg.version || '0.0.0');
  let sha = process.env.GITHUB_SHA || process.env.NAVHUB_BUILD_SHA || '';
  if (!sha) {
    try {
      sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    } catch {
      sha = 'unknown';
    }
  }
  return { version, sha, shortSha: sha.slice(0, 12) };
}

function collectFiles(dir, extFilter) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, extFilter));
    else if (!extFilter || extFilter.test(entry.name)) out.push(full);
  }
  return out;
}

function verifyWebFingerprints(nextDir) {
  const buildIdPath = path.join(nextDir, 'BUILD_ID');
  if (!existsSync(buildIdPath) || !readFileSync(buildIdPath, 'utf8').trim()) {
    throw new Error('Missing or empty .next/BUILD_ID');
  }
  const staticDir = path.join(nextDir, 'static');
  const cssFiles = collectFiles(staticDir, /\.css$/);
  const jsFiles = collectFiles(staticDir, /\.js$/);
  if (cssFiles.length === 0) throw new Error('No CSS chunks found in .next/static');
  if (jsFiles.length === 0) throw new Error('No JS chunks found in .next/static');

  // 指纹须为现行客户端组件的真实标识（守卫 scripts/ci-build-fingerprint.test.mjs
  // 校验每个 token 在 web 源码中存在）；旧清单四标识源码中从未存在，致 Deploy#272 误拦。
  const requiredTokens = [
    'site-card',
    'global-floating-dock',
    'plugin-market-item',
    'focused-category-bar',
  ];
  const remaining = new Set(requiredTokens);
  for (const file of jsFiles) {
    if (remaining.size === 0) break;
    const text = readFileSync(file, 'utf8');
    for (const token of [...remaining]) {
      if (text.includes(token)) remaining.delete(token);
    }
  }
  if (remaining.size > 0) {
    throw new Error(`Missing critical web chunk fingerprints: ${[...remaining].join(', ')}`);
  }
  console.log(
    `[ci-build] Web fingerprint check OK (BUILD_ID=${readFileSync(buildIdPath, 'utf8').trim()}, css=${cssFiles.length}, js=${jsFiles.length})`,
  );
}

function buildWeb(outDir, meta, skipTypecheck) {
  console.log('\n[ci-build] === Building Web Standalone Release ===');
  const webRoot = path.join(ROOT, 'apps', 'web');
  if (!existsSync(path.join(webRoot, 'package.json'))) {
    run(process.execPath, ['scripts/vendor-web.mjs']);
  }

  if (!skipTypecheck && existsSync(path.join(ROOT, 'scripts', 'check-frontend-typecheck.mjs'))) {
    run(process.execPath, ['scripts/check-frontend-typecheck.mjs']);
  }

  // 与 docker/Dockerfile.web 保持一致：test/ 引用仓库根 packages/*，next build 期间临时移开再恢复
  const webTestDir = path.join(webRoot, 'test');
  const webTestBackup = path.join(webRoot, '.test-ci-bak');
  let movedTest = false;
  if (existsSync(webTestDir)) {
    if (existsSync(webTestBackup)) rmSync(webTestBackup, { recursive: true, force: true });
    renameSync(webTestDir, webTestBackup);
    movedTest = true;
  }

  const buildEnv = {
    NODE_ENV: 'production',
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --max-old-space-size=4096`.trim(),
    NAVHUB_WEB_STANDALONE: '1',
    STORAGE_ADAPTER: 'http',
    NAVHUB_API_URL: 'http://127.0.0.1:8787',
    NAVHUB_HOME_CARDS_PER_GROUP: '4',
    NAVHUB_HOME_INITIAL_SSR_CATEGORIES: '2',
    NAVHUB_PUBLIC_URL: process.env.NAVHUB_PUBLIC_URL || 'https://www.58q8.com',
    NAVHUB_HSTS: process.env.NAVHUB_HSTS || '1',
    NAVHUB_VERSION: meta.version,
    NAVHUB_APP_VERSION: meta.version,
    NAVHUB_BUILD_SHA: meta.sha,
  };

  try {
    run('pnpm', ['--filter', 'navsphere', 'build'], buildEnv);
  } finally {
    if (movedTest && existsSync(webTestBackup)) {
      if (existsSync(webTestDir)) rmSync(webTestDir, { recursive: true, force: true });
      renameSync(webTestBackup, webTestDir);
    }
  }

  const standaloneRoot = path.join(webRoot, '.next', 'standalone');
  const standaloneWeb = path.join(standaloneRoot, 'apps', 'web');
  const standaloneNext = path.join(standaloneWeb, '.next');
  if (!existsSync(path.join(standaloneWeb, 'server.js'))) {
    throw new Error(`Standalone server.js not found at ${standaloneWeb}`);
  }

  // standalone 默认不含 .next/static 和 public，需显式拷入
  cpSync(path.join(webRoot, '.next', 'static'), path.join(standaloneNext, 'static'), {
    recursive: true,
    force: true,
  });
  cpSync(path.join(webRoot, 'public'), path.join(standaloneWeb, 'public'), {
    recursive: true,
    force: true,
  });

  // 清理构建缓存与类型目录，减小包体积
  for (const noisy of ['cache', 'types', 'dev']) {
    const p = path.join(standaloneNext, noisy);
    if (existsSync(p)) rmSync(p, { recursive: true, force: true });
  }

  // 静态预压缩（level 9 .gz，供 Nginx gzip_static on 直出）
  if (existsSync(path.join(ROOT, 'scripts', 'precompress-static.mjs'))) {
    run(process.execPath, [
      'scripts/precompress-static.mjs',
      path.join(standaloneNext, 'static'),
      path.join(standaloneWeb, 'public'),
    ]);
  }

  verifyWebFingerprints(standaloneNext);

  const tarPath = path.join(outDir, 'web-release.tar.gz');
  run('tar', ['-czf', tarPath, '-C', standaloneRoot, '.']);
  const mb = (statSync(tarPath).size / 1024 / 1024).toFixed(2);
  console.log(`[ci-build] Packaged ${tarPath} (${mb} MiB)`);
}

async function loadEsbuild() {
  try {
    return await import('esbuild');
  } catch {
    const pnpmDir = path.join(ROOT, 'node_modules', '.pnpm');
    if (existsSync(pnpmDir)) {
      const match = readdirSync(pnpmDir).find((d) => d.startsWith('esbuild@'));
      if (match) {
        const entry = path.join(pnpmDir, match, 'node_modules', 'esbuild', 'lib', 'main.js');
        if (existsSync(entry)) {
          const { pathToFileURL } = await import('node:url');
          return await import(pathToFileURL(entry).href);
        }
      }
    }
    throw new Error('Could not locate esbuild module in node_modules');
  }
}

/**
 * 校验 bundle 顶层静态 import 只含 node 内置与服务器备有的原生包。
 * 2026-12-24 both 部署 #333：external 误含纯 JS 包 onnxruntime-common，
 * esbuild 把其静态 import 提升到产物顶层，服务器 api 只有 main.mjs +
 * 原生包 node_modules，启动即 ERR_MODULE_NOT_FOUND、readiness 超时回滚。
 * node --check 只查语法拦不住缺包，故构建后解析顶层 import，缺包在 CI 红。
 */
function verifyBundleTopLevelImports(apiOut) {
  const allowed = new Set(['better-sqlite3', 'sqlite-vec', 'sqlite-vec-linux-x64']);
  const builtins = new Set(builtinModules);
  const text = readFileSync(apiOut, 'utf8');
  const specifiers = new Set();
  // esbuild 把 external/内置 import 分散排在产物各处（语义上全部提升到
  // 模块加载期执行），须全文件扫描行首 import/export-from。
  for (const line of text.split('\n')) {
    const m = line.match(/^(?:import|export)\b[^'"]*['"]([^'"]+)['"];?\s*$/);
    if (m) specifiers.add(m[1]);
  }
  const bad = [...specifiers].filter(
    (s) =>
      !s.startsWith('node:') &&
      !builtins.has(s) &&
      !builtins.has(s.split('/')[0]) &&
      !allowed.has(s),
  );
  if (bad.length > 0) {
    throw new Error(
      `API bundle top-level imports not available on server: ${bad.join(', ')} ` +
        '(pure-JS packages must be bundled, not external)',
    );
  }
  console.log(
    `[ci-build] Bundle top-level import check OK (${[...specifiers].join(', ')})`,
  );
}

async function buildApi(outDir) {
  console.log('\n[ci-build] === Building API Single-File Bundle ===');
  const esbuild = await loadEsbuild();
  const apiOut = path.join(outDir, 'api-main.mjs');
  const banner =
    "import { createRequire as __navhubCreateRequire } from 'node:module'; const require = __navhubCreateRequire(import.meta.url);";
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'apps', 'api', 'src', 'main.ts')],
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    outfile: apiOut,
    // external 只允许原生二进制包，与 apps/api bundle 脚本口径一致
    // （守卫 apps/api/test/bundle-config-guard.test.ts 同时钉住两处）。
    // onnxruntime-node 含 .node 原生库、经 requireFromHere 惰性加载；
    // onnxruntime-common 是纯 JS，必须打包（误 external 致部署 #333
    // 启动 ERR_MODULE_NOT_FOUND）；@navhub/core 为 workspace 包同样打包。
    external: [
      'better-sqlite3',
      'sqlite-vec',
      'sqlite-vec-linux-x64',
      'onnxruntime-node',
    ],
    banner: { js: banner },
    absWorkingDir: path.join(ROOT, 'apps', 'api'),
  });
  run(process.execPath, ['--check', apiOut]);
  verifyBundleTopLevelImports(apiOut);
  const mb = (statSync(apiOut).size / 1024 / 1024).toFixed(2);
  console.log(`[ci-build] Packaged ${apiOut} (${mb} MiB, syntax verified)`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = path.resolve(ROOT, opts.outDir);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const meta = getVersionAndSha();
  if (opts.target === 'both' || opts.target === 'web') {
    buildWeb(outDir, meta, opts.skipTypecheck);
  }
  if (opts.target === 'both' || opts.target === 'api') {
    await buildApi(outDir);
  }

  writeFileSync(
    path.join(outDir, 'release-manifest.json'),
    JSON.stringify(
      {
        version: meta.version,
        sha: meta.sha,
        shortSha: meta.shortSha,
        target: opts.target,
        builtAt: new Date().toISOString(),
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  console.log(`\n[ci-build] Done! Manifest written for v${meta.version} (${meta.shortSha})`);
}

main();
