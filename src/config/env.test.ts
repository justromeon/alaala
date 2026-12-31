import { describe, expect, it } from "vitest";
import { parseEnv, parsePostgresUrl } from "./env";

describe("parseEnv", () => {
  it("parses valid environment variables with sensible default for PORT", () => {
    const result = parseEnv({
      DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala",
    });

    expect(result).toEqual({
      ok: true,
      value: {
        port: 3000,
        databaseUrl: "postgres://alaala:alaala@localhost:5432/alaala",
      },
    });
  });

  it("parses explicit PORT override and postgresql:// URLs", () => {
    const result = parseEnv({
      PORT: "4123",
      DATABASE_URL: "postgresql://alaala:alaala@localhost:5432/alaala",
    });

    expect(result).toEqual({
      ok: true,
      value: {
        port: 4123,
        databaseUrl: "postgresql://alaala:alaala@localhost:5432/alaala",
      },
    });
  });

  it("rejects missing DATABASE_URL, invalid URL schemes, and out-of-range PORT", () => {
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
