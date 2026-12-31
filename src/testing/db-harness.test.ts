import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDatabaseClient } from "../infrastructure/db/client";
import { createTestDatabase } from "./db-harness";

describe("PostgreSQL integration test harness", () => {
  it("runs Drizzle migrations in isolated schemas, resets tables between cases, and drops schemas on teardown", async () => {
    const dbA = await createTestDatabase();
    const dbB = await createTestDatabase();

    try {
      expect(dbA.schemaName).not.toBe(dbB.schemaName);

      // Verify connectivity and that Drizzle migrations ran in each isolated schema
      expect(await dbA.client.checkConnection()).toEqual({ ok: true, value: undefined });

      const migrationsResult = await dbA.client.pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM "${dbA.schemaName}"."__drizzle_migrations"`,
      );
      expect(Number(migrationsResult.rows[0]?.count ?? "0")).toBeGreaterThanOrEqual(1);

      // Create an ephemeral table in both schemas to verify schema isolation and reset()
      await dbA.client.db.execute(
        sql`CREATE TABLE scratch_items (id SERIAL PRIMARY KEY, label TEXT NOT NULL)`,
      );
      await dbB.client.db.execute(
        sql`CREATE TABLE scratch_items (id SERIAL PRIMARY KEY, label TEXT NOT NULL)`,
      );

      await dbA.client.db.execute(sql`INSERT INTO scratch_items (label) VALUES ('from-a')`);
      await dbB.client.db.execute(sql`INSERT INTO scratch_items (label) VALUES ('from-b')`);

      const rowsA = await dbA.client.pool.query<{ label: string }>(
        "SELECT label FROM scratch_items",
      );
      const rowsB = await dbB.client.pool.query<{ label: string }>(
        "SELECT label FROM scratch_items",
      );
      expect(rowsA.rows.map((r) => r.label)).toEqual(["from-a"]);
      expect(rowsB.rows.map((r) => r.label)).toEqual(["from-b"]);

      // reset() truncates schema tables without touching the sibling schema or __drizzle_migrations
      await dbA.reset();

      const afterResetA = await dbA.client.pool.query<{ label: string }>(
        "SELECT label FROM scratch_items",
      );
      const afterResetB = await dbB.client.pool.query<{ label: string }>(
        "SELECT label FROM scratch_items",
      );
      expect(afterResetA.rows).toEqual([]);
      expect(afterResetB.rows.map((r) => r.label)).toEqual(["from-b"]);
    } finally {
      await dbA.teardown();
      await dbB.teardown();
    }

    // Confirm torn-down schema was removed from pg_namespace
    const verifier = await createTestDatabase();
    try {
      const checkDropped = await verifier.client.pool.query<{ nspname: string }>(
        "SELECT nspname FROM pg_namespace WHERE nspname = $1",
        [dbA.schemaName],
      );
      expect(checkDropped.rows).toEqual([]);
    } finally {
      await verifier.teardown();
    }
  });

  it("reports DATABASE_UNAVAILABLE when PostgreSQL is unreachable", async () => {
    const unreachable = createDatabaseClient({
      connectionString: "postgres://alaala:alaala@127.0.0.1:1/alaala_unreachable",
      connectionTimeoutMillis: 250,
    });

    try {
      const health = await unreachable.checkConnection();
      expect(health.ok).toBe(false);
      if (!health.ok) {
        expect(health.error.kind).toBe("DATABASE_UNAVAILABLE");
      }
    } finally {
      await unreachable.close();
    }
  });
});
