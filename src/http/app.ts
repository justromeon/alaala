import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { Scalar } from "@scalar/hono-api-reference";
import { HTTPException } from "hono/http-exception";
import { createFriendshipService, type UnfriendCleanupHook } from "../application/friendship";
import { createGalleryService } from "../application/gallery";
import { createMemberAuthService } from "../application/member-auth";
import { createMemoryService, createMemoryUnfriendCleanupHook } from "../application/memory";
import { createOccasionService, createOccasionUnfriendCleanupHook } from "../application/occasion";
import type { Clock, EmailSender, ImageStore } from "../application/ports";
import { createRsvpService, createRsvpUnfriendCleanupHook } from "../application/rsvp";
import { normalizeAppBaseUrl } from "../config/env";
import type { DatabaseClient } from "../infrastructure/db/client";
import type { RsvpSigningSecret } from "../infrastructure/security/rsvp-token";
import { createSessionAuth } from "./auth-context";
import { registerFriendshipRoutes } from "./friendship-routes";
import { registerGalleryRoutes } from "./gallery-routes";
import { registerMemberAuthRoutes } from "./member-auth-routes";
import { registerMemoryRoutes } from "./memory-routes";
import { registerOccasionRoutes } from "./occasion-routes";
import { registerRsvpRoutes } from "./rsvp-routes";

const DEFAULT_APP_BASE_URL = "http://localhost:3000";

export type AppAdapters = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
  readonly emailSender: EmailSender;
  readonly imageStore: ImageStore;
  readonly appBaseUrl?: string;
  readonly rsvpSigningSecret?: RsvpSigningSecret;
  readonly onUnfriendCleanup?: readonly UnfriendCleanupHook[];
  readonly onUnfriendAfterCommitError?: (error: unknown) => void;
  readonly onStorageCleanupError?: (error: unknown) => void;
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

function createConfiguredOpenApiHono(): OpenAPIHono {
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) {
        const fields = result.error.issues.map((issue) => ({
          field: issue.path.length > 0 ? issue.path.join(".") : "body",
          code: "INVALID_INPUT",
        }));
        return c.json(
          {
            error: {
              code: "VALIDATION_FAILED" as const,
              fields,
            },
          },
          400,
        );
      }
      return undefined;
    },
  });

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      if (error.status === 400) {
        return c.json(
          {
            error: {
              code: "INVALID_JSON",
              message: "Request body must be valid JSON.",
            },
          },
          400,
        );
      }
      return error.getResponse();
    }

    return c.json(
      {
        error: {
          code: "INTERNAL_ERROR",
          message: "An unexpected error occurred.",
        },
      },
      500,
    );
  });

  return app;
}

function registerHealthRoute(app: OpenAPIHono, adapters: Pick<AppAdapters, "clock" | "db">): void {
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
}

function createAppServices(adapters: AppAdapters, appBaseUrl: string) {
  const authService = createMemberAuthService({
    db: adapters.db,
    clock: adapters.clock,
    emailSender: adapters.emailSender,
    appBaseUrl,
  });

  const friendshipService = createFriendshipService({
    db: adapters.db,
    clock: adapters.clock,
    onUnfriendCleanup: [
      createMemoryUnfriendCleanupHook({ imageStore: adapters.imageStore }),
      createOccasionUnfriendCleanupHook({ clock: adapters.clock }),
      createRsvpUnfriendCleanupHook({ clock: adapters.clock }),
      ...(adapters.onUnfriendCleanup ?? []),
    ],
    ...(adapters.onUnfriendAfterCommitError !== undefined
      ? { onAfterCommitError: adapters.onUnfriendAfterCommitError }
      : {}),
  });

  const memoryService = createMemoryService({
    db: adapters.db,
    clock: adapters.clock,
    imageStore: adapters.imageStore,
    ...(adapters.onStorageCleanupError !== undefined
      ? { onStorageCleanupError: adapters.onStorageCleanupError }
      : {}),
  });

  const galleryService = createGalleryService({
    db: adapters.db,
    clock: adapters.clock,
    imageStore: adapters.imageStore,
  });

  const occasionService = createOccasionService({
    db: adapters.db,
    clock: adapters.clock,
  });

  const rsvpService = createRsvpService({
    db: adapters.db,
    clock: adapters.clock,
    ...(adapters.rsvpSigningSecret !== undefined
      ? { rsvpSigningSecret: adapters.rsvpSigningSecret }
      : {}),
  });

  return {
    authService,
    friendshipService,
    memoryService,
    galleryService,
    occasionService,
    rsvpService,
  };
}

export function createApp(adapters: AppAdapters): OpenAPIHono {
  const normalizedBaseUrl = normalizeAppBaseUrl(adapters.appBaseUrl ?? DEFAULT_APP_BASE_URL);
  if (!normalizedBaseUrl.ok) {
    throw new Error(`Invalid appBaseUrl: ${adapters.appBaseUrl ?? DEFAULT_APP_BASE_URL}`);
  }
  const appBaseUrl = normalizedBaseUrl.value;

  const services = createAppServices(adapters, appBaseUrl);
  const sessionAuth = createSessionAuth(services.authService);
  const app = createConfiguredOpenApiHono();

  registerHealthRoute(app, adapters);

  registerMemberAuthRoutes(app, services.authService, sessionAuth, {
    cookieSecure: appBaseUrl.startsWith("https://"),
  });

  registerFriendshipRoutes(app, services.friendshipService, sessionAuth);
  registerMemoryRoutes(app, services.memoryService, sessionAuth);
  registerGalleryRoutes(app, services.galleryService, sessionAuth);
  registerOccasionRoutes(app, services.occasionService, sessionAuth);
  registerRsvpRoutes(app, services.rsvpService, sessionAuth);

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
