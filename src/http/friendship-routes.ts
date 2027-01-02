import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import type { FriendshipService, FriendshipView, MemberSummary } from "../application/friendship";
import type {
  AcceptedFriendship,
  CancelledFriendship,
  DeclinedFriendship,
  PendingFriendship,
} from "../domain/friendship";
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

const friendshipBaseFields = {
  id: z.string(),
  requesterId: z.string(),
  addresseeId: z.string(),
  friend: memberSummarySchema,
  createdAt: z.string(),
  updatedAt: z.string(),
};

const pendingFriendshipSchema = z
  .object({
    ...friendshipBaseFields,
    status: z.literal("pending"),
  })
  .openapi("PendingFriendship");

const acceptedFriendshipSchema = z
  .object({
    ...friendshipBaseFields,
    status: z.literal("accepted"),
    acceptedAt: z.string(),
  })
  .openapi("AcceptedFriendship");

const declinedFriendshipSchema = z
  .object({
    ...friendshipBaseFields,
    status: z.literal("declined"),
    declinedAt: z.string(),
  })
  .openapi("DeclinedFriendship");

const cancelledFriendshipSchema = z
  .object({
    ...friendshipBaseFields,
    status: z.literal("cancelled"),
    cancelledAt: z.string(),
  })
  .openapi("CancelledFriendship");

const memberSummaryEnvelopeSchema = z
  .object({
    member: memberSummarySchema,
  })
  .openapi("MemberSummaryEnvelope");

const sendFriendshipRequestBodySchema = z
  .object({
    handle: z.string(),
  })
  .strict()
  .openapi("SendFriendshipRequest");

const pendingFriendshipEnvelopeSchema = z
  .object({
    friendship: pendingFriendshipSchema,
  })
  .openapi("PendingFriendshipEnvelope");

const acceptedFriendshipEnvelopeSchema = z
  .object({
    friendship: acceptedFriendshipSchema,
  })
  .openapi("AcceptedFriendshipEnvelope");

const declinedFriendshipEnvelopeSchema = z
  .object({
    friendship: declinedFriendshipSchema,
  })
  .openapi("DeclinedFriendshipEnvelope");

const cancelledFriendshipEnvelopeSchema = z
  .object({
    friendship: cancelledFriendshipSchema,
  })
  .openapi("CancelledFriendshipEnvelope");

const unfriendResponseSchema = z
  .object({
    unfriended: z.literal(true),
    friendshipId: z.string(),
  })
  .openapi("UnfriendResponse");

const friendshipListsResponseSchema = z
  .object({
    accepted: z.array(acceptedFriendshipSchema),
    incomingPending: z.array(pendingFriendshipSchema),
    outgoingPending: z.array(pendingFriendshipSchema),
  })
  .openapi("FriendshipListsResponse");

const friendshipIdParamSchema = z.object({
  friendshipId: z.string(),
});

function pendingTransitionErrorResponses(forbiddenDescription: string) {
  return {
    400: {
      description: "Invalid friendshipId format",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    403: {
      description: forbiddenDescription,
      content: jsonApiErrorContent,
    },
    404: {
      description: "Friendship not found",
      content: jsonApiErrorContent,
    },
    409: {
      description: "Friendship is not in Pending state",
      content: jsonApiErrorContent,
    },
  };
}

const lookupByHandleRoute = createRoute({
  method: "get",
  path: "/api/members/by-handle/{handle}",
  tags: ["Members"],
  summary: "Look up a Member by exact @handle without exposing email or private fields",
  request: {
    params: z.object({
      handle: z.string(),
    }),
  },
  responses: {
    200: {
      description: "Matching Member summary",
      content: {
        "application/json": {
          schema: memberSummaryEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid handle syntax",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    404: {
      description: "No Member exists with that handle",
      content: jsonApiErrorContent,
    },
  },
});

const sendFriendshipRequestRoute = createRoute({
  method: "post",
  path: "/api/friendships/requests",
  tags: ["Friendships"],
  summary: "Send a Friendship request to another Member by exact @handle",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: sendFriendshipRequestBodySchema,
        },
      },
    },
  },
  responses: {
    201: {
      description: "Pending Friendship request created",
      content: {
        "application/json": {
          schema: pendingFriendshipEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid handle or self-friending attempted",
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
      description: "Target Member handle not found",
      content: jsonApiErrorContent,
    },
    409: {
      description: "Duplicate, reverse-pending, or already-accepted Friendship exists",
      content: jsonApiErrorContent,
    },
  },
});

const listFriendshipsRoute = createRoute({
  method: "get",
  path: "/api/friendships",
  tags: ["Friendships"],
  summary: "List accepted Friendships, incoming pending requests, and outgoing pending requests",
  responses: {
    200: {
      description: "Grouped Friendship lists for the authenticated Member",
      content: {
        "application/json": {
          schema: friendshipListsResponseSchema,
        },
      },
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
  },
});

const acceptFriendshipRoute = createRoute({
  method: "post",
  path: "/api/friendships/{friendshipId}/accept",
  tags: ["Friendships"],
  summary: "Accept an incoming Pending Friendship request",
  request: {
    params: friendshipIdParamSchema,
  },
  responses: {
    200: {
      description: "Friendship transitioned to Accepted",
      content: {
        "application/json": {
          schema: acceptedFriendshipEnvelopeSchema,
        },
      },
    },
    ...pendingTransitionErrorResponses("Only the recipient can accept a pending request"),
  },
});

const declineFriendshipRoute = createRoute({
  method: "post",
  path: "/api/friendships/{friendshipId}/decline",
  tags: ["Friendships"],
  summary: "Decline an incoming Pending Friendship request",
  request: {
    params: friendshipIdParamSchema,
  },
  responses: {
    200: {
      description: "Friendship transitioned to Declined",
      content: {
        "application/json": {
          schema: declinedFriendshipEnvelopeSchema,
        },
      },
    },
    ...pendingTransitionErrorResponses("Only the recipient can decline a pending request"),
  },
});

const cancelFriendshipRoute = createRoute({
  method: "post",
  path: "/api/friendships/{friendshipId}/cancel",
  tags: ["Friendships"],
  summary: "Cancel an outgoing Pending Friendship request",
  request: {
    params: friendshipIdParamSchema,
  },
  responses: {
    200: {
      description: "Friendship transitioned to Cancelled",
      content: {
        "application/json": {
          schema: cancelledFriendshipEnvelopeSchema,
        },
      },
    },
    ...pendingTransitionErrorResponses("Only the requester can cancel a pending request"),
  },
});

const unfriendRoute = createRoute({
  method: "delete",
  path: "/api/friendships/{friendshipId}",
  tags: ["Friendships"],
  summary: "Atomically unfriend an Accepted Friendship",
  request: {
    params: friendshipIdParamSchema,
  },
  responses: {
    200: {
      description: "Accepted Friendship removed atomically",
      content: {
        "application/json": {
          schema: unfriendResponseSchema,
        },
      },
    },
    400: {
      description: "Invalid friendshipId format",
      content: jsonValidationErrorContent,
    },
    401: {
      description: "Authentication required",
      content: jsonApiErrorContent,
    },
    404: {
      description: "Friendship not found",
      content: jsonApiErrorContent,
    },
    409: {
      description: "Friendship is not in Accepted state",
      content: jsonApiErrorContent,
    },
  },
});

function serializeMemberSummary(member: MemberSummary): z.infer<typeof memberSummarySchema> {
  return {
    id: member.id,
    handle: member.handle,
    displayName: member.displayName,
  };
}

function serializeFriendshipBase(view: FriendshipView) {
  return {
    id: view.friendship.id,
    requesterId: view.friendship.requesterId,
    addresseeId: view.friendship.addresseeId,
    friend: serializeMemberSummary(view.friend),
    createdAt: view.friendship.createdAt,
    updatedAt: view.friendship.updatedAt,
  };
}

function serializePendingFriendship(
  view: FriendshipView<PendingFriendship>,
): z.infer<typeof pendingFriendshipSchema> {
  return {
    ...serializeFriendshipBase(view),
    status: "pending",
  };
}

function serializeAcceptedFriendship(
  view: FriendshipView<AcceptedFriendship>,
): z.infer<typeof acceptedFriendshipSchema> {
  return {
    ...serializeFriendshipBase(view),
    status: "accepted",
    acceptedAt: view.friendship.acceptedAt,
  };
}

function serializeDeclinedFriendship(
  view: FriendshipView<DeclinedFriendship>,
): z.infer<typeof declinedFriendshipSchema> {
  return {
    ...serializeFriendshipBase(view),
    status: "declined",
    declinedAt: view.friendship.declinedAt,
  };
}

function serializeCancelledFriendship(
  view: FriendshipView<CancelledFriendship>,
): z.infer<typeof cancelledFriendshipSchema> {
  return {
    ...serializeFriendshipBase(view),
    status: "cancelled",
    cancelledAt: view.friendship.cancelledAt,
  };
}

function registerLookupByHandleRoute(
  app: OpenAPIHono,
  friendshipService: FriendshipService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(lookupByHandleRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { handle } = c.req.valid("param");
    const result = await friendshipService.lookupMemberByHandle(handle);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_HANDLE":
          return c.json(validationErrorBody([{ field: "handle", code: result.error.code }]), 400);
        case "MEMBER_NOT_FOUND":
          return c.json(apiErrorBody("MEMBER_NOT_FOUND", "No Member found with that handle."), 404);
      }
    }

    return c.json(
      {
        member: serializeMemberSummary(result.value),
      },
      200,
    );
  });
}

function registerSendFriendshipRequestRoute(
  app: OpenAPIHono,
  friendshipService: FriendshipService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(sendFriendshipRequestRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const body = c.req.valid("json");
    const result = await friendshipService.sendRequestByHandle(actor.id, body.handle);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_HANDLE":
          return c.json(validationErrorBody([{ field: "handle", code: result.error.code }]), 400);
        case "SELF_FRIENDSHIP_NOT_ALLOWED":
          return c.json(
            apiErrorBody(
              "SELF_FRIENDSHIP_NOT_ALLOWED",
              "You cannot send a Friendship request to yourself.",
            ),
            400,
          );
        case "MEMBER_NOT_FOUND":
          return c.json(apiErrorBody("MEMBER_NOT_FOUND", "No Member found with that handle."), 404);
        case "ALREADY_PENDING":
          return c.json(
            apiErrorBody(
              "ALREADY_PENDING",
              "You already have a pending Friendship request to this Member.",
            ),
            409,
          );
        case "INCOMING_REQUEST_ALREADY_PENDING":
          return c.json(
            apiErrorBody(
              "INCOMING_REQUEST_ALREADY_PENDING",
              "This Member has already sent you a pending Friendship request.",
            ),
            409,
          );
        case "ALREADY_FRIENDS":
          return c.json(
            apiErrorBody("ALREADY_FRIENDS", "You are already friends with this Member."),
            409,
          );
      }
    }

    return c.json(
      {
        friendship: serializePendingFriendship(result.value),
      },
      201,
    );
  });
}

function registerListFriendshipsRoute(
  app: OpenAPIHono,
  friendshipService: FriendshipService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(listFriendshipsRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const lists = await friendshipService.listFriendships(actor.id);
    return c.json(
      {
        accepted: lists.accepted.map(serializeAcceptedFriendship),
        incomingPending: lists.incomingPending.map(serializePendingFriendship),
        outgoingPending: lists.outgoingPending.map(serializePendingFriendship),
      },
      200,
    );
  });
}

function registerAcceptFriendshipRoute(
  app: OpenAPIHono,
  friendshipService: FriendshipService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(acceptFriendshipRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { friendshipId } = c.req.valid("param");
    const result = await friendshipService.acceptRequest(actor.id, friendshipId);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_FRIENDSHIP_ID":
          return c.json(
            validationErrorBody([{ field: "friendshipId", code: result.error.code }]),
            400,
          );
        case "FRIENDSHIP_NOT_FOUND":
          return c.json(apiErrorBody("FRIENDSHIP_NOT_FOUND", "Friendship not found."), 404);
        case "ONLY_RECIPIENT_CAN_ACCEPT":
          return c.json(
            apiErrorBody(
              "ONLY_RECIPIENT_CAN_ACCEPT",
              "Only the recipient of a pending request can accept it.",
            ),
            403,
          );
        case "ALREADY_ACCEPTED":
          return c.json(
            apiErrorBody("ALREADY_ACCEPTED", "This Friendship has already been accepted."),
            409,
          );
        case "NOT_PENDING":
          return c.json(
            apiErrorBody("NOT_PENDING", "Only a pending Friendship request can be accepted."),
            409,
          );
      }
    }

    return c.json(
      {
        friendship: serializeAcceptedFriendship(result.value),
      },
      200,
    );
  });
}

function registerDeclineFriendshipRoute(
  app: OpenAPIHono,
  friendshipService: FriendshipService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(declineFriendshipRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { friendshipId } = c.req.valid("param");
    const result = await friendshipService.declineRequest(actor.id, friendshipId);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_FRIENDSHIP_ID":
          return c.json(
            validationErrorBody([{ field: "friendshipId", code: result.error.code }]),
            400,
          );
        case "FRIENDSHIP_NOT_FOUND":
          return c.json(apiErrorBody("FRIENDSHIP_NOT_FOUND", "Friendship not found."), 404);
        case "ONLY_RECIPIENT_CAN_DECLINE":
          return c.json(
            apiErrorBody(
              "ONLY_RECIPIENT_CAN_DECLINE",
              "Only the recipient of a pending request can decline it.",
            ),
            403,
          );
        case "ALREADY_ACCEPTED":
          return c.json(
            apiErrorBody("ALREADY_ACCEPTED", "This Friendship has already been accepted."),
            409,
          );
        case "NOT_PENDING":
          return c.json(
            apiErrorBody("NOT_PENDING", "Only a pending Friendship request can be declined."),
            409,
          );
      }
    }

    return c.json(
      {
        friendship: serializeDeclinedFriendship(result.value),
      },
      200,
    );
  });
}

function registerCancelFriendshipRoute(
  app: OpenAPIHono,
  friendshipService: FriendshipService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(cancelFriendshipRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { friendshipId } = c.req.valid("param");
    const result = await friendshipService.cancelRequest(actor.id, friendshipId);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_FRIENDSHIP_ID":
          return c.json(
            validationErrorBody([{ field: "friendshipId", code: result.error.code }]),
            400,
          );
        case "FRIENDSHIP_NOT_FOUND":
          return c.json(apiErrorBody("FRIENDSHIP_NOT_FOUND", "Friendship not found."), 404);
        case "ONLY_REQUESTER_CAN_CANCEL":
          return c.json(
            apiErrorBody(
              "ONLY_REQUESTER_CAN_CANCEL",
              "Only the requester of a pending request can cancel it.",
            ),
            403,
          );
        case "ALREADY_ACCEPTED":
          return c.json(
            apiErrorBody("ALREADY_ACCEPTED", "This Friendship has already been accepted."),
            409,
          );
        case "NOT_PENDING":
          return c.json(
            apiErrorBody("NOT_PENDING", "Only a pending Friendship request can be cancelled."),
            409,
          );
      }
    }

    return c.json(
      {
        friendship: serializeCancelledFriendship(result.value),
      },
      200,
    );
  });
}

function registerUnfriendRoute(
  app: OpenAPIHono,
  friendshipService: FriendshipService,
  sessionAuth: SessionAuth,
): void {
  app.openapi(unfriendRoute, async (c) => {
    const actor = sessionAuth.getAuthenticatedMember(c);
    if (actor === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const { friendshipId } = c.req.valid("param");
    const result = await friendshipService.unfriend(actor.id, friendshipId);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_FRIENDSHIP_ID":
          return c.json(
            validationErrorBody([{ field: "friendshipId", code: result.error.code }]),
            400,
          );
        case "FRIENDSHIP_NOT_FOUND":
          return c.json(apiErrorBody("FRIENDSHIP_NOT_FOUND", "Friendship not found."), 404);
        case "NOT_ACCEPTED":
          return c.json(
            apiErrorBody("NOT_ACCEPTED", "Only an accepted Friendship can be unfriended."),
            409,
          );
      }
    }

    return c.json(
      {
        unfriended: true as const,
        friendshipId: result.value,
      },
      200,
    );
  });
}

export function registerFriendshipRoutes(
  app: OpenAPIHono,
  friendshipService: FriendshipService,
  sessionAuth: SessionAuth,
): void {
  app.use("/api/members/by-handle/*", sessionAuth.requireAuthMiddleware);
  app.use("/api/friendships", sessionAuth.requireAuthMiddleware);
  app.use("/api/friendships/*", sessionAuth.requireAuthMiddleware);

  registerLookupByHandleRoute(app, friendshipService, sessionAuth);
  registerSendFriendshipRequestRoute(app, friendshipService, sessionAuth);
  registerListFriendshipsRoute(app, friendshipService, sessionAuth);
  registerAcceptFriendshipRoute(app, friendshipService, sessionAuth);
  registerDeclineFriendshipRoute(app, friendshipService, sessionAuth);
  registerCancelFriendshipRoute(app, friendshipService, sessionAuth);
  registerUnfriendRoute(app, friendshipService, sessionAuth);
}
