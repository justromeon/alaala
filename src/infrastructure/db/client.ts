import { fileURLToPath } from "node:url";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool, type PoolConfig } from "pg";
import { err, ok, type Result } from "../../shared/result";
import * as schema from "./schema";

const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(new URL("../../../drizzle", import.meta.url));
const VALID_PG_IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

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
  readonly schemaName?: string;
  readonly connectionTimeoutMillis?: number;
};

export function createDatabaseClient(options: DatabaseClientOptions): DatabaseClient {
  const poolConfig: PoolConfig = {
    connectionString: options.connectionString,
  };

  if (options.schemaName !== undefined) {
    if (!VALID_PG_IDENTIFIER.test(options.schemaName)) {
      throw new Error(`Invalid PostgreSQL schema identifier: ${options.schemaName}`);
    }
    poolConfig.options = `-c search_path=${options.schemaName}`;
  }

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

export type MigrateDatabaseOptions = {
  readonly migrationsFolder?: string;
  readonly migrationsSchema?: string;
};

export async function migrateDatabase(
  db: Database,
  options: MigrateDatabaseOptions = {},
): Promise<void> {
  const migrationsFolder = options.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER;
  if (options.migrationsSchema !== undefined) {
    await migrate(db, {
      migrationsFolder,
      migrationsSchema: options.migrationsSchema,
    });
    return;
  }
  await migrate(db, { migrationsFolder });
}
