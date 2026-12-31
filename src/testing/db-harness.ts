import { randomUUID } from "node:crypto";
import { loadDotEnvIfPresent, parsePostgresUrl } from "../config/env";
import {
  createDatabaseClient,
  migrateDatabase,
  type DatabaseClient,
} from "../infrastructure/db/client";

const DEFAULT_TEST_DATABASE_URL = "postgres://alaala:alaala@localhost:5432/alaala_test";

export type TestDatabase = {
  readonly client: DatabaseClient;
  readonly databaseName: string;
  readonly reset: () => Promise<void>;
  readonly teardown: () => Promise<void>;
};

function resolveTestDatabaseUrl(): string {
  loadDotEnvIfPresent();
  const raw = process.env["TEST_DATABASE_URL"] ?? DEFAULT_TEST_DATABASE_URL;
  const parsed = parsePostgresUrl(raw, "TEST_DATABASE_URL");
  if (!parsed.ok) {
    throw new Error(`Invalid test database configuration: ${parsed.error.issues.join("; ")}`);
  }
  return parsed.value;
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function withDatabaseName(connectionString: string, databaseName: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const baseConnectionString = resolveTestDatabaseUrl();
  const databaseName = `alaala_test_${randomUUID().replaceAll("-", "_")}`;

  const adminClient = createDatabaseClient({ connectionString: baseConnectionString });
  try {
    await adminClient.pool.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
  } catch (error) {
    await adminClient.close();
    throw error;
  }

  const client = createDatabaseClient({
    connectionString: withDatabaseName(baseConnectionString, databaseName),
  });

  try {
    await migrateDatabase(client.db);
  } catch (error) {
    await client.close();
    await adminClient.pool.query(
      `DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`,
    );
    await adminClient.close();
    throw error;
  }

  return {
    client,
    databaseName,
    async reset(): Promise<void> {
      const result = await client.pool.query<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
      );

      if (result.rows.length === 0) {
        return;
      }

      const qualifiedTables = result.rows
        .map((row) => `"public".${quoteIdentifier(row.tablename)}`)
        .join(", ");

      await client.pool.query(`TRUNCATE TABLE ${qualifiedTables} RESTART IDENTITY CASCADE`);
    },
    async teardown(): Promise<void> {
      await client.close();
      try {
        await adminClient.pool.query(
          `DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`,
        );
      } finally {
        await adminClient.close();
      }
    },
  };
}
