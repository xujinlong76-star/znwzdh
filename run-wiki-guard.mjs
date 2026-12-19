import './patch-child-process.mjs';
import { startVitest } from 'vitest/node';

const vitest = await startVitest('test', ['docs/wiki-truth.test.ts'], {
  config: false,
  include: ['docs/**/*.test.ts'],
  watch: false,
  pool: 'threads',
});

await vitest.close();

// 用例都写在 describe() 内：顶层 task 是 suite，真正结果在叶子 test。
// 必须递归遍历 suites，否则 failedTests 恒 0、退出码恒 0（恒绿门禁）。
function walkTests(tasks, out) {
  for (const t of tasks || []) {
    if (t.type === 'test') {
      out.push(t);
    } else if (Array.isArray(t.tasks) && t.tasks.length > 0) {
      walkTests(t.tasks, out);
    }
  }
  return out;
}

const tests = walkTests(vitest.state.getFiles(), []);
const failedTests = tests.filter((t) => t.result && t.result.state === 'fail').length;
const passedTests = tests.filter((t) => t.result && t.result.state === 'pass').length;
console.log(`guard result: passed=${passedTests} failed=${failedTests} total=${tests.length}`);
// 一个用例都没跑到同样视为失败（防假绿）
process.exitCode = failedTests > 0 || tests.length === 0 ? 1 : 0;
