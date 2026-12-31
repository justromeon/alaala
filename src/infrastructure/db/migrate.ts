import { loadDotEnvIfPresent, parsePostgresUrl } from "../../config/env";
import { createDatabaseClient, migrateDatabase } from "./client";

async function main(): Promise<void> {
  loadDotEnvIfPresent();

  const urlResult = parsePostgresUrl(process.env["DATABASE_URL"], "DATABASE_URL");
  if (!urlResult.ok) {
    console.error("Invalid database configuration:", urlResult.error.issues.join("; "));
    process.exitCode = 1;
    return;
  }

  const client = createDatabaseClient({ connectionString: urlResult.value });
  try {
    await migrateDatabase(client.db);
    console.log("Database migrations applied successfully.");
  } finally {
    await client.close();
  }
}

await main();
