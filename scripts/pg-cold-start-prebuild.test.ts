import { describe, expect, it } from "vitest";
import { openDb } from "../packages/store/src/driver.ts";
import {
  BUILTIN_MIGRATIONS,
  expectedMigrationChecksum,
  getMigrationLedger,
  runVersionedMigrations,
} from "../packages/store/src/migrations/schema-migrations.ts";

const connectionString = process.env.NAVHUB_TEST_DATABASE_URL;

describe("PostgreSQL cold-start prebuild (Vitest/esbuild runtime)", () => {
  it.skipIf(!connectionString)(
    "prebuilds once, records every builtin migration, and remains idempotent",
    async () => {
      const db = await openDb({ dialect: "pg", databaseUrl: connectionString! });
      try {
        const ledger = await getMigrationLedger(db);
        const byVersion = new Map(ledger.map((row) => [row.version, row]));
        expect(byVersion.size).toBe(ledger.length);

        for (const migration of BUILTIN_MIGRATIONS) {
          const record = byVersion.get(migration.version);
          expect(record, `missing migration ledger row: ${migration.version}`).toBeDefined();
          expect(record!.name).toBe(migration.name);
          expect(record!.checksum).toBe(expectedMigrationChecksum(migration));
        }

        const secondPass = await runVersionedMigrations(db);
        expect(secondPass.applied).toEqual([]);
        expect(secondPass.deferred).toEqual([]);
        expect(secondPass.skipped.length).toBeGreaterThanOrEqual(BUILTIN_MIGRATIONS.length);
      } finally {
        await db.close();
      }
    },
    60_000,
  );
});
