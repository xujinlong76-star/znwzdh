/**
 * `check-public-asset-size.mjs` 的用例。
 *
 * 该脚本无导出、无参数（从 1b363e65 原样取回）：只认 `process.cwd()` 下的
 * `apps/web-overlay/public`，阈值写死在脚本内 LIMITS。因此这里分三层钉住它：
 *   1) 夹具端到端：临时目录当 cwd 跑子进程，超限判红、边界通过；
 *   2) 阈值文本断言：LIMITS 四个数（SVG 50 / 品牌图标 120 / .min.js gzip 50 /
 *      JSON 250）与 ci.yml:272-273 注释逐字一致，放宽阈值必须先改这份测试；
 *   3) 接线：登记表 + ci-defused 登记 + ci.yml 步骤三处一致，且虚假的
 *      `public-asset-size-unpushed` pre-push 登记已被删除（脚本无 --unpushed
 *      模式，`prepush-gates.mjs` 的 `planGates()` 里也从来没有这枚门禁）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const SCRIPT = resolve(ROOT, 'scripts', 'check-public-asset-size.mjs');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // Windows 上偶发 EBUSY：临时目录留给系统清理，不影响断言
    }
  }
});

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'navhub-asset-size-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'apps', 'web-overlay', 'public', 'brand-icons'), { recursive: true });
  return dir;
}

function writePublic(root: string, rel: string, body: string | Buffer): void {
  const abs = join(root, 'apps', 'web-overlay', 'public', rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, body, 'utf8');
}

function run(root: string): { code: number | null; out: string } {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** 确定性伪随机字节：gzip 压不下去，用于 .min.js gzip 超限夹具。 */
function incompressibleBytes(n: number): Buffer {
  const buf = Buffer.alloc(n);
  let x = 0x12345678;
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    buf[i] = x & 0xff;
  }
  return buf;
}

describe('阈值（LIMITS 与 ci.yml 注释一致，不许悄悄放宽）', () => {
  it('SVG 50 / 品牌图标 120 / .min.js gzip 50 / JSON 250', () => {
    const src = readFileSync(SCRIPT, 'utf8');
    expect(src).toContain('brandIconSvgKb: 50');
    expect(src).toContain('brandIconAnyKb: 120');
    expect(src).toContain('minJsGzipKb: 50');
    expect(src).toContain('jsonKb: 250');
    expect(src).toContain('apps/web-overlay/public');
  });
});

describe('夹具端到端', () => {
  it('小图标通过；50 KB 整的 SVG 是边界，通过', () => {
    const root = tempRoot();
    writePublic(root, 'brand-icons/small.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const r = run(root);
    expect(r.code).toBe(0);
    expect(r.out).toContain('0 项超限');

    writePublic(root, 'brand-icons/edge.svg', Buffer.alloc(50 * 1024, 0x61));
    expect(run(root).code).toBe(0);
  });

  it('brand-icons 下超 50 KB 的 SVG 判红并点名文件', () => {
    const root = tempRoot();
    writePublic(root, 'brand-icons/big.svg', Buffer.alloc(60 * 1024, 0x61));
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toContain('brand-icons/big.svg');
    expect(r.out).toContain('60 KB > 50 KB');
  });

  it('非 brand-icons 的大 SVG 不受 50 KB 图标限', () => {
    const root = tempRoot();
    writePublic(root, 'other/big.svg', Buffer.alloc(60 * 1024, 0x61));
    expect(run(root).code).toBe(0);
  });

  it('brand-icons 下超 120 KB 的非 SVG 判红', () => {
    const root = tempRoot();
    writePublic(root, 'brand-icons/big.png', Buffer.alloc(130 * 1024, 0));
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toContain('130 KB > 120 KB');
  });

  it('.min.js 按 gzip 体积判：60 KB 不可压缩脚本判红', () => {
    const root = tempRoot();
    writePublic(root, 'app.min.js', incompressibleBytes(60 * 1024));
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toContain('gzip > 50 KB');
  });

  it('超 250 KB 的 JSON 判红', () => {
    const root = tempRoot();
    writePublic(root, 'data.json', Buffer.alloc(260 * 1024, 0x20));
    const r = run(root);
    expect(r.code).toBe(1);
    expect(r.out).toContain('260 KB > 250 KB');
  });
});

describe('仓库现状', () => {
  it('当前 public/ 全量扫描通过（cnki.svg 已压到 36.9 KB）', () => {
    expect(existsSync(SCRIPT)).toBe(true);
    const r = run(ROOT);
    expect(r.code).toBe(0);
    expect(r.out).toContain('0 项超限');
  });
});

describe('接线', () => {
  it('登记表 + ci-defused 登记 + ci.yml 步骤三处一致', () => {
    const registry = JSON.parse(readFileSync(resolve(ROOT, 'scripts', 'gates.json'), 'utf8'));
    const gate = registry.gates.find((g: { name: string }) => g.name === 'public-asset-size');
    expect(gate).toBeDefined();
    expect(gate.test).toBe('scripts/check-public-asset-size.test.ts');
    expect(gate.job).toBe('test-web');

    const defused = readFileSync(resolve(ROOT, 'scripts', 'lib', 'ci-defused.mjs'), 'utf8');
    expect(defused).toContain('web-public-asset-size');

    const ci = readFileSync(resolve(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toContain('node scripts/check-public-asset-size.mjs');
    expect(ci).toContain('id: web-public-asset-size');
  });

  it('虚假的 public-asset-size-unpushed 登记已删：脚本无 --unpushed 模式，planGates 里也没有它', () => {
    const registry = JSON.parse(readFileSync(resolve(ROOT, 'scripts', 'gates.json'), 'utf8'));
    expect(registry.gates.find((g: { name: string }) => g.name === 'public-asset-size-unpushed')).toBeUndefined();

    const src = readFileSync(SCRIPT, 'utf8');
    expect(src).not.toContain('--unpushed');
    const prepush = readFileSync(resolve(ROOT, 'scripts', 'prepush-gates.mjs'), 'utf8');
    expect(prepush).not.toContain('public-asset-size');
  });
});
