/**
 * 守卫：MCP create_site 的 AI 富化必须走 callLlm 治理层。
 * 直接 node 跑（本机 vitest spawn EPERM）。修复前红、修复后绿。
 */
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = (rel) => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const checks = [
  ['AppContext 装配 resolveLlm 宿主钩子', () => assert.match(read('apps/api/src/context.ts'), /resolveLlm:\s*(?:async\s*)?\(identity\)/)],
  ['AppContext 装配 enrichLlmCall 宿主钩子', () => assert.match(read('apps/api/src/context.ts'), /enrichLlmCall:\s*\(resolved/)],
  ['McpHostContext 声明 enrichLlmCall', () => assert.match(read('packages/mcp/src/host-context.ts'), /enrichLlmCall\?:\s*\(/)],
  ['create_site 把 llmCall 注入 enrichUrl', () => {
    const src = read('packages/mcp/src/handlers/sites.ts');
    assert.match(src, /ctx\.enrichLlmCall\(resolved/);
    assert.match(src, /llmCall:\s*llmCall/);
  }],
];
let failed = 0;
for (const [name, fn] of checks) {
  try { fn(); console.log('PASS  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name + ' :: ' + String(e.message).slice(0,180)); }
}
console.log('GUARD ' + (checks.length - failed) + '/' + checks.length + ' passed');
process.exit(failed ? 1 : 0);