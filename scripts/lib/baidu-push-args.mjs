/**
 * 百度推送入口参数解析（fail-closed，#844）。
 *
 * 历史坑：旧解析只认 `--name=value`，空格形式 `--urls-file urls.txt`
 * 被静默忽略后回落全量 sitemap——带 --push 时烧当日配额推错清单；
 * `--urls-file=` 空值、`--base` 空格形式、未知参数同样静默。
 * 现在任何不认识/形式不对/空值/重复的参数都在取数与推送前抛错，
 * 入口以 exit 2 退出。报错只报参数名不报值，避免误传的 token 进日志。
 */

const VALUE_FLAGS = new Set(["base", "urls-file"]);
const BOOL_FLAGS = new Set(["push"]);

export function parseBaiduPushArgs(argv) {
  const values = new Map();
  let push = false;
  for (const arg of argv) {
    if (typeof arg !== "string" || !arg.startsWith("--") || arg === "--") {
      throw new Error("未知位置参数（只接受 --push / --base=<origin> / --urls-file=<path>）");
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (BOOL_FLAGS.has(name)) {
      if (eq !== -1) throw new Error(`--${name} 是开关参数，不接受 =值`);
      if (push) throw new Error(`--${name} 重复给出`);
      push = true;
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      if (eq === -1) {
        throw new Error(`--${name} 必须用等号形式 --${name}=<值>（空格形式会被误读为全量推送）`);
      }
      const value = arg.slice(eq + 1);
      if (!value.trim()) throw new Error(`--${name}= 值为空，拒绝回落默认`);
      if (values.has(name)) throw new Error(`--${name} 重复给出`);
      values.set(name, value);
      continue;
    }
    throw new Error(`未知参数 --${name}（只接受 --push / --base=<origin> / --urls-file=<path>）`);
  }
  return {
    push,
    base: values.get("base") ?? null,
    urlsFile: values.get("urls-file") ?? null,
  };
}
