import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { loadDotEnvIfPresent } from "../config/env";
import {
  createDatabaseClient,
  migrateDatabase,
  type DatabaseClient,
} from "../infrastructure/db/client";

const DEFAULT_TEST_DATABASE_URL = "postgres://alaala:alaala@localhost:5432/alaala_test";
const DRIZZLE_MIGRATIONS_TABLE = "__drizzle_migrations";

export type TestDatabase = {
  readonly client: DatabaseClient;
  readonly schemaName: string;
  readonly reset: () => Promise<void>;
  readonly teardown: () => Promise<void>;
};

function resolveTestDatabaseUrl(): string {
  loadDotEnvIfPresent();
  return process.env["TEST_DATABASE_URL"] ?? DEFAULT_TEST_DATABASE_URL;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const connectionString = resolveTestDatabaseUrl();
  const schemaName = `test_${randomUUID().replaceAll("-", "_")}`;

  const adminPool = new Pool({ connectionString });
  try {
    await adminPool.query(`CREATE SCHEMA ${quoteIdentifier(schemaName)}`);
  } catch (error) {
    await adminPool.end();
    throw error;
  }

  const client = createDatabaseClient({ connectionString, schemaName });
  try {
    await migrateDatabase(client.db, { migrationsSchema: schemaName });
  } catch (error) {
    await client.close();
    await adminPool.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
    await adminPool.end();
    throw error;
  }

  return {
    client,
    schemaName,
    async reset(): Promise<void> {
      const result = await client.pool.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename <> $2",
        [schemaName, DRIZZLE_MIGRATIONS_TABLE],
      );

      if (result.rows.length === 0) {
        return;
      }

      const qualifiedTables = result.rows
        .map((row) => `${quoteIdentifier(schemaName)}.${quoteIdentifier(row.tablename)}`)
        .join(", ");

      await client.pool.query(`TRUNCATE TABLE ${qualifiedTables} RESTART IDENTITY CASCADE`);
    },
    async teardown(): Promise<void> {
      await client.close();
      try {
        await adminPool.query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`);
      } finally {
        await adminPool.end();
      }
    },
  };
}
