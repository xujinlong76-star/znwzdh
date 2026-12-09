#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { setTimeout } from 'node:timers/promises';

// Configuration
const API_PORT = process.env.NAVHUB_API_PORT || 8787;
const WEB_PORT = process.env.NAVHUB_WEB_PORT || 3100;
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const API_CWD = resolve(ROOT, 'apps/api');
const WEB_CWD = resolve(ROOT, 'apps/web');
const NEXT_BIN = resolve(WEB_CWD, 'node_modules/next/dist/bin/next');

// Helper: detect if a port is in use by attempting a HEAD request
async function isPortInUse(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(1000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Helper: wait for health endpoint to respond
async function waitForHealth(port, maxAttempts = 30) {
  const healthUrl = `http://127.0.0.1:${port}/api/health`;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const body = await res.text();
        console.log(`\x1b[32m[health] :${port} 就绪（第 ${attempt} 次探测）\x1b[0m`);
        return { ok: true, status: res.status, response: body };
      }
      lastError = new Error(`HTTP ${res.status}`);
    } catch (e) {
      lastError = e;
    }
    await setTimeout(200);
  }
  throw new Error(`健康检查失败 :${port}（${maxAttempts} 次，最后错误：${lastError?.message}）`);
}

// Helper: kill only the process this script spawned
function killProcess(proc, name) {
  if (!proc || proc.killed) return;
  try {
    proc.kill('SIGTERM');
    setTimeout(() => {
      if (!proc.killed) proc.kill('SIGKILL');
    }, 2000).unref?.();
  } catch (e) {
    console.error(`清理 ${name}(pid=${proc.pid}) 失败: ${e.message}`);
  }
}

// Clear Next.js cache (optional but helpful)
function clearCache() {
  const cacheDir = resolve(WEB_CWD, '.next/cache');
  if (existsSync(cacheDir)) {
    console.log('Clearing Next.js cache...');
    rmSync(cacheDir, { recursive: true, force: true });
    mkdirSync(cacheDir, { recursive: true });
  }
}

// Main execution flow
async function main() {
  console.log('🚀 Starting dev-local script...');
  console.log(`Checking ports: API ${API_PORT}, Web ${WEB_PORT}`);

  // Detect existing services
  const apiInUse = await isPortInUse(API_PORT);
  const webInUse = await isPortInUse(WEB_PORT);
  console.log(`API ${apiInUse ? 'already in use' : 'free'}, Web ${webInUse ? 'already in use' : 'free'}`);

  // Clear cache directory (helps avoid stale builds)
  clearCache();

  // Start API process
  console.log('Starting API...');
  const apiProc = spawn(process.execPath, ['src/main.ts'], {
    cwd: API_CWD,
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: String(API_PORT),
      NAVHUB_PUBLIC_URL: `http://localhost:${WEB_PORT}`,
      NAVHUB_SQLITE_PATH: process.env.NAVHUB_SQLITE_PATH ?? resolve(ROOT, 'data/navhub.db'),
    },
  });

  // Start Web process
  console.log('Starting Web...');
  const webProc = spawn(process.execPath, [NEXT_BIN, 'dev', '-p', String(WEB_PORT)], {
    cwd: WEB_CWD,
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: String(WEB_PORT),
      NAVHUB_STORAGE_BASE_URL: `http://127.0.0.1:${API_PORT}`,
      NAVHUB_SITE_URL: `http://localhost:${WEB_PORT}`,
    },
  });

  // Monitor process exits
  const processes = { api: apiProc, web: webProc };
  const exitPromises = Object.entries(processes).map(([name, proc]) => {
    return new Promise((resolve) => {
      proc.on('exit', (code) => {
        console.log(`\x1b[31m[${name}] exited with code ${code}\x1b[0m`);
        resolve({ name, code });
      });
    });
  });

  // Wait for both health checks
  try {
    const apiHealth = await waitForHealth(API_PORT);
    const webHealth = await waitForHealth(WEB_PORT);
    console.log('\x1b[32m✅ Both services healthy!\x1b[0m');
    console.log('API health response:', apiHealth.response);
    console.log('Web health response:', webHealth.response);
    console.log('Script completed successfully');
    process.exit(0);
  } catch (error) {
    console.error('❌ Health check failed:', error.message);
    // Rollback: kill processes
    killProcess(apiProc, 'api');
    killProcess(webProc, 'web');
    console.log('Script failed with exit code 1');
    process.exit(1);
  }
}

// Graceful shutdown handling
process.on('SIGINT', () => {
  console.log('Received SIGINT, shutting down...');
  killProcess(apiProc, 'api');
  killProcess(webProc, 'web');
  process.exit(130);
});

process.on('SIGTERM', () => {
  console.log('Received SIGTERM, shutting down...');
  killProcess(apiProc, 'api');
  killProcess(webProc, 'web');
  process.exit(143);
});

// Run main if not imported
if (import.meta?.url === import.meta?.url) {
  main().catch((e) => {
    console.error('Unhandled error:', e);
    process.exit(1);
  });
}
