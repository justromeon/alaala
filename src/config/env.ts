import { existsSync } from "node:fs";
import { z } from "zod";
import { err, ok, type Result } from "../shared/result";

const postgresUrlSchema = z.string().refine((value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "postgres:" || parsed.protocol === "postgresql:";
  } catch {
    return false;
  }
}, "DATABASE_URL must be a valid postgres:// or postgresql:// URL");

const httpUrlSchema = z.string().refine((value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}, "APP_BASE_URL must be a valid http:// or https:// URL");

const portSchema = z
  .string()
  .regex(/^\d+$/, "PORT must be an integer between 1 and 65535")
  .transform((value) => Number(value))
  .refine((port) => Number.isInteger(port) && port >= 1 && port <= 65535, {
    error: "PORT must be an integer between 1 and 65535",
  });

const envSchema = z.object({
  PORT: portSchema.default(3000),
  DATABASE_URL: postgresUrlSchema,
  APP_BASE_URL: httpUrlSchema.default("http://localhost:3000"),
});

export type AppEnv = {
  readonly port: number;
  readonly databaseUrl: string;
  readonly appBaseUrl: string;
};

export type EnvParseError = {
  readonly kind: "INVALID_ENV";
  readonly issues: readonly string[];
};

export function parseEnv(
  raw: Readonly<Record<string, string | undefined>>,
): Result<AppEnv, EnvParseError> {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    return err({
      kind: "INVALID_ENV",
      issues: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
    });
  }

  return ok({
    port: parsed.data.PORT,
    databaseUrl: parsed.data.DATABASE_URL,
    appBaseUrl: parsed.data.APP_BASE_URL,
  });
}

export function loadDotEnvIfPresent(envFilePath = ".env"): void {
  if (existsSync(envFilePath)) {
    process.loadEnvFile(envFilePath);
  }
}
