import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDatabaseClient } from "../infrastructure/db/client";
import { createTestDatabase } from "./db-harness";

describe("PostgreSQL integration test harness", () => {
  it("isolates parallel databases including public enums and foreign keys, resets tables, and drops databases on teardown", async () => {
    const dbA = await createTestDatabase();
    const dbB = await createTestDatabase();

    try {
      expect(dbA.databaseName).not.toBe(dbB.databaseName);
      expect(await dbA.client.checkConnection()).toEqual({ ok: true, value: undefined });

      const migrationsResult = await dbA.client.pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM "drizzle"."__drizzle_migrations"',
      );
      expect(Number(migrationsResult.rows[0]?.count ?? "0")).toBeGreaterThanOrEqual(1);

      // Exercise Drizzle-generated DDL shapes: public-qualified enums and public-qualified foreign keys.
      for (const instance of [dbA, dbB]) {
        await instance.client.db.execute(
          sql`CREATE TYPE "public"."sample_status" AS ENUM ('active', 'archived')`,
        );
        await instance.client.db.execute(
          sql`CREATE TABLE "parent_items" (id SERIAL PRIMARY KEY, status "sample_status" NOT NULL)`,
        );
        await instance.client.db.execute(
          sql`CREATE TABLE "child_items" (
            id SERIAL PRIMARY KEY,
            parent_id INTEGER NOT NULL REFERENCES "public"."parent_items"("id") ON DELETE CASCADE,
            label TEXT NOT NULL
          )`,
        );
      }

      await dbA.client.db.execute(sql`INSERT INTO "parent_items" (status) VALUES ('active')`);
      await dbA.client.db.execute(
        sql`INSERT INTO "child_items" (parent_id, label) VALUES (1, 'from-a')`,
      );
      await dbB.client.db.execute(sql`INSERT INTO "parent_items" (status) VALUES ('archived')`);
      await dbB.client.db.execute(
        sql`INSERT INTO "child_items" (parent_id, label) VALUES (1, 'from-b')`,
      );

      const rowsA = await dbA.client.pool.query<{ label: string }>("SELECT label FROM child_items");
      const rowsB = await dbB.client.pool.query<{ label: string }>("SELECT label FROM child_items");
      expect(rowsA.rows.map((r) => r.label)).toEqual(["from-a"]);
      expect(rowsB.rows.map((r) => r.label)).toEqual(["from-b"]);

      await dbA.reset();

      const afterResetA = await dbA.client.pool.query<{ label: string }>(
        "SELECT label FROM child_items",
      );
      const afterResetB = await dbB.client.pool.query<{ label: string }>(
        "SELECT label FROM child_items",
      );
      expect(afterResetA.rows).toEqual([]);
      expect(afterResetB.rows.map((r) => r.label)).toEqual(["from-b"]);
    } finally {
      await dbA.teardown();
      await dbB.teardown();
    }

    const verifier = await createTestDatabase();
    try {
      const checkDropped = await verifier.client.pool.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE datname = $1",
        [dbA.databaseName],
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
