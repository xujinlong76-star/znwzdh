import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';

// 执行实际 detect 步骤，不另写一份分类器。用树对象构造换行路径，不依赖 OS 文件名限制。
const yaml = readFileSync('.github/workflows/ci.yml', 'utf8').replaceAll('\r', '');
const detect = /\n        id: detect\n[\s\S]*?\n        run: \|\n((?:          .*\n)+)/.exec(yaml);
if (!detect) throw new Error('changes.detect.run missing');
const script = detect[1].replace(/^          /gm, '');
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const cwd = mkdtempSync(join(tmpdir(), 'ci-docs-'));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.startsWith('GIT_')) delete env[name];
const git = (...args: string[]) => execFileSync('git', args, { cwd, env, input: '', encoding: 'utf8' }).trim();
git('init', '-q');
git('config', 'core.quotePath', 'true');
const blob = git('hash-object', '-w', '--stdin');
function tree(...paths: string[]) {
  git('read-tree', '--empty');
  for (const path of paths) git('update-index', '--add', '--cacheinfo', '100644', blob, path);
  return git('write-tree');
}
function unusual(name: string) {
  return execFileSync('git', ['mktree', '-z'], {
    cwd, env, input: '100644 blob ' + blob + '\t' + name + '\0', encoding: 'utf8',
  }).trim();
}
const empty = tree();
const docs = tree('docs/中文 说明.md', '变更.md');
let seq = 0;
function run(base: string, head: string, event = 'pull_request') {
  const file = `out-${++seq}`;
  const proc = spawnSync(bash, ['-eo', 'pipefail', '-c', script], {
    cwd, encoding: 'utf8', timeout: 10000,
    env: { ...env, GITHUB_OUTPUT: file, EVENT_NAME: event, BASE_SHA: base, HEAD_SHA: head },
  });
  if (proc.error) throw proc.error;
  return [proc.status, existsSync(join(cwd, file)) ? readFileSync(join(cwd, file), 'utf8').trim() : ''];
}

it('中文纯文档只跑文档检查', () => expect(run(empty, docs)).toEqual([0, 'docs_only=true']));
it.each([
  ['混合', empty, tree('文档.md', 'src/实现.ts')],
  ['代码改名为文档', tree('src/实现.ts'), tree('文档.md')],
  ['换行', empty, unusual('前.ts\n后.md')],
  ['引号', empty, unusual('有"引号.md')],
  ['空差异', docs, docs],
  ['非 PR', empty, docs, 'push'],
])('%s 必须全量', (_, base, head, event) => expect(run(base, head, event)).toEqual([0, 'docs_only=false']));
it('diff 失败不写分类结果', () => expect(run(empty, 'bad-ref')).toEqual([1, '']));
