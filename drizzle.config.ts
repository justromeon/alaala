import { defineConfig } from "drizzle-kit";
import { loadDotEnvIfPresent } from "./src/config/env";

loadDotEnvIfPresent();

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/infrastructure/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env["DATABASE_URL"] ?? "postgres://alaala:alaala@localhost:5432/alaala",
  },
  strict: true,
  verbose: true,
});
