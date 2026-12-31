import { loadDotEnvIfPresent, parseEnv } from "../../config/env";
import { createDatabaseClient, migrateDatabase } from "./client";

async function main(): Promise<void> {
  loadDotEnvIfPresent();

  const envResult = parseEnv(process.env);
  if (!envResult.ok) {
    console.error("Invalid environment configuration:", envResult.error.issues.join("; "));
    process.exitCode = 1;
    return;
  }

  const client = createDatabaseClient({ connectionString: envResult.value.databaseUrl });
  try {
    await migrateDatabase(client.db);
    console.log("Database migrations applied successfully.");
  } finally {
    await client.close();
  }
}

await main();
