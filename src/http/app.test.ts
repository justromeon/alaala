import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseClient } from "../infrastructure/db/client";
import { createUtcTimestamp } from "../shared/time";
import { createTestDatabase, type TestDatabase } from "../testing/db-harness";
import { createFakeClock, createFakeEmailSender, createInMemoryImageStore } from "../testing/fakes";
import { createApp } from "./app";

function mustTimestamp(raw: string) {
  const result = createUtcTimestamp(raw);
  if (!result.ok) {
    throw new Error(`Invalid test timestamp: ${raw}`);
  }
  return result.value;
}

describe("createApp foundation tracer bullet", () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  afterAll(async () => {
    await testDb.teardown();
  });

  it("serves GET /api/health with 200 and real PostgreSQL verification using the injected Clock", async () => {
    const fixedNow = mustTimestamp("2026-05-01T09:00:00.000Z");
    const app = createApp({
      db: testDb.client,
      clock: createFakeClock(fixedNow),
      emailSender: createFakeEmailSender(),
      imageStore: createInMemoryImageStore(),
    });

    const response = await app.request("/api/health");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      status: "ok",
      database: "ok",
      timestamp: fixedNow,
    });
  });

  it("serves GET /api/health with 503 when PostgreSQL is unavailable", async () => {
    const fixedNow = mustTimestamp("2026-05-01T09:05:00.000Z");
    const unreachableDb = createDatabaseClient({
      connectionString: "postgres://alaala:alaala@127.0.0.1:1/alaala_unreachable",
      connectionTimeoutMillis: 250,
    });

    try {
      const app = createApp({
        db: unreachableDb,
        clock: createFakeClock(fixedNow),
        emailSender: createFakeEmailSender(),
        imageStore: createInMemoryImageStore(),
      });

      const response = await app.request("/api/health");
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        status: "degraded",
        database: "error",
        timestamp: fixedNow,
      });
    } finally {
      await unreachableDb.close();
    }
  });

  it("exposes generated OpenAPI JSON at GET /api/openapi.json documenting /api/health", async () => {
    const app = createApp({
      db: testDb.client,
      clock: createFakeClock(mustTimestamp("2026-05-01T09:00:00.000Z")),
      emailSender: createFakeEmailSender(),
      imageStore: createInMemoryImageStore(),
    });

    const response = await app.request("/api/openapi.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");

    const spec = await response.json();
    expect(spec).toMatchObject({
      openapi: "3.1.0",
      info: {
        title: "Alaala API",
      },
      paths: {
        "/api/health": {
          get: {
            responses: {
              "200": {},
              "503": {},
            },
          },
        },
      },
    });
  });

  it("exposes Scalar API documentation UI at GET /api/docs pointing to /api/openapi.json", async () => {
    const app = createApp({
      db: testDb.client,
      clock: createFakeClock(mustTimestamp("2026-05-01T09:00:00.000Z")),
      emailSender: createFakeEmailSender(),
      imageStore: createInMemoryImageStore(),
    });

    const response = await app.request("/api/docs");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");

    const html = await response.text();
    expect(html).toContain("/api/openapi.json");
    expect(html).toContain("Alaala API Reference");
  });
});
