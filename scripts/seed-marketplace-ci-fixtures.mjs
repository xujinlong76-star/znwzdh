#!/usr/bin/env node
/** Extend the normal CI seeds to a fixed 77 published plugins in the disposable ISR database. */
import { lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute } from "node:path";
import { seedPluginDefs } from "../apps/api/src/seed-plugins.ts";
import { validateAndCleanPluginManifest } from "../packages/core/src/plugin-manifest.ts";
import { openDb, Repository } from "../packages/store/src/index.ts";

const target = 77;
const sqlitePath = process.env.NAVHUB_SQLITE_PATH;
if (process.env.NAVHUB_ISR_FIXTURE_DB !== "1" || !sqlitePath || !isAbsolute(sqlitePath)) {
  throw new Error("Marketplace fixtures require NAVHUB_ISR_FIXTURE_DB=1 and an explicit temporary SQLite file.");
}
const parent = dirname(sqlitePath);
if (
  basename(sqlitePath) !== "preview.sqlite" ||
  !/^navhub-market-ci\.[A-Za-z0-9]+$/.test(basename(parent)) ||
  realpathSync(dirname(parent)) !== realpathSync(process.env.RUNNER_TEMP || tmpdir()) ||
  lstatSync(parent).isSymbolicLink() ||
  !lstatSync(sqlitePath).isFile()
) {
  throw new Error("Refusing to write outside the migrated navhub-market-ci.* temporary SQLite file.");
}

const source = seedPluginDefs()
  .filter((def) => def.status === "published")
  .map((def) => validateAndCleanPluginManifest(def.manifest))
  .filter((entry) => entry.ok && entry.manifest.kind !== "bundle");
if (!source.length) throw new Error("Marketplace fixture requires at least one valid published seed manifest.");

const db = await openDb({ dialect: "sqlite", sqlitePath });
const repo = new Repository(db);
const actor = { actor: "marketplace-ci-fixtures", actorKind: "system" };
try {
  const existing = await repo.listPlugins({ status: "published", limit: 100 });
  if (existing.total > target) {
    throw new Error(`Normal seed count ${existing.total} exceeds benchmark size ${target}; recalibrate the fixture explicitly.`);
  }
  for (let index = existing.total; index < target; index++) {
    const base = source[index % source.length].manifest;
    const suffix = ` · CI 验收 ${index + 1}`;
    const slug = `marketplace-ci-fixture-${String(index + 1).padStart(3, "0")}`;
    await repo.createPlugin({
      slug, source: "seed", author: "CI fixture", authorKind: "seed", status: "published",
      manifest: { ...base, name: base.name.slice(0, 100 - suffix.length) + suffix },
    }, actor);
  }
  const result = await repo.listPlugins({ status: "published", limit: 100 });
  if (result.total !== target || new Set(result.items.map((item) => item.slug)).size !== target) {
    throw new Error(`Expected ${target} unique published marketplace fixtures, got ${result.total}.`);
  }
  console.log(`Marketplace fixture: ${result.total} published plugins (${target - existing.total} synthetic).`);
} finally {
  await db.close();
}
