import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import type { MemberSummary } from "../application/friendship";
import type { OccasionService, OccasionView } from "../application/occasion";
import type { SessionAuth } from "./auth-context";
import {
  apiErrorBody,
  apiErrorResponseSchema,
  jsonApiErrorContent,
  jsonValidationErrorContent,
  memberSummarySchema,
  validationErrorBody,
  validationErrorResponseSchema,
} from "./responses";

const occasionLinksSchema = z
  .object({
    facebookUrl: z.string().nullable(),
    websiteUrl: z.string().nullable(),
    googleMapsUrl: z.string().nullable(),
    externalSignupUrl: z.string().nullable(),
  })
  .openapi("OccasionLinks");

const occasionLinksInputSchema = z
  .object({
    facebookUrl: z.string().nullable().optional(),
    websiteUrl: z.string().nullable().optional(),
    googleMapsUrl: z.string().nullable().optional(),
    externalSignupUrl: z.string().nullable().optional(),
  })
  .strict();

const occasionRecurrenceSchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("one_off"),
      date: z.string(),
    }),
    z.object({
      kind: z.literal("annual"),
      date: z.string(),
      isDefaultBirthday: z.boolean(),
    }),
  ])
  .openapi("OccasionRecurrence");

const occasionAudienceSchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("all_friends"),
    }),
    z.object({
      kind: z.literal("selected_friends"),
      invitees: z.array(memberSummarySchema),
    }),
  ])
  .openapi("OccasionAudience");

const occasionAudienceInputSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("all_friends"),
    })
    .strict(),
  z
    .object({
      kind: z.literal("selected_friends"),
      inviteeIds: z.array(z.string()),
    })
    .strict(),
]);

const occasionLifecycleSchema = z
  .discriminatedUnion("status", [
    z.object({
      status: z.literal("active"),
    }),
    z.object({
      status: z.literal("paused"),
      pausedAt: z.string(),
    }),
    z.object({
      status: z.literal("cancelled"),
      cancelledAt: z.string(),
    }),
  ])
  .openapi("OccasionLifecycle");

const occasionResponseSchema = z
  .object({
    id: z.string(),
    hostId: z.string(),
    title: z.string(),
    message: z.string().nullable(),
    recurrence: occasionRecurrenceSchema,
    localTime: z.string().nullable(),
    leadDays: z.number().int(),
    audience: occasionAudienceSchema,
    links: occasionLinksSchema,
    lifecycle: occasionLifecycleSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Occasion");

const occasionEnvelopeSchema = z
  .object({
    occasion: occasionResponseSchema,
  })
  .openapi("OccasionEnvelope");

const occasionListResponseSchema = z
  .object({
    occasions: z.array(occasionResponseSchema),
  })
  .openapi("OccasionListResponse");

const deleteOccasionResponseSchema = z
  .object({
    deleted: z.literal(true),
    occasionId: z.string(),
  })
  .openapi("DeleteOccasionResponse");

const createOccasionRequestSchema = z
  .object({
    title: z.string(),
    message: z.string().nullable().optional(),
    recurrence: z.union([z.literal("one_off"), z.literal("annual")]),
    date: z.string(),
    localTime: z.string().nullable().optional(),
    leadDays: z.number(),
    audience: occasionAudienceInputSchema,
    links: occasionLinksInputSchema.optional(),
  })
  .strict()
  .openapi("CreateOccasionRequest");

const updateOccasionRequestSchema = z
  .object({
    title: z.string().optional(),
    message: z.string().nullable().optional(),
    recurrence: z.union([z.literal("one_off"), z.literal("annual")]).optional(),
    date: z.string().optional(),
    localTime: z.string().nullable().optional(),
    leadDays: z.number().optional(),
    audience: occasionAudienceInputSchema.optional(),
    links: occasionLinksInputSchema.optional(),
  })
  .strict()
  .openapi("UpdateOccasionRequest");

const occasionIdParamSchema = z.object({
  occasionId: z.string(),
});

function lifecycleErrorResponses(conflictDescription: string) {
  return {
    400: {
      description: "Invalid occasionId format",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    404: {
      description: "Occasion not found",
      content: jsonApiErrorContent,
    },
    409: {
      description: conflictDescription,
      content: jsonApiErrorContent,
    },
  };
}

const createOccasionRoute = createRoute({
  method: "post",
  path: "/api/occasions",
  tags: ["Occasions"],
  summary: "Create a custom one-off or annual Occasion",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: createOccasionRequestSchema,
        },
      },
    },
  },
  responses: {
    201: {
      description: "Custom Occasion created in Active state",
      content: {
        "application/json": {
          schema: occasionEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid Occasion fields or non-friend invitees",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
  },
});

const listOccasionsRoute = createRoute({
  method: "get",
  path: "/api/occasions",
  tags: ["Occasions"],
  summary: "List all Occasions hosted by the authenticated Member",
  responses: {
    200: {
      description: "Hosted Occasions (including default Birthday)",
      content: {
        "application/json": {
          schema: occasionListResponseSchema,
        },
      },
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
  },
});

const getOccasionRoute = createRoute({
  method: "get",
  path: "/api/occasions/{occasionId}",
  tags: ["Occasions"],
  summary: "Read a single Occasion hosted by the authenticated Member",
  request: {
    params: occasionIdParamSchema,
  },
  responses: {
    200: {
      description: "Hosted Occasion details",
      content: {
        "application/json": {
          schema: occasionEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid occasionId format",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    404: {
      description: "Occasion not found",
      content: jsonApiErrorContent,
    },
  },
});

const updateOccasionRoute = createRoute({
  method: "patch",
  path: "/api/occasions/{occasionId}",
  tags: ["Occasions"],
  summary: "Update fields on a hosted Occasion",
  request: {
    params: occasionIdParamSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: updateOccasionRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: "Occasion updated",
      content: {
        "application/json": {
          schema: occasionEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid occasionId, invalid fields, empty update, or non-friend invitees",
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
    404: {
      description: "Occasion not found",
      content: jsonApiErrorContent,
    },
    409: {
      description: "Occasion state or default Birthday invariant prevents this update",
      content: jsonApiErrorContent,
    },
  },
});

const pauseOccasionRoute = createRoute({
  method: "post",
  path: "/api/occasions/{occasionId}/pause",
  tags: ["Occasions"],
  summary: "Pause an Active annual Occasion",
  request: {
    params: occasionIdParamSchema,
  },
  responses: {
    200: {
      description: "Annual Occasion paused",
      content: {
        "application/json": {
          schema: occasionEnvelopeSchema,
        },
      },
    },
    ...lifecycleErrorResponses("Occasion cannot be paused in its current recurrence or state"),
  },
});

const resumeOccasionRoute = createRoute({
  method: "post",
  path: "/api/occasions/{occasionId}/resume",
  tags: ["Occasions"],
  summary: "Resume a Paused annual Occasion",
  request: {
    params: occasionIdParamSchema,
  },
  responses: {
    200: {
      description: "Annual Occasion resumed to Active state",
      content: {
        "application/json": {
          schema: occasionEnvelopeSchema,
        },
      },
    },
    ...lifecycleErrorResponses("Occasion cannot be resumed in its current recurrence or state"),
  },
});

const cancelOccasionRoute = createRoute({
  method: "post",
  path: "/api/occasions/{occasionId}/cancel",
  tags: ["Occasions"],
  summary: "Cancel a custom Occasion while preserving historical reminder state",
  request: {
    params: occasionIdParamSchema,
  },
  responses: {
    200: {
      description: "Custom Occasion transitioned to Cancelled",
      content: {
        "application/json": {
          schema: occasionEnvelopeSchema,
        },
      },
    },
    ...lifecycleErrorResponses(
      "Default Birthday or already-cancelled Occasion cannot be cancelled",
    ),
  },
});

const deleteOccasionRoute = createRoute({
  method: "delete",
  path: "/api/occasions/{occasionId}",
  tags: ["Occasions"],
  summary: "Hard-delete a custom Occasion that has no sent Occasion Reminders",
  request: {
    params: occasionIdParamSchema,
  },
  responses: {
    200: {
      description: "Custom Occasion removed cleanly",
      content: {
        "application/json": {
          schema: deleteOccasionResponseSchema,
        },
      },
    },
    ...lifecycleErrorResponses(
      "Default Birthday or Occasion with sent reminders cannot be deleted",
    ),
  },
});

function serializeMemberSummary(member: MemberSummary): z.infer<typeof memberSummarySchema> {
  return {
    id: member.id,
    handle: member.handle,
    displayName: member.displayName,
  };
}

function serializeRecurrence(
  occasion: OccasionView["occasion"],
): z.infer<typeof occasionRecurrenceSchema> {
  switch (occasion.kind) {
    case "one_off":
      return { kind: "one_off", date: occasion.date };
    case "annual":
      return { kind: "annual", date: occasion.date, isDefaultBirthday: false };
    case "default_birthday":
      return { kind: "annual", date: occasion.date, isDefaultBirthday: true };
  }
}

function serializeOccasion(view: OccasionView): z.infer<typeof occasionResponseSchema> {
  const { occasion, audienceView } = view;
  return {
    id: occasion.id,
    hostId: occasion.hostId,
    title: occasion.title,
    message: occasion.message ?? null,
    recurrence: serializeRecurrence(occasion),
    localTime: occasion.localTime ?? null,
    leadDays: occasion.leadDays,
    audience:
      audienceView.kind === "all_friends"
        ? { kind: "all_friends" }
        : {
            kind: "selected_friends",
            invitees: audienceView.invitees.map(serializeMemberSummary),
          },
    links: {
      facebookUrl: occasion.links.facebookUrl ?? null,
      websiteUrl: occasion.links.websiteUrl ?? null,
      googleMapsUrl: occasion.links.googleMapsUrl ?? null,
      externalSignupUrl: occasion.links.externalSignupUrl ?? null,
    },
    lifecycle: occasion.lifecycle,
    createdAt: occasion.createdAt,
    updatedAt: occasion.updatedAt,
  };
}

function registerCreateOccasionRoute(
  app: OpenAPIHono,
  occasionService: OccasionService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(createOccasionRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const body = c.req.valid("json");
    const result = await occasionService.createOccasion(actor.id, body);
    if (!result.ok) {
      return c.json(validationErrorBody(result.error.fields), 400);
    }

    return c.json({ occasion: serializeOccasion(result.value) }, 201);
  });
}

function registerListOccasionsRoute(
  app: OpenAPIHono,
  occasionService: OccasionService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(listOccasionsRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const list = await occasionService.listOccasions(actor.id);
    return c.json({ occasions: list.map(serializeOccasion) }, 200);
  });
}

function registerGetOccasionRoute(
  app: OpenAPIHono,
  occasionService: OccasionService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(getOccasionRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { occasionId } = c.req.valid("param");
    const result = await occasionService.getOccasion(actor.id, occasionId);
    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_OCCASION_ID":
          return c.json(
            validationErrorBody([{ field: "occasionId", code: result.error.code }]),
            400,
          );
        case "OCCASION_NOT_FOUND":
          return c.json(apiErrorBody("OCCASION_NOT_FOUND", "Occasion not found."), 404);
      }
    }

    return c.json({ occasion: serializeOccasion(result.value) }, 200);
  });
}

function registerUpdateOccasionRoute(
  app: OpenAPIHono,
  occasionService: OccasionService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(updateOccasionRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { occasionId } = c.req.valid("param");
    const body = c.req.valid("json");
    const result = await occasionService.updateOccasion(actor.id, occasionId, body);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_OCCASION_ID":
          return c.json(
            validationErrorBody([{ field: "occasionId", code: result.error.code }]),
            400,
          );
        case "VALIDATION_FAILED":
          return c.json(validationErrorBody(result.error.fields), 400);
        case "OCCASION_NOT_FOUND":
          return c.json(apiErrorBody("OCCASION_NOT_FOUND", "Occasion not found."), 404);
        case "OCCASION_CANCELLED":
          return c.json(
            apiErrorBody("OCCASION_CANCELLED", "A cancelled Occasion cannot be updated."),
            409,
          );
        case "DEFAULT_BIRTHDAY_MUST_BE_ANNUAL":
          return c.json(
            apiErrorBody(
              "DEFAULT_BIRTHDAY_MUST_BE_ANNUAL",
              "Your default Birthday Occasion must remain annual.",
            ),
            409,
          );
        case "DEFAULT_BIRTHDAY_DATE_MANAGED_BY_PROFILE":
          return c.json(
            apiErrorBody(
              "DEFAULT_BIRTHDAY_DATE_MANAGED_BY_PROFILE",
              "Update your profile birthdate to change your default Birthday Occasion date.",
            ),
            409,
          );
        case "PAUSED_OCCASION_MUST_BE_ANNUAL":
          return c.json(
            apiErrorBody(
              "PAUSED_OCCASION_MUST_BE_ANNUAL",
              "Resume this annual Occasion before switching it to one-off.",
            ),
            409,
          );
      }
    }

    return c.json({ occasion: serializeOccasion(result.value) }, 200);
  });
}

function registerPauseOccasionRoute(
  app: OpenAPIHono,
  occasionService: OccasionService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(pauseOccasionRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { occasionId } = c.req.valid("param");
    const result = await occasionService.pauseOccasion(actor.id, occasionId);
    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_OCCASION_ID":
          return c.json(
            validationErrorBody([{ field: "occasionId", code: result.error.code }]),
            400,
          );
        case "OCCASION_NOT_FOUND":
          return c.json(apiErrorBody("OCCASION_NOT_FOUND", "Occasion not found."), 404);
        case "ONLY_ANNUAL_CAN_BE_PAUSED":
          return c.json(
            apiErrorBody("ONLY_ANNUAL_CAN_BE_PAUSED", "Only annual Occasions can be paused."),
            409,
          );
        case "ALREADY_PAUSED":
          return c.json(apiErrorBody("ALREADY_PAUSED", "This Occasion is already paused."), 409);
        case "OCCASION_CANCELLED":
          return c.json(
            apiErrorBody("OCCASION_CANCELLED", "A cancelled Occasion cannot be paused."),
            409,
          );
      }
    }

    return c.json({ occasion: serializeOccasion(result.value) }, 200);
  });
}

function registerResumeOccasionRoute(
  app: OpenAPIHono,
  occasionService: OccasionService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(resumeOccasionRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { occasionId } = c.req.valid("param");
    const result = await occasionService.resumeOccasion(actor.id, occasionId);
    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_OCCASION_ID":
          return c.json(
            validationErrorBody([{ field: "occasionId", code: result.error.code }]),
            400,
          );
        case "OCCASION_NOT_FOUND":
          return c.json(apiErrorBody("OCCASION_NOT_FOUND", "Occasion not found."), 404);
        case "ONLY_ANNUAL_CAN_BE_RESUMED":
          return c.json(
            apiErrorBody("ONLY_ANNUAL_CAN_BE_RESUMED", "Only annual Occasions can be resumed."),
            409,
          );
        case "NOT_PAUSED":
          return c.json(apiErrorBody("NOT_PAUSED", "Only a paused Occasion can be resumed."), 409);
        case "OCCASION_CANCELLED":
          return c.json(
            apiErrorBody("OCCASION_CANCELLED", "A cancelled Occasion cannot be resumed."),
            409,
          );
      }
    }

    return c.json({ occasion: serializeOccasion(result.value) }, 200);
  });
}

function registerCancelOccasionRoute(
  app: OpenAPIHono,
  occasionService: OccasionService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(cancelOccasionRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { occasionId } = c.req.valid("param");
    const result = await occasionService.cancelOccasion(actor.id, occasionId);
    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_OCCASION_ID":
          return c.json(
            validationErrorBody([{ field: "occasionId", code: result.error.code }]),
            400,
          );
        case "OCCASION_NOT_FOUND":
          return c.json(apiErrorBody("OCCASION_NOT_FOUND", "Occasion not found."), 404);
        case "DEFAULT_BIRTHDAY_CANNOT_BE_CANCELLED":
          return c.json(
            apiErrorBody(
              "DEFAULT_BIRTHDAY_CANNOT_BE_CANCELLED",
              "Your default Birthday Occasion cannot be cancelled; pause it instead.",
            ),
            409,
          );
        case "ALREADY_CANCELLED":
          return c.json(
            apiErrorBody("ALREADY_CANCELLED", "This Occasion is already cancelled."),
            409,
          );
      }
    }

    return c.json({ occasion: serializeOccasion(result.value) }, 200);
  });
}

function registerDeleteOccasionRoute(
  app: OpenAPIHono,
  occasionService: OccasionService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(deleteOccasionRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { occasionId } = c.req.valid("param");
    const result = await occasionService.deleteOccasion(actor.id, occasionId);
    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_OCCASION_ID":
          return c.json(
            validationErrorBody([{ field: "occasionId", code: result.error.code }]),
            400,
          );
        case "OCCASION_NOT_FOUND":
          return c.json(apiErrorBody("OCCASION_NOT_FOUND", "Occasion not found."), 404);
        case "DEFAULT_BIRTHDAY_CANNOT_BE_DELETED":
          return c.json(
            apiErrorBody(
              "DEFAULT_BIRTHDAY_CANNOT_BE_DELETED",
              "Your default Birthday Occasion cannot be deleted; pause it instead.",
            ),
            409,
          );
        case "OCCASION_HAS_SENT_REMINDERS":
          return c.json(
            apiErrorBody(
              "OCCASION_HAS_SENT_REMINDERS",
              "This Occasion already has sent reminders and cannot be deleted; cancel it instead.",
            ),
            409,
          );
      }
    }

    return c.json({ deleted: true as const, occasionId: result.value }, 200);
  });
}

export function registerOccasionRoutes(
  app: OpenAPIHono,
  occasionService: OccasionService,
  sessionAuth: SessionAuth,
): void {
  app.use("/api/occasions", sessionAuth.requireAuthMiddleware);
  app.use("/api/occasions/*", sessionAuth.requireAuthMiddleware);

  registerCreateOccasionRoute(app, occasionService, sessionAuth);
  registerListOccasionsRoute(app, occasionService, sessionAuth);
  registerGetOccasionRoute(app, occasionService, sessionAuth);
  registerUpdateOccasionRoute(app, occasionService, sessionAuth);
  registerPauseOccasionRoute(app, occasionService, sessionAuth);
  registerResumeOccasionRoute(app, occasionService, sessionAuth);
  registerCancelOccasionRoute(app, occasionService, sessionAuth);
  registerDeleteOccasionRoute(app, occasionService, sessionAuth);
}
