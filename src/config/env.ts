import { existsSync } from "node:fs";
import { z } from "zod";
import type { SmtpEmailSenderConfig } from "../infrastructure/email/smtp-email-sender";
import {
  createRsvpSigningSecret,
  MIN_RSVP_SIGNING_SECRET_LENGTH,
  type RsvpSigningSecret,
} from "../infrastructure/security/rsvp-token";
import type { S3ImageStoreConfig } from "../infrastructure/storage/s3-image-store";
import { err, ok, type Result } from "../shared/result";
import { createSeconds, type Seconds } from "../shared/time";

const DEFAULT_POLL_INTERVAL_SECONDS = 60;
const MAX_POLL_INTERVAL_SECONDS = 86_400;

const postgresUrlSchema = z.string().refine((value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "postgres:" || parsed.protocol === "postgresql:";
  } catch {
    return false;
  }
}, "must be a valid postgres:// or postgresql:// URL");

export function normalizeAppBaseUrl(raw: string): Result<string, "INVALID_BASE_URL"> {
  try {
    const parsed = new URL(raw);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0
    ) {
      return err("INVALID_BASE_URL");
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return ok(`${parsed.origin}${cleanPath}`);
  } catch {
    return err("INVALID_BASE_URL");
  }
}

const httpBaseUrlSchema = z
  .string()
  .superRefine((value, ctx) => {
    if (!normalizeAppBaseUrl(value).ok) {
      ctx.addIssue({
        code: "custom",
        message: "must be a valid http:// or https:// base URL without query or fragment",
      });
    }
  })
  .transform((value) => {
    const normalized = normalizeAppBaseUrl(value);
    return normalized.ok ? normalized.value : value;
  });

function createPortSchema(envName: string) {
  return z
    .string()
    .regex(/^\d+$/, `${envName} must be an integer between 1 and 65535`)
    .transform((value) => Number(value))
    .refine((port) => Number.isInteger(port) && port >= 1 && port <= 65535, {
      error: `${envName} must be an integer between 1 and 65535`,
    });
}

function mustSeconds(value: number): Seconds {
  const parsed = createSeconds(value);
  if (!parsed.ok) {
    throw new Error(`Invalid seconds constant: ${String(value)}`);
  }
  return parsed.value;
}

const pollIntervalSecondsSchema = z
  .string()
  .regex(
    /^\d+$/,
    `REMINDER_WORKER_POLL_INTERVAL_SECONDS must be an integer between 1 and ${String(MAX_POLL_INTERVAL_SECONDS)}`,
  )
  .transform((value) => Number(value))
  .refine(
    (seconds) => Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_POLL_INTERVAL_SECONDS,
    {
      error: `REMINDER_WORKER_POLL_INTERVAL_SECONDS must be an integer between 1 and ${String(MAX_POLL_INTERVAL_SECONDS)}`,
    },
  )
  .transform((seconds) => mustSeconds(seconds));

const rsvpSigningSecretSchema = z.string().superRefine((value, ctx) => {
  if (!createRsvpSigningSecret(value).ok) {
    ctx.addIssue({
      code: "custom",
      message: `RSVP_SIGNING_SECRET must be at least ${String(MIN_RSVP_SIGNING_SECRET_LENGTH)} characters`,
    });
  }
});

const booleanEnvSchema = z.enum(["true", "false"]).transform((value) => value === "true");

const rawEnvObjectSchema = z.object({
  PORT: createPortSchema("PORT").default(3000),
  APP_BASE_URL: httpBaseUrlSchema.optional(),
  DATABASE_URL: postgresUrlSchema,
  SMTP_HOST: z.string().trim().min(1).optional(),
  SMTP_PORT: createPortSchema("SMTP_PORT").optional(),
  SMTP_FROM: z.string().trim().min(1).optional(),
  SMTP_SECURE: booleanEnvSchema.optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASS: z.string().min(1).optional(),
  S3_INTERNAL_ENDPOINT: httpBaseUrlSchema.optional(),
  S3_PUBLIC_ENDPOINT: httpBaseUrlSchema.optional(),
  S3_REGION: z.string().trim().min(1).optional(),
  S3_BUCKET: z.string().trim().min(1).optional(),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  S3_FORCE_PATH_STYLE: booleanEnvSchema.optional(),
  RSVP_SIGNING_SECRET: rsvpSigningSecretSchema.optional(),
  REMINDER_WORKER_IN_PROCESS: booleanEnvSchema.optional(),
  REMINDER_WORKER_POLL_INTERVAL_SECONDS: pollIntervalSecondsSchema.optional(),
});

type ParsedEnvData = z.infer<typeof rawEnvObjectSchema>;

function validateSmtpEnv(data: ParsedEnvData, ctx: z.RefinementCtx): void {
  const secondarySmtpValues = [
    data.SMTP_PORT,
    data.SMTP_FROM,
    data.SMTP_SECURE,
    data.SMTP_USER,
    data.SMTP_PASS,
  ];
  const hasSecondarySmtpSetting = secondarySmtpValues.some((value) => value !== undefined);

  if (data.SMTP_HOST === undefined && hasSecondarySmtpSetting) {
    ctx.addIssue({
      code: "custom",
      path: ["SMTP_HOST"],
      message: "SMTP_HOST must be set when other SMTP_* settings are provided",
    });
  }

  if ((data.SMTP_USER !== undefined) !== (data.SMTP_PASS !== undefined)) {
    ctx.addIssue({
      code: "custom",
      path: ["SMTP_USER"],
      message: "SMTP_USER and SMTP_PASS must either both be set or both be omitted",
    });
  }
}

function validateS3Env(data: ParsedEnvData, ctx: z.RefinementCtx): void {
  const allS3Values = [
    data.S3_INTERNAL_ENDPOINT,
    data.S3_PUBLIC_ENDPOINT,
    data.S3_REGION,
    data.S3_BUCKET,
    data.S3_ACCESS_KEY_ID,
    data.S3_SECRET_ACCESS_KEY,
    data.S3_FORCE_PATH_STYLE,
  ];
  if (!allS3Values.some((value) => value !== undefined)) {
    return;
  }

  const requiredS3Fields = [
    ["S3_INTERNAL_ENDPOINT", data.S3_INTERNAL_ENDPOINT],
    ["S3_PUBLIC_ENDPOINT", data.S3_PUBLIC_ENDPOINT],
    ["S3_BUCKET", data.S3_BUCKET],
    ["S3_ACCESS_KEY_ID", data.S3_ACCESS_KEY_ID],
    ["S3_SECRET_ACCESS_KEY", data.S3_SECRET_ACCESS_KEY],
  ] as const;

  for (const [field, value] of requiredS3Fields) {
    if (value === undefined) {
      ctx.addIssue({
        code: "custom",
        path: [field],
        message: `${field} must be set when S3_* storage settings are provided`,
      });
    }
  }
}

function validateReminderWorkerEnv(data: ParsedEnvData, ctx: z.RefinementCtx): void {
  if (data.REMINDER_WORKER_IN_PROCESS === true && data.RSVP_SIGNING_SECRET === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["RSVP_SIGNING_SECRET"],
      message: "RSVP_SIGNING_SECRET must be set when REMINDER_WORKER_IN_PROCESS is true",
    });
  }
}

const envSchema = rawEnvObjectSchema.superRefine((data, ctx) => {
  validateSmtpEnv(data, ctx);
  validateS3Env(data, ctx);
  validateReminderWorkerEnv(data, ctx);
});

function buildSmtpConfig(data: ParsedEnvData): SmtpEmailSenderConfig | undefined {
  if (data.SMTP_HOST === undefined) {
    return undefined;
  }

  return {
    host: data.SMTP_HOST,
    port: data.SMTP_PORT ?? 1025,
    from: data.SMTP_FROM ?? "Alaala <noreply@alaala.local>",
    secure: data.SMTP_SECURE ?? false,
    ...(data.SMTP_USER !== undefined && data.SMTP_PASS !== undefined
      ? {
          auth: {
            user: data.SMTP_USER,
            pass: data.SMTP_PASS,
          },
        }
      : {}),
  };
}

function buildS3Config(data: ParsedEnvData): S3ImageStoreConfig | undefined {
  if (
    data.S3_INTERNAL_ENDPOINT === undefined ||
    data.S3_PUBLIC_ENDPOINT === undefined ||
    data.S3_BUCKET === undefined ||
    data.S3_ACCESS_KEY_ID === undefined ||
    data.S3_SECRET_ACCESS_KEY === undefined
  ) {
    return undefined;
  }

  return {
    internalEndpoint: data.S3_INTERNAL_ENDPOINT,
    publicEndpoint: data.S3_PUBLIC_ENDPOINT,
    region: data.S3_REGION ?? "us-east-1",
    bucket: data.S3_BUCKET,
    accessKeyId: data.S3_ACCESS_KEY_ID,
    secretAccessKey: data.S3_SECRET_ACCESS_KEY,
    forcePathStyle: data.S3_FORCE_PATH_STYLE ?? true,
  };
}

export type ReminderWorkerEnv = {
  readonly inProcess: boolean;
  readonly pollIntervalSeconds: Seconds;
};

export type AppEnv = {
  readonly port: number;
  readonly appBaseUrl: string;
  readonly databaseUrl: string;
  readonly smtp: SmtpEmailSenderConfig | undefined;
  readonly s3: S3ImageStoreConfig | undefined;
  readonly rsvpSigningSecret: RsvpSigningSecret | undefined;
  readonly reminderWorker: ReminderWorkerEnv;
};

export type WorkerEnv = {
  readonly appBaseUrl: string;
  readonly databaseUrl: string;
  readonly smtp: SmtpEmailSenderConfig | undefined;
  readonly rsvpSigningSecret: RsvpSigningSecret;
  readonly pollIntervalSeconds: Seconds;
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

  let rsvpSigningSecret: RsvpSigningSecret | undefined;
  if (parsed.data.RSVP_SIGNING_SECRET !== undefined) {
    const secretResult = createRsvpSigningSecret(parsed.data.RSVP_SIGNING_SECRET);
    if (!secretResult.ok) {
      return err({
        kind: "INVALID_ENV",
        issues: [
          `RSVP_SIGNING_SECRET: RSVP_SIGNING_SECRET must be at least ${String(MIN_RSVP_SIGNING_SECRET_LENGTH)} characters`,
        ],
      });
    }
    rsvpSigningSecret = secretResult.value;
  }

  return ok({
    port: parsed.data.PORT,
    appBaseUrl: parsed.data.APP_BASE_URL ?? `http://localhost:${String(parsed.data.PORT)}`,
    databaseUrl: parsed.data.DATABASE_URL,
    smtp: buildSmtpConfig(parsed.data),
    s3: buildS3Config(parsed.data),
    rsvpSigningSecret,
    reminderWorker: {
      inProcess: parsed.data.REMINDER_WORKER_IN_PROCESS ?? false,
      pollIntervalSeconds:
        parsed.data.REMINDER_WORKER_POLL_INTERVAL_SECONDS ??
        mustSeconds(DEFAULT_POLL_INTERVAL_SECONDS),
    },
  });
}

export function parseWorkerEnv(
  raw: Readonly<Record<string, string | undefined>>,
): Result<WorkerEnv, EnvParseError> {
  const parsed = parseEnv(raw);
  if (!parsed.ok) {
    return parsed;
  }

  if (parsed.value.rsvpSigningSecret === undefined) {
    return err({
      kind: "INVALID_ENV",
      issues: ["RSVP_SIGNING_SECRET: RSVP_SIGNING_SECRET is required for the reminder worker"],
    });
  }

  return ok({
    appBaseUrl: parsed.value.appBaseUrl,
    databaseUrl: parsed.value.databaseUrl,
    smtp: parsed.value.smtp,
    rsvpSigningSecret: parsed.value.rsvpSigningSecret,
    pollIntervalSeconds: parsed.value.reminderWorker.pollIntervalSeconds,
  });
}

export function loadDotEnvIfPresent(envFilePath = ".env"): void {
  if (existsSync(envFilePath)) {
    process.loadEnvFile(envFilePath);
  }
}
