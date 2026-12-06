// 项 4 前置验证 v2：去掉 TS 类型标注后再取函数体，确认 accentVars 能解析出 system-blue 的三值
import { readFileSync } from 'node:fs';

const CSS = 'apps/web-overlay/src/styles/globals.css';
const full = readFileSync(CSS, 'utf8');

// 复刻 blockBody 语义（与测试文件同逻辑，去 TS 标注）
function blockBody(css, openRe) {
  const m = openRe.exec(css);
  if (!m) return null;
  const open = css.indexOf('{', m.index + m[0].length - 1);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return null;
}
const parseVars = (body) => {
  const out = new Map();
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out.set(m[1], m[2].trim());
  return out;
};

const results = {};
for (const name of ['sky', 'system-blue', 'latte']) {
  const re = new RegExp(`:root\\[data-accent="${name}"\\][^{]*\\{`);
  const body = blockBody(full, re);
  const vars = body ? parseVars(body) : new Map();
  results[name] = {
    matched: !!body,
    bodyLen: body ? body.length : 0,
    keys: [...vars.keys()],
    primary: vars.get('primary') ?? null,
    primaryForeground: vars.get('primary-foreground') ?? null,
    ring: vars.get('ring') ?? null,
  };
}
console.log(JSON.stringify(results, null, 2));

// 深色块
const dark = {};
for (const name of ['sky', 'system-blue']) {
  const re = new RegExp(`\\.dark\\[data-accent="${name}"\\][^{]*\\{`);
  const body = blockBody(full, re);
  const vars = body ? parseVars(body) : new Map();
  dark[name] = { matched: !!body, keys: [...vars.keys()] };
}
console.log('DARK:', JSON.stringify(dark, null, 2));
