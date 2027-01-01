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

  it("drains all pooled connections before close() resolves and tears down without 57P01 pool errors", async () => {
    const poolErrors: Error[] = [];

    for (let i = 0; i < 10; i += 1) {
      const testDb = await createTestDatabase();
      testDb.client.pool.on("error", (error) => {
        poolErrors.push(error);
      });

      try {
        await Promise.all(
          Array.from({ length: 4 }, () => testDb.client.pool.query("SELECT pg_sleep(0.005)")),
        );
      } finally {
        await testDb.teardown();
      }
    }

    expect(poolErrors).toEqual([]);
  }, 15_000);

  it("drains sockets on close() and routes idle backend termination to onPoolError without crashing", async () => {
    const testDb = await createTestDatabase();
    const observedErrors: Error[] = [];
    const baseUrl = new URL(
      process.env["TEST_DATABASE_URL"] ?? "postgres://alaala:alaala@localhost:5432/alaala_test",
    );
    baseUrl.pathname = `/${testDb.databaseName}`;

    const observedClient = createDatabaseClient({
      connectionString: baseUrl.toString(),
      onPoolError: (error) => {
        observedErrors.push(error);
      },
    });

    let connected = 0;
    let removed = 0;
    observedClient.pool.on("connect", () => {
      connected += 1;
    });
    observedClient.pool.on("remove", () => {
      removed += 1;
    });

    try {
      expect(observedClient.pool.listenerCount("error")).toBeGreaterThanOrEqual(1);

      const pidResult = await observedClient.pool.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      const idlePid = pidResult.rows[0]?.pid;
      expect(idlePid).toBeTypeOf("number");

      const errorArrived = new Promise<void>((resolve) => {
        observedClient.pool.once("error", () => {
          resolve();
        });
      });

      await testDb.client.pool.query("SELECT pg_terminate_backend($1)", [idlePid]);
      await errorArrived;

      expect(observedErrors).toHaveLength(1);
      expect(observedErrors[0]?.message).toContain(
        "terminating connection due to administrator command",
      );
      expect(await observedClient.checkConnection()).toEqual({ ok: true, value: undefined });

      await Promise.all(
        Array.from({ length: 4 }, () => observedClient.pool.query("SELECT pg_sleep(0.005)")),
      );
      await observedClient.close();
      expect(removed).toBe(connected);

      // Calling close() a second time is idempotent.
      await observedClient.close();
    } finally {
      await observedClient.close();
      await testDb.teardown();
    }
  });
});
