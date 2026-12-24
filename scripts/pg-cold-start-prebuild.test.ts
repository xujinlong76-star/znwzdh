import { afterAll, describe, expect, it } from "vitest";
import { openDb } from "../packages/store/src/driver.ts";

const connectionString = process.env.NAVHUB_TEST_DATABASE_URL;

describe("PostgreSQL cold-start prebuild", () => {
  it.skipIf(!connectionString)(
    "serially provisions schema and versioned migrations in the Vitest/esbuild runtime",
    async () => {
      const db = await openDb({ dialect: "pg", databaseUrl: connectionString! });
      try {
        const ledger = await db.pg!.query(
          "SELECT version, name, checksum FROM _schema_migrations ORDER BY version ASC",
        );
        expect(ledger.rows.length).toBeGreaterThan(0);
        const versions = ledger.rows.map((row) => String((row as { version: unknown }).version));
        expect(new Set(versions).size).toBe(versions.length);
      } finally {
        await db.close();
      }
    },
  );
});
