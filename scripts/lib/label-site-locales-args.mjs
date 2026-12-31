/**
 * label-site-locales CLI 参数解析（纯函数，fail-closed）。
 *
 * 旧 arg() 只认空格形式且静默回落默认值：
 * - `--limit=5` 被忽略，回落 1294；
 * - `--limit abc` → NaN → slice(0, NaN) = []，空 pilot 仍 exit 0 假成功；
 * - `--limit -5` 负数 slice 静默截尾；
 * - `--out-dir` 缺值回落空串，不落盘却报成功；
 * - 未知参数静默忽略，拼错等于没写。
 * 这里一律抛错，由入口 exit 2，绝不回落。
 */

export const LABEL_SITE_LOCALES_DEFAULTS = {
  input: "apps/web-overlay/src/navsphere/content/navigation.json",
  existing: "",
  "out-dir": "",
  batch: "pilot-1294",
  limit: "1294",
};

const KNOWN = new Set([...Object.keys(LABEL_SITE_LOCALES_DEFAULTS), "checked-at"]);

function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * @param {string[]} argv process.argv.slice(2)
 * @param {string} today 默认 checked-at（YYYY-MM-DD），注入以便测试
 * @returns {{inputPath:string, existingPath:string, outDir:string,
 *   batchId:string, limit:number, checkedAt:string}}
 */
export function parseLabelSiteLocalesArgs(argv, today) {
  const values = { ...LABEL_SITE_LOCALES_DEFAULTS, "checked-at": today };
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--") || token === "--") {
      throw new Error(`未知参数：${token}（只接受 --name value 或 --name=value）`);
    }
    const eq = token.indexOf("=");
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (!KNOWN.has(name)) throw new Error(`未知参数：--${name}`);
    if (seen.has(name)) throw new Error(`参数重复：--${name}`);
    seen.add(name);
    let value;
    if (eq >= 0) {
      value = token.slice(eq + 1);
    } else {
      value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`参数 --${name} 缺值`);
      }
      i += 1;
    }
    if (value.trim() === "") throw new Error(`参数 --${name} 不能为空`);
    values[name] = value;
  }
  if (!/^[1-9]\d*$/.test(values.limit) || !Number.isSafeInteger(Number(values.limit))) {
    throw new Error(`--limit 必须是正整数，收到：${values.limit}`);
  }
  if (!isRealDate(values["checked-at"])) {
    throw new Error(`--checked-at 必须是真实日期 YYYY-MM-DD，收到：${values["checked-at"]}`);
  }
  return {
    inputPath: values.input,
    existingPath: values.existing,
    outDir: values["out-dir"],
    batchId: values.batch,
    limit: Number(values.limit),
    checkedAt: values["checked-at"],
  };
}
