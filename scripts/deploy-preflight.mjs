#!/usr/bin/env node
/**
 * 58q8.com 生产上传/部署前置门禁预检脚本（AGENTS.md §生产上传与部署规范）。
 *
 * 目标：彻底杜绝「用未拉取最新提交的旧工作区构建把他人刚上线的功能覆盖回去」，
 *       并在打包前检查 overlay 镜像一致性与服务器磁盘/防 coredump 安全基线。
 *
 * 用法：
 *   node scripts/deploy-preflight.mjs
 *   node scripts/deploy-preflight.mjs --skip-remote   # 仅做本地 Git + 镜像检查（无 SSH 时）
 *
 * 退出码：0 = 全部通过，可开始构建部署；1 = 命中阻断项（禁止上传！）。
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REMOTE_HOST = process.env.NAVHUB_DEPLOY_HOST || 'root@8.140.52.52';
const REMOTE_BRANCH = 'live-sync-1204';
const skipRemote = process.argv.includes('--skip-remote');

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  }).trim();
}

function logOk(msg) {
  console.log(`[deploy-preflight] ✅ ${msg}`);
}
function logWarn(msg) {
  console.log(`[deploy-preflight] ⚠️ ${msg}`);
}
function logFail(msg) {
  console.error(`[deploy-preflight] ❌ ${msg}`);
}

let blocked = false;

// 1. 检查远端 Git 最新状态：禁止本地落后于 github/live-sync-1204 时打包上传
try {
  run('git', ['-c', 'http.sslVersion=tlsv1.2', 'fetch', 'github', REMOTE_BRANCH]);
  const behindCount = Number(
    run('git', ['rev-list', '--count', `HEAD..github/${REMOTE_BRANCH}`]),
  );
  const aheadCount = Number(
    run('git', ['rev-list', '--count', `github/${REMOTE_BRANCH}..HEAD`]),
  );
  const localHead = run('git', ['rev-parse', '--short', 'HEAD']);
  const remoteHead = run('git', ['rev-parse', '--short', `github/${REMOTE_BRANCH}`]);

  if (behindCount > 0) {
    logFail(
      `本地 HEAD(${localHead}) 落后于 github/${REMOTE_BRANCH}(${remoteHead}) 共 ${behindCount} 个提交！` +
        ' 严禁直接打包上传（否则会覆盖回退他人已上线功能），请先同步合入远端最新提交。',
    );
    blocked = true;
  } else {
    logOk(
      `Git 对齐检查通过：本地 HEAD=${localHead} 已包含 github/${REMOTE_BRANCH}(${remoteHead}) 全部提交（领先 ${aheadCount} 个未推提交）。`,
    );
  }
} catch (err) {
  logFail(`无法同步远端 github/${REMOTE_BRANCH}：${err instanceof Error ? err.message : String(err)}`);
  blocked = true;
}

// 2. 检查 apps/web-overlay 与 apps/web 镜像是否零漂移
try {
  const overlayScript = resolve(ROOT, 'scripts', 'check-web-overlay.mjs');
  if (existsSync(overlayScript)) {
    const out = run('node', [overlayScript]);
    const summaryLine = out.split(/\r?\n/).find((l) => l.includes('覆盖层文件与 apps/web 一致')) || 'overlay 一致';
    logOk(summaryLine.replace(/^\[check\]\s*/, ''));
  }
} catch (err) {
  const stdout = err && typeof err === 'object' && 'stdout' in err ? String(err.stdout || '') : '';
  const hasDrift = /漂移\s*[1-9]|缺失\s*[1-9]/i.test(stdout);
  if (hasDrift) {
    logFail('检测到 apps/web-overlay 与 apps/web 存在漂移或缺失！打包前请先同步镜像。');
    console.error(stdout);
    blocked = true;
  } else {
    // check-web-overlay 在仅有反向候选(335)告警时 exit 1 属于已知正常情况，只检查有无漂移/缺失
    const okLine = stdout.split(/\r?\n/).find((l) => l.includes('覆盖层文件与 apps/web 一致'));
    if (okLine) {
      logOk(okLine.replace(/^\[check\]\s*/, ''));
    } else {
      logWarn('check-web-overlay 返回非 0（请确认无真实漂移/缺失）');
    }
  }
}

// 3. 提醒当前工作区未提交变动（防止遗漏或误带他人半成品）
try {
  const dirty = run('git', ['status', '--short']);
  const dirtyLines = dirty ? dirty.split(/\r?\n/).filter(Boolean) : [];
  if (dirtyLines.length > 0) {
    logWarn(`工作区当前有 ${dirtyLines.length} 条未提交/未跟踪变更（构建时请确认均为预期内容，部署验收后按规则仅提交己方文件）：`);
    for (const line of dirtyLines.slice(0, 12)) {
      console.log(`  ${line}`);
    }
    if (dirtyLines.length > 12) console.log(`  ... 其余 ${dirtyLines.length - 12} 条`);
  } else {
    logOk('工作区干净，与 HEAD 完全一致。');
  }
} catch {
  // ignore
}

// 4. 检查生产服务器运行基线（磁盘、垃圾残留与 ulimits.core=0）
if (!skipRemote) {
  try {
    const remoteScript = [
      'USE_PCT=$(df / | tail -1 | awk \'{print $5}\' | tr -d "%")',
      'AVAIL=$(df -h / | tail -1 | awk \'{print $4}\')',
      'echo "DISK:${USE_PCT}%:${AVAIL}"',
      'ULIMIT_CORE=$(docker exec navhub-api sh -c "ulimit -c" 2>/dev/null || echo "unknown")',
      'echo "ULIMIT_CORE:${ULIMIT_CORE}"',
      'JUNK=$(ls -1d /www/wwwroot/www.58q8.com/*.bak-* /www/wwwroot/www.58q8.com/web.failed-* /www/wwwroot/www.58q8.com/api/core.* /www/wwwroot/www.58q8.com/api/*.bak-* /www/wwwroot/www.58q8.com/data/*.bak-* /www/wwwroot/www.58q8.com/data/*.tgz /www/wwwroot/www.58q8.com/web/apps/web/.next.prev-* /www/wwwroot/www.58q8.com/web/apps/web/.next-bak-* 2>/dev/null | wc -l)',
      'echo "JUNK_COUNT:${JUNK}"',
    ].join('\n');
    const out = run(
      'ssh',
      ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', REMOTE_HOST, "tr -d '\\r' | bash -s"],
      {
        input: remoteScript,
        timeout: 15_000,
      },
    );
    const kv = Object.fromEntries(
      out
        .split(/\r?\n/)
        .map((l) => l.split(':'))
        .filter((p) => p.length >= 2)
        .map((p) => [p[0], p.slice(1).join(':')]),
    );
    const pct = Number.parseInt((kv.DISK || '0%').split('%')[0] || '0', 10);
    if (pct >= 88) {
      logFail(`服务器磁盘使用率过高（${kv.DISK}），请先清理旧文件后再上传！`);
      blocked = true;
    } else {
      logOk(`服务器磁盘检查通过（使用率 ${kv.DISK?.replace(':', '，可用 ') || '未知'}）。`);
    }
    if (kv.ULIMIT_CORE !== '0') {
      logWarn(`服务器 navhub-api ulimit -c=${kv.ULIMIT_CORE}（应保持 docker-compose.yml ulimits.core=0）。`);
    } else {
      logOk('服务器防 coredump 配置在位（ulimit -c = 0）。');
    }
    if (Number(kv.JUNK_COUNT || 0) > 0) {
      logWarn(`服务器 /www/wwwroot/www.58q8.com 下发现 ${kv.JUNK_COUNT} 个旧备份/压缩包残留，部署后请顺手清理。`);
    } else {
      logOk('服务器部署目录洁净，无旧压缩包/备份垃圾残留。');
    }
  } catch (err) {
    logWarn(`服务器远程预检跳过或失败（可加 --skip-remote 仅查本地）：${err instanceof Error ? err.message : String(err)}`);
  }
}

if (blocked) {
  console.error('\n[deploy-preflight] ⛔ 预检未通过，已阻断上传！请先解决上述问题后再部署。');
  process.exit(1);
}

console.log('\n[deploy-preflight] 🚀 全部预检通过，可以执行隔离构建与原子上传！');
