import { defineConfig } from "drizzle-kit";
import { loadDotEnvIfPresent, parsePostgresUrl } from "./src/config/env";

const DEFAULT_DATABASE_URL = "postgres://alaala:alaala@localhost:5432/alaala";

loadDotEnvIfPresent();

const rawUrl = process.env["DATABASE_URL"] ?? DEFAULT_DATABASE_URL;
const parsedUrl = parsePostgresUrl(rawUrl, "DATABASE_URL");
if (!parsedUrl.ok) {
  throw new Error(`Invalid Drizzle database configuration: ${parsedUrl.error.issues.join("; ")}`);
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/infrastructure/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: parsedUrl.value,
  },
  strict: true,
  verbose: true,
});
