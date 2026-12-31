import { fileURLToPath } from "node:url";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool, type PoolClient, type PoolConfig } from "pg";
import { err, ok, type Result } from "../../shared/result";
import * as schema from "./schema";

const DEFAULT_MIGRATIONS_FOLDER = fileURLToPath(new URL("../../../drizzle", import.meta.url));

export type Database = NodePgDatabase<typeof schema>;
export type DatabaseTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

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
  readonly onPoolError?: (error: Error) => void;
};

export function createDatabaseClient(options: DatabaseClientOptions): DatabaseClient {
  const poolConfig: PoolConfig = {
    connectionString: options.connectionString,
  };

  if (options.connectionTimeoutMillis !== undefined) {
    poolConfig.connectionTimeoutMillis = options.connectionTimeoutMillis;
  }

  const pool = new Pool(poolConfig);
  const liveClients = new Set<PoolClient>();
  let onAllClientsRemoved: (() => void) | undefined;
  let closePromise: Promise<void> | undefined;

  pool.on("connect", (client) => {
    liveClients.add(client);
  });

  pool.on("remove", (client) => {
    liveClients.delete(client);
    if (liveClients.size === 0 && onAllClientsRemoved !== undefined) {
      const resolve = onAllClientsRemoved;
      onAllClientsRemoved = undefined;
      resolve();
    }
  });

  pool.on("error", (error) => {
    options.onPoolError?.(error);
  });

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
      if (closePromise !== undefined) {
        return closePromise;
      }

      closePromise = (async () => {
        await pool.end();

        // pg-pool resolves end() as soon as client.end() is initiated, before the
        // underlying sockets finish closing and emit "remove". Wait for full socket
        // closure so callers (such as test DB teardown) cannot race closing sessions.
        if (liveClients.size > 0) {
          await new Promise<void>((resolve) => {
            onAllClientsRemoved = resolve;
          });
        }
      })();

      return closePromise;
    },
  };
}

export async function migrateDatabase(
  db: Database,
  migrationsFolder = DEFAULT_MIGRATIONS_FOLDER,
): Promise<void> {
  await migrate(db, { migrationsFolder });
}
