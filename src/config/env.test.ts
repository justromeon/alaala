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

  it("parses explicit PORT, APP_BASE_URL, postgresql:// URLs, and SMTP configuration", () => {
    const result = parseEnv({
      PORT: "4123",
      APP_BASE_URL: "https://alaala.example.com/",
      DATABASE_URL: "postgresql://alaala:alaala@localhost:5432/alaala",
      SMTP_HOST: "localhost",
      SMTP_PORT: "1025",
      SMTP_FROM: "Alaala <noreply@alaala.local>",
    });

    expect(result).toEqual({
      ok: true,
      value: {
        port: 4123,
        appBaseUrl: "https://alaala.example.com",
        databaseUrl: "postgresql://alaala:alaala@localhost:5432/alaala",
        smtp: {
          host: "localhost",
          port: 1025,
          from: "Alaala <noreply@alaala.local>",
          secure: false,
        },
      },
    });
  });

  it("rejects missing DATABASE_URL, invalid URL schemes, invalid APP_BASE_URL, and out-of-range PORT", () => {
    expect(parseEnv({}).ok).toBe(false);
    expect(
      parseEnv({
        DATABASE_URL: "mysql://user:pass@localhost:3306/db",
      }).ok,
    ).toBe(false);
    expect(
      parseEnv({
        DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala",
        PORT: "70000",
      }).ok,
    ).toBe(false);
    expect(
      parseEnv({
        DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala",
        APP_BASE_URL: "ftp://alaala.local",
      }).ok,
    ).toBe(false);
    expect(
      parseEnv({
        DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala",
        SMTP_HOST: "localhost",
        SMTP_PORT: "99999",
      }).ok,
    ).toBe(false);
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
