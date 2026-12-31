import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'vitest';
import { findBannedExtensionPaths } from './check-extensions.mjs';

const roots = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true });
});

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), 'navhub-check-extensions-'));
  roots.push(root);
  return root;
}

describe('check-extensions', () => {
  it('干净仓库根无回潮', () => {
    assert.deepEqual(findBannedExtensionPaths(tempRoot()), []);
  });

  it('按传入根目录判定，与 cwd 无关', () => {
    const root = tempRoot();
    mkdirSync(join(root, 'extensions'), { recursive: true });
    mkdirSync(join(root, 'apps/api/src/routes'), { recursive: true });
    writeFileSync(join(root, 'apps/api/src/routes/extension.ts'), 'export {}\n');
    assert.deepEqual(findBannedExtensionPaths(root), [
      'extensions',
      'apps/api/src/routes/extension.ts',
    ]);
  });
});
