import { fileURLToPath } from "node:url";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool, type PoolConfig } from "pg";
import { err, ok, type Result } from "../../shared/result";
import * as schema from "./schema";

const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(new URL("../../../drizzle", import.meta.url));

export type Database = NodePgDatabase<typeof schema>;

export type DatabaseHealthError = {
  readonly kind: "DATABASE_UNAVAILABLE";
  readonly message: string;
};

export type DatabaseClient = {
  readonly db: Database;
  readonly pool: Pool;
  readonly checkConnection: () => Promise<Result<void, DatabaseHealthError>>;
  readonly close: () => Promise<void>;
};

export type DatabaseClientOptions = {
  readonly connectionString: string;
  readonly connectionTimeoutMillis?: number;
};

export function createDatabaseClient(options: DatabaseClientOptions): DatabaseClient {
  const poolConfig: PoolConfig = {
    connectionString: options.connectionString,
  };

  if (options.connectionTimeoutMillis !== undefined) {
    poolConfig.connectionTimeoutMillis = options.connectionTimeoutMillis;
  }

  const pool = new Pool(poolConfig);
  const db = drizzle(pool, { schema });

  return {
    db,
    pool,
    async checkConnection(): Promise<Result<void, DatabaseHealthError>> {
      try {
        await pool.query("SELECT 1");
        return ok(undefined);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "Unknown database error";
        return err({ kind: "DATABASE_UNAVAILABLE", message });
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

export async function migrateDatabase(
  db: Database,
  migrationsFolder = DEFAULT_MIGRATIONS_FOLDER,
): Promise<void> {
  await migrate(db, { migrationsFolder });
}
