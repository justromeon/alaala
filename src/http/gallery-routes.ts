import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import type {
  GalleryMemoryVisibilityView,
  GalleryService,
  GalleryView,
  HiddenGalleryMemoryView,
  HiddenGalleryView,
  VisibleGalleryMemoryView,
} from "../application/gallery";
import type { HiddenMemoryState, VisibleMemoryState } from "../domain/memory";
import type { SessionAuth } from "./auth-context";
import {
  apiErrorBody,
  jsonApiErrorContent,
  jsonValidationErrorContent,
  memberSummarySchema,
  validationErrorBody,
} from "./responses";

const visibleGalleryMemorySchema = z
  .object({
    id: z.string(),
    author: memberSummarySchema,
    caption: z.string().nullable(),
    imageUrl: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("VisibleGalleryMemory");

const galleryResponseSchema = z
  .object({
    owner: memberSummarySchema,
    memories: z.array(visibleGalleryMemorySchema),
  })
  .openapi("GalleryResponse");

const hiddenGalleryMemorySchema = z
  .object({
    id: z.string(),
    author: memberSummarySchema,
    caption: z.string().nullable(),
    imageUrl: z.string(),
    hiddenAt: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("HiddenGalleryMemory");

const hiddenGalleryResponseSchema = z
  .object({
    owner: memberSummarySchema,
    memories: z.array(hiddenGalleryMemorySchema),
  })
  .openapi("HiddenGalleryResponse");

const hiddenVisibilitySchema = z.object({
  status: z.literal("hidden"),
  hiddenAt: z.string(),
});

const visibleVisibilitySchema = z.object({
  status: z.literal("visible"),
});

const hiddenMemoryEnvelopeSchema = z
  .object({
    memory: z
      .object({
        id: z.string(),
        author: memberSummarySchema,
        caption: z.string().nullable(),
        imageUrl: z.string(),
        visibility: hiddenVisibilitySchema,
        createdAt: z.string(),
        updatedAt: z.string(),
      })
      .openapi("HiddenGalleryMemoryResult"),
  })
  .openapi("HiddenMemoryEnvelope");

const visibleMemoryEnvelopeSchema = z
  .object({
    memory: z
      .object({
        id: z.string(),
        author: memberSummarySchema,
        caption: z.string().nullable(),
        imageUrl: z.string(),
        visibility: visibleVisibilitySchema,
        createdAt: z.string(),
        updatedAt: z.string(),
      })
      .openapi("VisibleGalleryMemoryResult"),
  })
  .openapi("VisibleMemoryEnvelope");

const memberIdParamSchema = z.object({
  memberId: z.string(),
});

const memoryIdParamSchema = z.object({
  memoryId: z.string(),
});

const getOwnGalleryRoute = createRoute({
  method: "get",
  path: "/api/galleries/me",
  tags: ["Gallery"],
  summary: "Fetch the authenticated Member's own private Gallery of visible Memories",
  responses: {
    200: {
      description: "Authenticated Member's visible Gallery",
      content: {
        "application/json": {
          schema: galleryResponseSchema,
        },
      },
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    503: {
      description: "Object storage is temporarily unavailable",
      content: jsonApiErrorContent,
    },
  },
});

const getOwnHiddenMemoriesRoute = createRoute({
  method: "get",
  path: "/api/galleries/me/hidden",
  tags: ["Gallery"],
  summary: "Fetch the authenticated Member's private list of hidden Memories",
  responses: {
    200: {
      description: "Authenticated Member's hidden Memories",
      content: {
        "application/json": {
          schema: hiddenGalleryResponseSchema,
        },
      },
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    503: {
      description: "Object storage is temporarily unavailable",
      content: jsonApiErrorContent,
    },
  },
});

const getMemberGalleryRoute = createRoute({
  method: "get",
  path: "/api/galleries/{memberId}",
  tags: ["Gallery"],
  summary: "Fetch a Member's private Gallery (owner or Accepted friend only)",
  request: {
    params: memberIdParamSchema,
  },
  responses: {
    200: {
      description: "Target Member's visible Gallery",
      content: {
        "application/json": {
          schema: galleryResponseSchema,
        },
      },
    },
    400: {
      description: "Invalid memberId format",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    403: {
      description: "Only the Gallery owner or an Accepted friend may view this Gallery",
      content: jsonApiErrorContent,
    },
    503: {
      description: "Object storage is temporarily unavailable",
      content: jsonApiErrorContent,
    },
  },
});

const getMemberHiddenMemoriesRoute = createRoute({
  method: "get",
  path: "/api/galleries/{memberId}/hidden",
  tags: ["Gallery"],
  summary: "Fetch a Member's private hidden Memories (strictly Gallery owner only)",
  request: {
    params: memberIdParamSchema,
  },
  responses: {
    200: {
      description: "Gallery owner's hidden Memories",
      content: {
        "application/json": {
          schema: hiddenGalleryResponseSchema,
        },
      },
    },
    400: {
      description: "Invalid memberId format",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    403: {
      description: "Only the Gallery owner can view hidden Memories",
      content: jsonApiErrorContent,
    },
    503: {
      description: "Object storage is temporarily unavailable",
      content: jsonApiErrorContent,
    },
  },
});

const hideMemoryRoute = createRoute({
  method: "post",
  path: "/api/memories/{memoryId}/hide",
  tags: ["Gallery"],
  summary: "Hide a Memory on the authenticated Member's own Gallery without unfriending its author",
  request: {
    params: memoryIdParamSchema,
  },
  responses: {
    200: {
      description: "Memory hidden on the owner's Gallery",
      content: {
        "application/json": {
          schema: hiddenMemoryEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid memoryId format",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    403: {
      description: "Only the Gallery owner (recipient) can hide this Memory",
      content: jsonApiErrorContent,
    },
    404: {
      description: "Memory not found",
      content: jsonApiErrorContent,
    },
    503: {
      description: "Object storage is temporarily unavailable",
      content: jsonApiErrorContent,
    },
  },
});

const unhideMemoryRoute = createRoute({
  method: "post",
  path: "/api/memories/{memoryId}/unhide",
  tags: ["Gallery"],
  summary: "Unhide a previously hidden Memory on the authenticated Member's own Gallery",
  request: {
    params: memoryIdParamSchema,
  },
  responses: {
    200: {
      description: "Memory restored to visible state on the owner's Gallery",
      content: {
        "application/json": {
          schema: visibleMemoryEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid memoryId format",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    403: {
      description: "Only the Gallery owner (recipient) can unhide this Memory",
      content: jsonApiErrorContent,
    },
    404: {
      description: "Memory not found",
      content: jsonApiErrorContent,
    },
    503: {
      description: "Object storage is temporarily unavailable",
      content: jsonApiErrorContent,
    },
  },
});

function serializeVisibleGalleryMemory(
  view: VisibleGalleryMemoryView,
): z.infer<typeof visibleGalleryMemorySchema> {
  return {
    id: view.id,
    author: {
      id: view.author.id,
      handle: view.author.handle,
      displayName: view.author.displayName,
    },
    caption: view.caption ?? null,
    imageUrl: view.imageUrl,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  };
}

function serializeHiddenGalleryMemory(
  view: HiddenGalleryMemoryView,
): z.infer<typeof hiddenGalleryMemorySchema> {
  return {
    id: view.id,
    author: {
      id: view.author.id,
      handle: view.author.handle,
      displayName: view.author.displayName,
    },
    caption: view.caption ?? null,
    imageUrl: view.imageUrl,
    hiddenAt: view.hiddenAt,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  };
}

function serializeGalleryView(view: GalleryView): z.infer<typeof galleryResponseSchema> {
  return {
    owner: {
      id: view.owner.id,
      handle: view.owner.handle,
      displayName: view.owner.displayName,
    },
    memories: view.memories.map(serializeVisibleGalleryMemory),
  };
}

function serializeHiddenGalleryView(
  view: HiddenGalleryView,
): z.infer<typeof hiddenGalleryResponseSchema> {
  return {
    owner: {
      id: view.owner.id,
      handle: view.owner.handle,
      displayName: view.owner.displayName,
    },
    memories: view.memories.map(serializeHiddenGalleryMemory),
  };
}

function serializeHiddenMemoryEnvelope(
  view: GalleryMemoryVisibilityView<HiddenMemoryState>,
): z.infer<typeof hiddenMemoryEnvelopeSchema> {
  return {
    memory: {
      id: view.id,
      author: {
        id: view.author.id,
        handle: view.author.handle,
        displayName: view.author.displayName,
      },
      caption: view.caption ?? null,
      imageUrl: view.imageUrl,
      visibility: {
        status: "hidden",
        hiddenAt: view.visibility.hiddenAt,
      },
      createdAt: view.createdAt,
      updatedAt: view.updatedAt,
    },
  };
}

function serializeVisibleMemoryEnvelope(
  view: GalleryMemoryVisibilityView<VisibleMemoryState>,
): z.infer<typeof visibleMemoryEnvelopeSchema> {
  return {
    memory: {
      id: view.id,
      author: {
        id: view.author.id,
        handle: view.author.handle,
        displayName: view.author.displayName,
      },
      caption: view.caption ?? null,
      imageUrl: view.imageUrl,
      visibility: {
        status: "visible",
      },
      createdAt: view.createdAt,
      updatedAt: view.updatedAt,
    },
  };
}

function registerGetOwnGalleryRoute(
  app: OpenAPIHono,
  galleryService: GalleryService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(getOwnGalleryRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const result = await galleryService.getGallery(actor.id, actor.id);
    if (!result.ok) {
      return c.json(
        apiErrorBody("STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable."),
        503,
      );
    }

    return c.json(serializeGalleryView(result.value), 200);
  });
}

function registerGetOwnHiddenMemoriesRoute(
  app: OpenAPIHono,
  galleryService: GalleryService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(getOwnHiddenMemoriesRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const result = await galleryService.getHiddenMemories(actor.id, actor.id);
    if (!result.ok) {
      return c.json(
        apiErrorBody("STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable."),
        503,
      );
    }

    return c.json(serializeHiddenGalleryView(result.value), 200);
  });
}

function registerGetMemberGalleryRoute(
  app: OpenAPIHono,
  galleryService: GalleryService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(getMemberGalleryRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { memberId } = c.req.valid("param");
    const result = await galleryService.getGallery(actor.id, memberId);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_MEMBER_ID":
          return c.json(validationErrorBody([{ field: "memberId", code: result.error.code }]), 400);
        case "NOT_ACCEPTED_FRIEND":
          return c.json(
            apiErrorBody(
              "NOT_ACCEPTED_FRIEND",
              "Only the Gallery owner or an accepted friend can view this Gallery.",
            ),
            403,
          );
        case "STORAGE_UNAVAILABLE":
          return c.json(
            apiErrorBody("STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable."),
            503,
          );
      }
    }

    return c.json(serializeGalleryView(result.value), 200);
  });
}

function registerGetMemberHiddenMemoriesRoute(
  app: OpenAPIHono,
  galleryService: GalleryService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(getMemberHiddenMemoriesRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { memberId } = c.req.valid("param");
    const result = await galleryService.getHiddenMemories(actor.id, memberId);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_MEMBER_ID":
          return c.json(validationErrorBody([{ field: "memberId", code: result.error.code }]), 400);
        case "GALLERY_OWNER_REQUIRED":
          return c.json(
            apiErrorBody(
              "GALLERY_OWNER_REQUIRED",
              "Only the Gallery owner can view hidden Memories.",
            ),
            403,
          );
        case "STORAGE_UNAVAILABLE":
          return c.json(
            apiErrorBody("STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable."),
            503,
          );
      }
    }

    return c.json(serializeHiddenGalleryView(result.value), 200);
  });
}

function registerHideMemoryRoute(
  app: OpenAPIHono,
  galleryService: GalleryService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(hideMemoryRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { memoryId } = c.req.valid("param");
    const result = await galleryService.hideMemory(actor.id, memoryId);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_MEMORY_ID":
          return c.json(validationErrorBody([{ field: "memoryId", code: result.error.code }]), 400);
        case "ONLY_RECIPIENT_CAN_HIDE":
          return c.json(
            apiErrorBody("ONLY_RECIPIENT_CAN_HIDE", "Only the Gallery owner can hide this Memory."),
            403,
          );
        case "MEMORY_NOT_FOUND":
          return c.json(apiErrorBody("MEMORY_NOT_FOUND", "Memory not found."), 404);
        case "STORAGE_UNAVAILABLE":
          return c.json(
            apiErrorBody("STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable."),
            503,
          );
      }
    }

    return c.json(serializeHiddenMemoryEnvelope(result.value), 200);
  });
}

function registerUnhideMemoryRoute(
  app: OpenAPIHono,
  galleryService: GalleryService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(unhideMemoryRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { memoryId } = c.req.valid("param");
    const result = await galleryService.unhideMemory(actor.id, memoryId);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_MEMORY_ID":
          return c.json(validationErrorBody([{ field: "memoryId", code: result.error.code }]), 400);
        case "ONLY_RECIPIENT_CAN_UNHIDE":
          return c.json(
            apiErrorBody(
              "ONLY_RECIPIENT_CAN_UNHIDE",
              "Only the Gallery owner can unhide this Memory.",
            ),
            403,
          );
        case "MEMORY_NOT_FOUND":
          return c.json(apiErrorBody("MEMORY_NOT_FOUND", "Memory not found."), 404);
        case "STORAGE_UNAVAILABLE":
          return c.json(
            apiErrorBody("STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable."),
            503,
          );
      }
    }

    return c.json(serializeVisibleMemoryEnvelope(result.value), 200);
  });
}

export function registerGalleryRoutes(
  app: OpenAPIHono,
  galleryService: GalleryService,
  sessionAuth: SessionAuth,
): void {
  app.use("/api/galleries/*", sessionAuth.requireAuthMiddleware);
  app.use("/api/memories/:memoryId/hide", sessionAuth.requireAuthMiddleware);
  app.use("/api/memories/:memoryId/unhide", sessionAuth.requireAuthMiddleware);

  registerGetOwnGalleryRoute(app, galleryService, sessionAuth);
  registerGetOwnHiddenMemoriesRoute(app, galleryService, sessionAuth);
  registerGetMemberGalleryRoute(app, galleryService, sessionAuth);
  registerGetMemberHiddenMemoriesRoute(app, galleryService, sessionAuth);
  registerHideMemoryRoute(app, galleryService, sessionAuth);
  registerUnhideMemoryRoute(app, galleryService, sessionAuth);
}
