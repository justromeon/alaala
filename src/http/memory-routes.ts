import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import type { AuthoredMemoryView, MemoryService } from "../application/memory";
import { MAX_CAPTION_LENGTH } from "../domain/memory";
import { MAX_IMAGE_BYTES } from "../infrastructure/storage/image-pipeline";
import type { SessionAuth } from "./auth-context";
import {
  apiErrorBody,
  apiErrorResponseSchema,
  validationErrorBody,
  validationErrorResponseSchema,
} from "./responses";

const memoryRecipientSchema = z
  .object({
    id: z.string(),
    handle: z.string(),
    displayName: z.string(),
  })
  .openapi("MemoryRecipientSummary");

const authoredMemorySchema = z
  .object({
    id: z.string(),
    recipient: memoryRecipientSchema,
    caption: z.string().nullable(),
    imageUrl: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("AuthoredMemory");

const authoredMemoryEnvelopeSchema = z
  .object({
    memory: authoredMemorySchema,
  })
  .openapi("AuthoredMemoryEnvelope");

const authoredMemoriesListResponseSchema = z
  .object({
    memories: z.array(authoredMemorySchema),
  })
  .openapi("AuthoredMemoriesListResponse");

const deleteMemoryResponseSchema = z
  .object({
    deleted: z.literal(true),
    memoryId: z.string(),
    recipientId: z.string(),
  })
  .openapi("DeleteMemoryResponse");

const friendIdParamSchema = z.object({
  friendId: z.string(),
});

const jsonApiErrorContent = {
  "application/json": {
    schema: apiErrorResponseSchema,
  },
};

const jsonValidationErrorContent = {
  "application/json": {
    schema: validationErrorResponseSchema,
  },
};

const putMemoryRoute = createRoute({
  method: "put",
  path: "/api/friendships/{friendId}/memory",
  tags: ["Memories"],
  summary: "Assign or replace the authenticated Member's Memory for an accepted friend",
  request: {
    params: friendIdParamSchema,
    body: {
      required: true,
      content: {
        "multipart/form-data": {
          schema: {
            type: "object",
            required: ["image"],
            properties: {
              image: {
                type: "string",
                format: "binary",
                description: "JPEG, PNG, or WebP image file (up to 5 MiB)",
              },
              caption: {
                type: "string",
                maxLength: MAX_CAPTION_LENGTH,
                description: "Optional caption (up to 200 trimmed characters)",
              },
            },
          },
        },
      },
    },
  },
  responses: {
    200: {
      description: "Existing Memory replaced with a new versioned image",
      content: {
        "application/json": {
          schema: authoredMemoryEnvelopeSchema,
        },
      },
    },
    201: {
      description: "New Memory assigned to accepted friend",
      content: {
        "application/json": {
          schema: authoredMemoryEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid friendId, multipart body, caption, or image",
      content: {
        "application/json": {
          schema: z.union([validationErrorResponseSchema, apiErrorResponseSchema]),
        },
      },
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    403: {
      description: "Only an Accepted friend can assign or replace a Memory",
      content: jsonApiErrorContent,
    },
    413: {
      description: "Uploaded image exceeds the maximum allowed size",
      content: jsonApiErrorContent,
    },
    503: {
      description: "Object storage is temporarily unavailable",
      content: jsonApiErrorContent,
    },
  },
});

const deleteMemoryRoute = createRoute({
  method: "delete",
  path: "/api/friendships/{friendId}/memory",
  tags: ["Memories"],
  summary: "Delete the Memory the authenticated Member assigned to a friend",
  request: {
    params: friendIdParamSchema,
  },
  responses: {
    200: {
      description: "Memory deleted from database and object storage",
      content: {
        "application/json": {
          schema: deleteMemoryResponseSchema,
        },
      },
    },
    400: {
      description: "Invalid friendId format",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    404: {
      description: "No Memory authored for this friend",
      content: jsonApiErrorContent,
    },
  },
});

const listAuthoredMemoriesRoute = createRoute({
  method: "get",
  path: "/api/memories/authored",
  tags: ["Memories"],
  summary: "List all Memories authored by the authenticated Member with bucketed presigned URLs",
  responses: {
    200: {
      description: "Authored Memories list",
      content: {
        "application/json": {
          schema: authoredMemoriesListResponseSchema,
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

function serializeAuthoredMemory(view: AuthoredMemoryView): z.infer<typeof authoredMemorySchema> {
  return {
    id: view.id,
    recipient: {
      id: view.recipient.id,
      handle: view.recipient.handle,
      displayName: view.recipient.displayName,
    },
    caption: view.caption ?? null,
    imageUrl: view.imageUrl,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  };
}

function isMultipartContentType(headerValue: string | undefined): boolean {
  if (headerValue === undefined) {
    return false;
  }
  const essence = headerValue.split(";")[0]?.trim().toLowerCase();
  return essence === "multipart/form-data";
}

export function registerMemoryRoutes(
  app: OpenAPIHono,
  memoryService: MemoryService,
  sessionAuth: SessionAuth,
): void {
  app.use("/api/friendships/:friendId/memory", sessionAuth.requireAuthMiddleware);
  app.use("/api/memories/*", sessionAuth.requireAuthMiddleware);

  app.openapi(putMemoryRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { friendId } = c.req.valid("param");

    if (!isMultipartContentType(c.req.header("content-type"))) {
      return c.json(
        apiErrorBody("INVALID_MULTIPART", "Request must use multipart/form-data."),
        400,
      );
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      return c.json(
        apiErrorBody("INVALID_MULTIPART", "Request body must be valid multipart/form-data."),
        400,
      );
    }

    const rawImage = formData.get("image");
    if (rawImage === null) {
      return c.json(validationErrorBody([{ field: "image", code: "REQUIRED" }]), 400);
    }
    if (typeof rawImage === "string") {
      return c.json(validationErrorBody([{ field: "image", code: "INVALID_FILE" }]), 400);
    }

    const rawCaptionEntry = formData.get("caption");
    let rawCaption: string | undefined;
    if (rawCaptionEntry !== null) {
      if (typeof rawCaptionEntry !== "string") {
        return c.json(validationErrorBody([{ field: "caption", code: "INVALID_INPUT" }]), 400);
      }
      rawCaption = rawCaptionEntry;
    }

    if (rawImage.size > MAX_IMAGE_BYTES) {
      return c.json(
        apiErrorBody(
          "IMAGE_TOO_LARGE",
          `Image exceeds the maximum allowed size of ${String(MAX_IMAGE_BYTES)} bytes.`,
        ),
        413,
      );
    }

    const imageBytes = new Uint8Array(await rawImage.arrayBuffer());

    const result = await memoryService.assignOrReplaceMemory({
      actorId: actor.id,
      rawRecipientId: friendId,
      rawCaption,
      imageBytes,
    });

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_RECIPIENT_ID":
          return c.json(validationErrorBody([{ field: "friendId", code: result.error.code }]), 400);
        case "INVALID_CAPTION":
          return c.json(validationErrorBody([{ field: "caption", code: result.error.code }]), 400);
        case "SELF_MEMORY_NOT_ALLOWED":
          return c.json(
            apiErrorBody("SELF_MEMORY_NOT_ALLOWED", "You cannot assign a Memory to yourself."),
            403,
          );
        case "NOT_ACCEPTED_FRIEND":
          return c.json(
            apiErrorBody(
              "NOT_ACCEPTED_FRIEND",
              "Only an accepted friend can assign or replace a Memory for this Member.",
            ),
            403,
          );
        case "INVALID_IMAGE":
          return c.json(apiErrorBody("INVALID_IMAGE", result.error.reason), 400);
        case "IMAGE_TOO_LARGE":
          return c.json(
            apiErrorBody(
              "IMAGE_TOO_LARGE",
              `Image exceeds the maximum allowed size of ${String(result.error.maxBytes)} bytes.`,
            ),
            413,
          );
        case "STORAGE_UNAVAILABLE":
          return c.json(
            apiErrorBody("STORAGE_UNAVAILABLE", "Image storage is temporarily unavailable."),
            503,
          );
      }
    }

    return c.json(
      {
        memory: serializeAuthoredMemory(result.value.memory),
      },
      result.value.created ? 201 : 200,
    );
  });

  app.openapi(deleteMemoryRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { friendId } = c.req.valid("param");
    const result = await memoryService.deleteMemory(actor.id, friendId);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_RECIPIENT_ID":
          return c.json(validationErrorBody([{ field: "friendId", code: result.error.code }]), 400);
        case "MEMORY_NOT_FOUND":
          return c.json(apiErrorBody("MEMORY_NOT_FOUND", "No Memory found for that friend."), 404);
      }
    }

    return c.json(
      {
        deleted: true as const,
        memoryId: result.value.memoryId,
        recipientId: result.value.recipientId,
      },
      200,
    );
  });

  app.openapi(listAuthoredMemoriesRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const result = await memoryService.listAuthoredMemories(actor.id);
    if (!result.ok) {
      return c.json(
        apiErrorBody(result.error.kind, "Image storage is temporarily unavailable."),
        503,
      );
    }

    return c.json(
      {
        memories: result.value.map(serializeAuthoredMemory),
      },
      200,
    );
  });
}
