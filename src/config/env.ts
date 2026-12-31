import { existsSync } from "node:fs";
import { z } from "zod";
import type { SmtpEmailSenderConfig } from "../infrastructure/email/smtp-email-sender";
import { err, ok, type Result } from "../shared/result";

const postgresUrlSchema = z.string().refine((value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "postgres:" || parsed.protocol === "postgresql:";
  } catch {
    return false;
  }
}, "must be a valid postgres:// or postgresql:// URL");

const httpBaseUrlSchema = z
  .string()
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "must be a valid http:// or https:// URL")
  .transform((value) => value.replace(/\/+$/, ""));

function createPortSchema(envName: string) {
  return z
    .string()
    .regex(/^\d+$/, `${envName} must be an integer between 1 and 65535`)
    .transform((value) => Number(value))
    .refine((port) => Number.isInteger(port) && port >= 1 && port <= 65535, {
      error: `${envName} must be an integer between 1 and 65535`,
    });
}

const booleanEnvSchema = z.enum(["true", "false"]).transform((value) => value === "true");

const envSchema = z
  .object({
    PORT: createPortSchema("PORT").default(3000),
    APP_BASE_URL: httpBaseUrlSchema.optional(),
    DATABASE_URL: postgresUrlSchema,
    SMTP_HOST: z.string().trim().min(1).optional(),
    SMTP_PORT: createPortSchema("SMTP_PORT").optional(),
    SMTP_FROM: z.string().trim().min(1).optional(),
    SMTP_SECURE: booleanEnvSchema.optional(),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASS: z.string().min(1).optional(),
  })
  .superRefine((data, ctx) => {
    if ((data.SMTP_USER !== undefined) !== (data.SMTP_PASS !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_USER"],
        message: "SMTP_USER and SMTP_PASS must either both be set or both be omitted",
      });
    }
  });

export type AppEnv = {
  readonly port: number;
  readonly appBaseUrl: string;
  readonly databaseUrl: string;
  readonly smtp: SmtpEmailSenderConfig | undefined;
};

export type EnvParseError = {
  readonly kind: "INVALID_ENV";
  readonly issues: readonly string[];
};

export function parsePostgresUrl(
  raw: string | undefined,
  envName: string,
): Result<string, EnvParseError> {
  const parsed = postgresUrlSchema.safeParse(raw);
  if (!parsed.success) {
    return err({
      kind: "INVALID_ENV",
      issues: parsed.error.issues.map((issue) => `${envName}: ${issue.message}`),
    });
  }

  return ok(parsed.data);
}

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

  const smtp: SmtpEmailSenderConfig | undefined =
    parsed.data.SMTP_HOST !== undefined
      ? {
          host: parsed.data.SMTP_HOST,
          port: parsed.data.SMTP_PORT ?? 1025,
          from: parsed.data.SMTP_FROM ?? "Alaala <noreply@alaala.local>",
          secure: parsed.data.SMTP_SECURE ?? false,
          ...(parsed.data.SMTP_USER !== undefined && parsed.data.SMTP_PASS !== undefined
            ? {
                user: parsed.data.SMTP_USER,
                pass: parsed.data.SMTP_PASS,
              }
            : {}),
        }
      : undefined;

  return ok({
    port: parsed.data.PORT,
    appBaseUrl: parsed.data.APP_BASE_URL ?? `http://localhost:${String(parsed.data.PORT)}`,
    databaseUrl: parsed.data.DATABASE_URL,
    smtp,
  });
}

export function loadDotEnvIfPresent(envFilePath = ".env"): void {
  if (existsSync(envFilePath)) {
    process.loadEnvFile(envFilePath);
  }
}
