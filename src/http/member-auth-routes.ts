import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { SESSION_TTL_SECONDS, type MemberAuthService } from "../application/member-auth";
import type { Member } from "../domain/member";

export const SESSION_COOKIE_NAME = "alaala_session";

const emailVerificationSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("unverified"),
  }),
  z.object({
    status: z.literal("verified"),
    verifiedAt: z.string(),
  }),
]);

export const memberResponseSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    emailVerification: emailVerificationSchema,
    handle: z.string(),
    displayName: z.string(),
    birthdate: z.string(),
    timezone: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Member");

const fieldErrorSchema = z.object({
  field: z.string(),
  code: z.string(),
});

const validationErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.literal("VALIDATION_FAILED"),
      fields: z.array(fieldErrorSchema),
    }),
  })
  .openapi("ValidationErrorResponse");

const apiErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
    }),
  })
  .openapi("ApiErrorResponse");

const signupRequestSchema = z
  .object({
    email: z.string(),
    password: z.string(),
    handle: z.string(),
    displayName: z.string(),
    birthdate: z.string(),
    timezone: z.string(),
  })
  .openapi("SignupRequest");

const signupResponseSchema = z
  .object({
    member: memberResponseSchema,
    verificationEmailSent: z.boolean(),
  })
  .openapi("SignupResponse");

const loginRequestSchema = z
  .object({
    email: z.string(),
    password: z.string(),
  })
  .openapi("LoginRequest");

const memberEnvelopeSchema = z
  .object({
    member: memberResponseSchema,
  })
  .openapi("MemberEnvelope");

const logoutResponseSchema = z
  .object({
    loggedOut: z.literal(true),
  })
  .openapi("LogoutResponse");

const verifyEmailRequestSchema = z
  .object({
    token: z.string(),
  })
  .openapi("VerifyEmailRequest");

const resendVerificationResponseSchema = z
  .object({
    sent: z.literal(true),
  })
  .openapi("ResendVerificationResponse");

const updateProfileRequestSchema = z
  .object({
    displayName: z.string().optional(),
    birthdate: z.string().optional(),
    timezone: z.string().optional(),
  })
  .openapi("UpdateProfileRequest");

const signupRoute = createRoute({
  method: "post",
  path: "/api/auth/signup",
  tags: ["Auth"],
  summary: "Register a new Member account and dispatch a verification email",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: signupRequestSchema,
        },
      },
    },
  },
  responses: {
    201: {
      description: "Member created in Unverified email state with active HTTP-only session",
      content: {
        "application/json": {
          schema: signupResponseSchema,
        },
      },
    },
    400: {
      description: "Invalid signup input fields",
      content: {
        "application/json": {
          schema: validationErrorResponseSchema,
        },
      },
    },
    409: {
      description: "Email or handle is already registered",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
  },
});

const loginRoute = createRoute({
  method: "post",
  path: "/api/auth/login",
  tags: ["Auth"],
  summary: "Authenticate a Member with email and password and issue a session cookie",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: loginRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: "Authenticated Member with revocable HTTP-only session cookie",
      content: {
        "application/json": {
          schema: memberEnvelopeSchema,
        },
      },
    },
    401: {
      description: "Invalid email or password",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
  },
});

const logoutRoute = createRoute({
  method: "post",
  path: "/api/auth/logout",
  tags: ["Auth"],
  summary: "Revoke the current session and clear the HTTP-only session cookie",
  responses: {
    200: {
      description: "Session revoked and cookie cleared",
      content: {
        "application/json": {
          schema: logoutResponseSchema,
        },
      },
    },
  },
});

const getMeRoute = createRoute({
  method: "get",
  path: "/api/members/me",
  tags: ["Members"],
  summary: "Read the authenticated Member's profile",
  responses: {
    200: {
      description: "Authenticated Member profile",
      content: {
        "application/json": {
          schema: memberEnvelopeSchema,
        },
      },
    },
    401: {
      description: "Authentication required",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
  },
});

const patchMeRoute = createRoute({
  method: "patch",
  path: "/api/members/me",
  tags: ["Members"],
  summary: "Update the authenticated Member's displayName, birthdate, and timezone",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: updateProfileRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: "Updated Member profile",
      content: {
        "application/json": {
          schema: memberEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid profile fields",
      content: {
        "application/json": {
          schema: validationErrorResponseSchema,
        },
      },
    },
    401: {
      description: "Authentication required",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
  },
});

const verifyEmailRoute = createRoute({
  method: "post",
  path: "/api/auth/verify-email",
  tags: ["Auth"],
  summary: "Confirm a Member's email address with a verification token",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: verifyEmailRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: "Member email transitioned from Unverified to Verified",
      content: {
        "application/json": {
          schema: memberEnvelopeSchema,
        },
      },
    },
    400: {
      description: "Invalid or expired verification token",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
    409: {
      description: "Token already used or Member already verified",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
  },
});

const resendVerificationRoute = createRoute({
  method: "post",
  path: "/api/auth/verify-email/resend",
  tags: ["Auth"],
  summary: "Resend a verification email to the authenticated Unverified Member",
  responses: {
    200: {
      description: "Verification email dispatched",
      content: {
        "application/json": {
          schema: resendVerificationResponseSchema,
        },
      },
    },
    401: {
      description: "Authentication required",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
    409: {
      description: "Member email is already verified",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
    502: {
      description: "Email delivery failed",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
  },
});

export function serializeMember(member: Member): z.infer<typeof memberResponseSchema> {
  const emailVerification =
    member.emailState.status === "verified"
      ? {
          status: "verified" as const,
          verifiedAt: member.emailState.verifiedAt,
        }
      : {
          status: "unverified" as const,
        };

  return {
    id: member.id,
    email: member.emailState.email,
    emailVerification,
    handle: member.handle,
    displayName: member.displayName,
    birthdate: member.birthdate,
    timezone: member.timezone,
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
  };
}

function setSessionCookie(c: Context, token: string, cookieSecure: boolean): void {
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: cookieSecure,
    maxAge: SESSION_TTL_SECONDS,
  });
}

async function resolveAuthenticatedMember(
  c: Context,
  authService: MemberAuthService,
): Promise<Member | undefined> {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (token === undefined || token.length === 0) {
    return undefined;
  }
  return authService.authenticateSession(token);
}

export function registerMemberAuthRoutes(
  app: OpenAPIHono,
  authService: MemberAuthService,
  options: { readonly cookieSecure: boolean },
): void {
  app.openapi(signupRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await authService.signup(body);

    if (!result.ok) {
      switch (result.error.kind) {
        case "VALIDATION_FAILED":
          return c.json(
            {
              error: {
                code: "VALIDATION_FAILED" as const,
                fields: [...result.error.fields],
              },
            },
            400,
          );
        case "EMAIL_ALREADY_EXISTS":
          return c.json(
            {
              error: {
                code: "EMAIL_ALREADY_EXISTS",
                message: "A Member with that email address already exists.",
              },
            },
            409,
          );
        case "HANDLE_ALREADY_EXISTS":
          return c.json(
            {
              error: {
                code: "HANDLE_ALREADY_EXISTS",
                message: "That handle is already taken.",
              },
            },
            409,
          );
      }
    }

    setSessionCookie(c, result.value.sessionToken, options.cookieSecure);

    return c.json(
      {
        member: serializeMember(result.value.member),
        verificationEmailSent: result.value.verificationEmailSent,
      },
      201,
    );
  });

  app.openapi(loginRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await authService.login(body);

    if (!result.ok) {
      return c.json(
        {
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Invalid email address or password.",
          },
        },
        401,
      );
    }

    setSessionCookie(c, result.value.sessionToken, options.cookieSecure);

    return c.json(
      {
        member: serializeMember(result.value.member),
      },
      200,
    );
  });

  app.openapi(logoutRoute, async (c) => {
    const token = getCookie(c, SESSION_COOKIE_NAME);
    if (token !== undefined && token.length > 0) {
      await authService.logout(token);
    }

    deleteCookie(c, SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      secure: options.cookieSecure,
    });

    return c.json({ loggedOut: true as const }, 200);
  });

  app.openapi(getMeRoute, async (c) => {
    const member = await resolveAuthenticatedMember(c, authService);
    if (member === undefined) {
      return c.json(
        {
          error: {
            code: "UNAUTHENTICATED",
            message: "Authentication is required.",
          },
        },
        401,
      );
    }

    return c.json(
      {
        member: serializeMember(member),
      },
      200,
    );
  });

  app.openapi(verifyEmailRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await authService.verifyEmailByToken(body.token);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_TOKEN":
          return c.json(
            {
              error: {
                code: "INVALID_TOKEN",
                message: "Verification token is invalid.",
              },
            },
            400,
          );
        case "TOKEN_EXPIRED":
          return c.json(
            {
              error: {
                code: "TOKEN_EXPIRED",
                message: "Verification token has expired.",
              },
            },
            400,
          );
        case "TOKEN_ALREADY_USED":
          return c.json(
            {
              error: {
                code: "TOKEN_ALREADY_USED",
                message: "Verification token has already been used.",
              },
            },
            409,
          );
        case "ALREADY_VERIFIED":
          return c.json(
            {
              error: {
                code: "ALREADY_VERIFIED",
                message: "Member email address is already verified.",
              },
            },
            409,
          );
      }
    }

    return c.json(
      {
        member: serializeMember(result.value),
      },
      200,
    );
  });

  app.openapi(resendVerificationRoute, async (c) => {
    const member = await resolveAuthenticatedMember(c, authService);
    if (member === undefined) {
      return c.json(
        {
          error: {
            code: "UNAUTHENTICATED",
            message: "Authentication is required.",
          },
        },
        401,
      );
    }

    const result = await authService.resendVerificationEmail(member);
    if (!result.ok) {
      switch (result.error.kind) {
        case "ALREADY_VERIFIED":
          return c.json(
            {
              error: {
                code: "ALREADY_VERIFIED",
                message: "Member email address is already verified.",
              },
            },
            409,
          );
        case "EMAIL_DELIVERY_FAILED":
          return c.json(
            {
              error: {
                code: "EMAIL_DELIVERY_FAILED",
                message: result.error.message,
              },
            },
            502,
          );
      }
    }

    return c.json({ sent: true as const }, 200);
  });

  app.openapi(patchMeRoute, async (c) => {
    const member = await resolveAuthenticatedMember(c, authService);
    if (member === undefined) {
      return c.json(
        {
          error: {
            code: "UNAUTHENTICATED",
            message: "Authentication is required.",
          },
        },
        401,
      );
    }

    const body = c.req.valid("json");
    const result = await authService.updateProfile(member, body);
    if (!result.ok) {
      return c.json(
        {
          error: {
            code: "VALIDATION_FAILED" as const,
            fields: [...result.error.fields],
          },
        },
        400,
      );
    }

    return c.json(
      {
        member: serializeMember(result.value),
      },
      200,
    );
  });
}
