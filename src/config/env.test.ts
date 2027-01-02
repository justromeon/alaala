import { describe, expect, it } from "vitest";
import { parseEnv, parsePostgresUrl, parseWorkerEnv } from "./env";

const VALID_RSVP_SECRET = "alaala-local-dev-rsvp-signing-secret-0123456789";

describe("parseEnv", () => {
  it("parses valid environment variables with sensible defaults for PORT, APP_BASE_URL, and reminderWorker", () => {
    const result = parseEnv({
      DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala",
    });

    expect(result).toEqual({
      ok: true,
      value: {
        port: 3000,
        appBaseUrl: "http://localhost:3000",
        databaseUrl: "postgres://alaala:alaala@localhost:5432/alaala",
        smtp: undefined,
        s3: undefined,
        rsvpSigningSecret: undefined,
        reminderWorker: {
          kind: "disabled",
          pollIntervalSeconds: 60,
        },
      },
    });
  });

  it("parses explicit PORT, canonicalizes uppercase APP_BASE_URL, postgresql:// URLs, SMTP auth config, split S3 endpoints, and reminder worker settings", () => {
    const result = parseEnv({
      PORT: "4123",
      APP_BASE_URL: "HTTPS://Alaala.Example.com///",
      DATABASE_URL: "postgresql://alaala:alaala@localhost:5432/alaala",
      SMTP_HOST: "smtp.example.com",
      SMTP_PORT: "465",
      SMTP_FROM: "Alaala <noreply@alaala.local>",
      SMTP_SECURE: "true",
      SMTP_USER: "mailer",
      SMTP_PASS: "secret",
      S3_INTERNAL_ENDPOINT: "http://minio:9000/",
      S3_PUBLIC_ENDPOINT: "https://Media.Alaala.Example///",
      S3_REGION: "auto",
      S3_BUCKET: "alaala-memories",
      S3_ACCESS_KEY_ID: "alaala",
      S3_SECRET_ACCESS_KEY: "alaalasecret",
      S3_FORCE_PATH_STYLE: "false",
      RSVP_SIGNING_SECRET: VALID_RSVP_SECRET,
      REMINDER_WORKER_IN_PROCESS: "true",
      REMINDER_WORKER_POLL_INTERVAL_SECONDS: "15",
    });

    const expectedSmtp = {
      host: "smtp.example.com",
      port: 465,
      from: "Alaala <noreply@alaala.local>",
      secure: true,
      auth: {
        user: "mailer",
        pass: "secret",
      },
    };

    expect(result).toEqual({
      ok: true,
      value: {
        port: 4123,
        appBaseUrl: "https://alaala.example.com",
        databaseUrl: "postgresql://alaala:alaala@localhost:5432/alaala",
        smtp: expectedSmtp,
        s3: {
          internalEndpoint: "http://minio:9000",
          publicEndpoint: "https://media.alaala.example",
          region: "auto",
          bucket: "alaala-memories",
          accessKeyId: "alaala",
          secretAccessKey: "alaalasecret",
          forcePathStyle: false,
        },
        rsvpSigningSecret: VALID_RSVP_SECRET,
        reminderWorker: {
          kind: "in_process",
          pollIntervalSeconds: 15,
          rsvpSigningSecret: VALID_RSVP_SECRET,
          smtp: expectedSmtp,
        },
      },
    });
  });

  it("defaults S3_REGION to us-east-1 and S3_FORCE_PATH_STYLE to true when S3 endpoints and credentials are set", () => {
    const result = parseEnv({
      DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala",
      S3_INTERNAL_ENDPOINT: "http://localhost:9000",
      S3_PUBLIC_ENDPOINT: "http://localhost:9000",
      S3_BUCKET: "alaala-memories",
      S3_ACCESS_KEY_ID: "alaala",
      S3_SECRET_ACCESS_KEY: "alaalasecret",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.s3).toEqual({
      internalEndpoint: "http://localhost:9000",
      publicEndpoint: "http://localhost:9000",
      region: "us-east-1",
      bucket: "alaala-memories",
      accessKeyId: "alaala",
      secretAccessKey: "alaalasecret",
      forcePathStyle: true,
    });
  });

  it("rejects invalid DATABASE_URL, APP_BASE_URL, SMTP, S3, RSVP signing secret, and reminder worker settings", () => {
    const base = { DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala" };
    const validS3 = {
      S3_INTERNAL_ENDPOINT: "http://localhost:9000",
      S3_PUBLIC_ENDPOINT: "http://localhost:9000",
      S3_BUCKET: "alaala-memories",
      S3_ACCESS_KEY_ID: "alaala",
      S3_SECRET_ACCESS_KEY: "alaalasecret",
    };

    expect(parseEnv({}).ok).toBe(false);
    expect(parseEnv({ DATABASE_URL: "mysql://user:pass@localhost:3306/db" }).ok).toBe(false);
    expect(parseEnv({ ...base, PORT: "70000" }).ok).toBe(false);
    expect(parseEnv({ ...base, APP_BASE_URL: "ftp://alaala.local" }).ok).toBe(false);
    expect(parseEnv({ ...base, APP_BASE_URL: "https://alaala.local?foo=bar" }).ok).toBe(false);
    expect(parseEnv({ ...base, APP_BASE_URL: "https://alaala.local#frag" }).ok).toBe(false);
    expect(parseEnv({ ...base, SMTP_HOST: "localhost", SMTP_PORT: "99999" }).ok).toBe(false);
    expect(parseEnv({ ...base, SMTP_HOST: "localhost", SMTP_USER: "only-user" }).ok).toBe(false);
    expect(parseEnv({ ...base, SMTP_PORT: "1025" }).ok).toBe(false);
    expect(parseEnv({ ...base, S3_BUCKET: "alaala-memories" }).ok).toBe(false);
    expect(parseEnv({ ...base, ...validS3, S3_PUBLIC_ENDPOINT: undefined }).ok).toBe(false);
    expect(parseEnv({ ...base, ...validS3, S3_INTERNAL_ENDPOINT: "ftp://minio:9000" }).ok).toBe(
      false,
    );
    expect(
      parseEnv({ ...base, ...validS3, S3_PUBLIC_ENDPOINT: "https://cdn.example.com?foo=1" }).ok,
    ).toBe(false);
    expect(
      parseEnv({ ...base, ...validS3, S3_INTERNAL_ENDPOINT: "http://user:pass@minio:9000" }).ok,
    ).toBe(false);
    expect(parseEnv({ ...base, ...validS3, S3_FORCE_PATH_STYLE: "yes" }).ok).toBe(false);
    expect(parseEnv({ ...base, RSVP_SIGNING_SECRET: "too-short" }).ok).toBe(false);
    expect(parseEnv({ ...base, REMINDER_WORKER_IN_PROCESS: "true" }).ok).toBe(false);
    expect(
      parseEnv({
        ...base,
        REMINDER_WORKER_IN_PROCESS: "true",
        RSVP_SIGNING_SECRET: VALID_RSVP_SECRET,
      }).ok,
    ).toBe(false);
    expect(
      parseEnv({
        ...base,
        REMINDER_WORKER_IN_PROCESS: "true",
        SMTP_HOST: "localhost",
      }).ok,
    ).toBe(false);
    expect(parseEnv({ ...base, REMINDER_WORKER_IN_PROCESS: "yes" }).ok).toBe(false);
    expect(parseEnv({ ...base, REMINDER_WORKER_POLL_INTERVAL_SECONDS: "0" }).ok).toBe(false);
    expect(parseEnv({ ...base, REMINDER_WORKER_POLL_INTERVAL_SECONDS: "86401" }).ok).toBe(false);
    expect(parseEnv({ ...base, REMINDER_WORKER_POLL_INTERVAL_SECONDS: "abc" }).ok).toBe(false);
  });
});

describe("parseWorkerEnv", () => {
  it("requires both RSVP_SIGNING_SECRET and SMTP_HOST, ignores unrelated S3 vars, and returns typed worker configuration", () => {
    const base = { DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala" };
    expect(parseWorkerEnv(base).ok).toBe(false);
    expect(parseWorkerEnv({ ...base, RSVP_SIGNING_SECRET: VALID_RSVP_SECRET }).ok).toBe(false);
    expect(parseWorkerEnv({ ...base, SMTP_HOST: "localhost" }).ok).toBe(false);

    const parsed = parseWorkerEnv({
      ...base,
      SMTP_HOST: "localhost",
      RSVP_SIGNING_SECRET: VALID_RSVP_SECRET,
      REMINDER_WORKER_POLL_INTERVAL_SECONDS: "30",
      S3_BUCKET: "partial-server-only-setting-ignored-by-worker",
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        appBaseUrl: "http://localhost:3000",
        databaseUrl: "postgres://alaala:alaala@localhost:5432/alaala",
        smtp: {
          host: "localhost",
          port: 1025,
          from: "Alaala <noreply@alaala.local>",
          secure: false,
        },
        rsvpSigningSecret: VALID_RSVP_SECRET,
        pollIntervalSeconds: 30,
      },
    });
  });
});

describe("parsePostgresUrl", () => {
  it("accepts postgres:// and postgresql:// URLs and rejects empty or non-Postgres URLs", () => {
    expect(
      parsePostgresUrl("postgres://alaala:alaala@localhost:5432/alaala_test", "TEST_DATABASE_URL"),
    ).toEqual({
      ok: true,
      value: "postgres://alaala:alaala@localhost:5432/alaala_test",
    });

    expect(parsePostgresUrl("", "TEST_DATABASE_URL").ok).toBe(false);
    expect(parsePostgresUrl(undefined, "TEST_DATABASE_URL").ok).toBe(false);
    expect(parsePostgresUrl("http://localhost:5432", "TEST_DATABASE_URL").ok).toBe(false);
  });
});
