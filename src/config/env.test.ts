import { describe, expect, it } from "vitest";
import { parseEnv, parsePostgresUrl } from "./env";

describe("parseEnv", () => {
  it("parses valid environment variables with sensible defaults for PORT and APP_BASE_URL", () => {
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
      },
    });
  });

  it("parses explicit PORT, canonicalizes uppercase APP_BASE_URL, postgresql:// URLs, and SMTP auth config", () => {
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
    });

    expect(result).toEqual({
      ok: true,
      value: {
        port: 4123,
        appBaseUrl: "https://alaala.example.com",
        databaseUrl: "postgresql://alaala:alaala@localhost:5432/alaala",
        smtp: {
          host: "smtp.example.com",
          port: 465,
          from: "Alaala <noreply@alaala.local>",
          secure: true,
          auth: {
            user: "mailer",
            pass: "secret",
          },
        },
      },
    });
  });

  it("rejects invalid DATABASE_URL, APP_BASE_URL with query/fragment, partial SMTP credentials, or SMTP settings without SMTP_HOST", () => {
    const base = { DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala" };

    expect(parseEnv({}).ok).toBe(false);
    expect(parseEnv({ DATABASE_URL: "mysql://user:pass@localhost:3306/db" }).ok).toBe(false);
    expect(parseEnv({ ...base, PORT: "70000" }).ok).toBe(false);
    expect(parseEnv({ ...base, APP_BASE_URL: "ftp://alaala.local" }).ok).toBe(false);
    expect(parseEnv({ ...base, APP_BASE_URL: "https://alaala.local?foo=bar" }).ok).toBe(false);
    expect(parseEnv({ ...base, APP_BASE_URL: "https://alaala.local#frag" }).ok).toBe(false);
    expect(parseEnv({ ...base, SMTP_HOST: "localhost", SMTP_PORT: "99999" }).ok).toBe(false);
    expect(parseEnv({ ...base, SMTP_HOST: "localhost", SMTP_USER: "only-user" }).ok).toBe(false);
    expect(parseEnv({ ...base, SMTP_PORT: "1025" }).ok).toBe(false);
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
