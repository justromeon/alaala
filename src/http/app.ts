import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import type { Clock, EmailSender, ImageStore } from "../application/ports";
import type { DatabaseClient } from "../infrastructure/db/client";

export type AppAdapters = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
  readonly emailSender: EmailSender;
  readonly imageStore: ImageStore;
};

const healthyResponseSchema = z
  .object({
    status: z.literal("ok"),
    database: z.literal("ok"),
    timestamp: z.string(),
  })
  .openapi("HealthOkResponse");

const degradedResponseSchema = z
  .object({
    status: z.literal("degraded"),
    database: z.literal("error"),
    timestamp: z.string(),
  })
  .openapi("HealthDegradedResponse");

const healthRoute = createRoute({
  method: "get",
  path: "/api/health",
  tags: ["System"],
  summary: "Verify API and PostgreSQL database connectivity",
  responses: {
    200: {
      description: "API and PostgreSQL database are healthy",
      content: {
        "application/json": {
          schema: healthyResponseSchema,
        },
      },
    },
    503: {
      description: "PostgreSQL database is unreachable",
      content: {
        "application/json": {
          schema: degradedResponseSchema,
        },
      },
    },
  },
});

export function createApp(adapters: AppAdapters): OpenAPIHono {
  const app = new OpenAPIHono();

  app.openapi(healthRoute, async (c) => {
    const timestamp = adapters.clock.now();
    const dbHealth = await adapters.db.checkConnection();

    if (!dbHealth.ok) {
      return c.json(
        {
          status: "degraded" as const,
          database: "error" as const,
          timestamp,
        },
        503,
      );
    }

    return c.json(
      {
        status: "ok" as const,
        database: "ok" as const,
        timestamp,
      },
      200,
    );
  });

  app.doc31("/api/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "Alaala API",
      version: "0.1.0",
      description: "Friend-curated memory gallery and private occasion reminders API.",
    },
  });

  app.get(
    "/api/docs",
    Scalar({
      url: "/api/openapi.json",
      pageTitle: "Alaala API Reference",
    }),
  );

  return app;
}
