import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

describe("parseEnv", () => {
  it("parses valid environment variables with sensible defaults for optional settings", () => {
    const result = parseEnv({
      DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala",
    });

    expect(result).toEqual({
      ok: true,
      value: {
        port: 3000,
        databaseUrl: "postgres://alaala:alaala@localhost:5432/alaala",
        appBaseUrl: "http://localhost:3000",
      },
    });
  });

  it("parses explicit PORT and APP_BASE_URL overrides", () => {
    const result = parseEnv({
      PORT: "4123",
      DATABASE_URL: "postgresql://alaala:alaala@localhost:5432/alaala",
      APP_BASE_URL: "https://alaala.example.com",
    });

    expect(result).toEqual({
      ok: true,
      value: {
        port: 4123,
        databaseUrl: "postgresql://alaala:alaala@localhost:5432/alaala",
        appBaseUrl: "https://alaala.example.com",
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
    expect(
      parseEnv({
        DATABASE_URL: "postgres://alaala:alaala@localhost:5432/alaala",
        APP_BASE_URL: "javascript:alert(1)",
      }).ok,
    ).toBe(false);
  });
});
