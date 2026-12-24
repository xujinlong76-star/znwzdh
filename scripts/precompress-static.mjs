#!/usr/bin/env node
/**
 * 静态预压缩（2026-12-16 容量专项）。
 *
 * 服务器 nginx 无 Brotli 模块、gzip_comp_level 4，每请求现压
 * JS/CSS 吃 2 核 CPU。构建/打包期预生成 .gz（level 9），nginx
 * 开 gzip_static 后零 CPU 直出，wire 还比 level 4 现压更小。
 *
 * 2026-12-24 同批预生成 .br（brotli quality 11，打包期一次性
 * CPU 换最小 wire）：服务器装上 ngx_brotli 后 static location
 * 加 `brotli_static on;` 即可直出（见 DEPLOYMENT-RUNBOOK
 * §5.1）；未装模块前 .br 只是闲置文件，不影响现网 gzip 链。
 *
 * 用法：node scripts/precompress-static.mjs <dir> [<dir>...]
 * 典型：node scripts/precompress-static.mjs apps/web/.next/static apps/web/public
 * nginx 侧：static location 加 `gzip_static on;`（见 DEPLOYMENT-RUNBOOK）。
 */
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const COMPRESSIBLE = new Set([".js", ".css", ".svg", ".json", ".html", ".txt", ".xml", ".map"]);
const MIN_BYTES = 1024;

export function shouldPrecompress(name, size) {
  if (size < MIN_BYTES) return false;
  return COMPRESSIBLE.has(extname(name).toLowerCase());
}

export function precompressDir(dir) {
  let files = 0;
  let savedBytes = 0;
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.isFile()) continue;
      // 单 fd 打开后 fstat+读同一文件，避免 stat 后路径被换的竞态（CodeQL js/file-system-race）
      const fd = openSync(path, "r");
      let raw;
      try {
        if (!shouldPrecompress(entry.name, fstatSync(fd).size)) continue;
        raw = readFileSync(fd);
      } finally {
        closeSync(fd);
      }
      const gz = gzipSync(raw, { level: 9 });
      // 收益为负（不可压内容）不产出，避免 nginx 直出更大的文件
      if (gz.length >= raw.length) continue;
      writeFileSync(`${path}.gz`, gz);
      files += 1;
      savedBytes += raw.length - gz.length;
      // .br 同口径：收益为负不产出；savedBytes 只计 .gz 口径，
      // 避免同一文件双计收益（.br 收益在报告里单独说明）。
      const br = brotliCompressSync(raw, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
      });
      if (br.length < raw.length) writeFileSync(`${path}.br`, br);
    }
  };
  walk(dir);
  return { files, savedBytes };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error("用法: node scripts/precompress-static.mjs <dir> [<dir>...]");
    process.exit(1);
  }
  let totalFiles = 0;
  let totalSaved = 0;
  for (const dir of dirs) {
    const { files, savedBytes } = precompressDir(dir);
    console.log(`[precompress] ${dir}: ${files} 文件, 省 ${(savedBytes / 1024).toFixed(1)} KiB`);
    totalFiles += files;
    totalSaved += savedBytes;
  }
  console.log(`[precompress] 合计 ${totalFiles} 文件, 省 ${(totalSaved / 1024 / 1024).toFixed(2)} MiB`);
}
