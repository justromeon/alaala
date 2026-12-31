import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { SESSION_TTL_SECONDS, type MemberAuthService } from "../application/member-auth";
import type { Member } from "../domain/member";
import { escapeHtml } from "../shared/html";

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
  .strict()
  .openapi("UpdateProfileRequest");

const signupRoute = createRoute({
  method: "post",
  path: "/api/auth/signup",
  tags: ["Auth"],
  summary: "Register a new Member and dispatch a verification email",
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
    400: {
      description: "Invalid login request payload",
      content: {
        "application/json": {
          schema: validationErrorResponseSchema,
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
  let emailVerification: z.infer<typeof emailVerificationSchema>;
  switch (member.emailState.status) {
    case "verified":
      emailVerification = {
        status: "verified" as const,
        verifiedAt: member.emailState.verifiedAt,
      };
      break;
    case "unverified":
      emailVerification = {
        status: "unverified" as const,
      };
      break;
  }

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

function baseSessionCookieOptions(cookieSecure: boolean) {
  return {
    httpOnly: true,
    sameSite: "Lax" as const,
    path: "/",
    secure: cookieSecure,
  };
}

function setSessionCookie(c: Context, token: string, cookieSecure: boolean): void {
  setCookie(c, SESSION_COOKIE_NAME, token, {
    ...baseSessionCookieOptions(cookieSecure),
    maxAge: SESSION_TTL_SECONDS,
  });
}

function clearSessionCookie(c: Context, cookieSecure: boolean): void {
  deleteCookie(c, SESSION_COOKIE_NAME, baseSessionCookieOptions(cookieSecure));
}

function apiErrorBody(code: string, message: string) {
  return {
    error: {
      code,
      message,
    },
  };
}

function validationErrorBody(fields: readonly { readonly field: string; readonly code: string }[]) {
  return {
    error: {
      code: "VALIDATION_FAILED" as const,
      fields: [...fields],
    },
  };
}

function renderHtmlPage(title: string, bodyContent: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(title)} — Alaala</title></head><body><main><h1>${escapeHtml(title)}</h1>${bodyContent}</main></body></html>`;
}

export function registerMemberAuthRoutes(
  app: OpenAPIHono,
  authService: MemberAuthService,
  options: { readonly cookieSecure: boolean },
): void {
  const authenticatedMembers = new WeakMap<Request, Member>();

  const requireAuthMiddleware: MiddlewareHandler = async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE_NAME);
    if (token === undefined || token.length === 0) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const member = await authService.authenticateSession(token);
    if (member === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    authenticatedMembers.set(c.req.raw, member);
    await next();
    return undefined;
  };

  app.use("/api/members/*", requireAuthMiddleware);
  app.use("/api/auth/verify-email/resend", requireAuthMiddleware);

  async function revokeSupersededSession(c: Context): Promise<void> {
    const existingToken = getCookie(c, SESSION_COOKIE_NAME);
    if (existingToken !== undefined && existingToken.length > 0) {
      await authService.logout(existingToken);
    }
  }

  app.openapi(signupRoute, async (c) => {
    const body = c.req.valid("json");
    const result = await authService.signup(body);

    if (!result.ok) {
      switch (result.error.kind) {
        case "VALIDATION_FAILED":
          return c.json(validationErrorBody(result.error.fields), 400);
        case "EMAIL_ALREADY_EXISTS":
          return c.json(
            apiErrorBody(
              "EMAIL_ALREADY_EXISTS",
              "A Member with that email address already exists.",
            ),
            409,
          );
        case "HANDLE_ALREADY_EXISTS":
          return c.json(
            apiErrorBody("HANDLE_ALREADY_EXISTS", "That handle is already taken."),
            409,
          );
      }
    }

    await revokeSupersededSession(c);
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
      return c.json(apiErrorBody("INVALID_CREDENTIALS", "Invalid email address or password."), 401);
    }

    await revokeSupersededSession(c);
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

    clearSessionCookie(c, options.cookieSecure);

    return c.json({ loggedOut: true as const }, 200);
  });

  app.openapi(getMeRoute, (c) => {
    const member = authenticatedMembers.get(c.req.raw);
    if (member === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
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
          return c.json(apiErrorBody("INVALID_TOKEN", "Verification token is invalid."), 400);
        case "TOKEN_EXPIRED":
          return c.json(apiErrorBody("TOKEN_EXPIRED", "Verification token has expired."), 400);
        case "TOKEN_ALREADY_USED":
          return c.json(
            apiErrorBody("TOKEN_ALREADY_USED", "Verification token has already been used."),
            409,
          );
        case "ALREADY_VERIFIED":
          return c.json(
            apiErrorBody("ALREADY_VERIFIED", "Member email address is already verified."),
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
    const member = authenticatedMembers.get(c.req.raw);
    if (member === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const result = await authService.resendVerificationEmail(member);
    if (!result.ok) {
      switch (result.error.kind) {
        case "ALREADY_VERIFIED":
          return c.json(
            apiErrorBody("ALREADY_VERIFIED", "Member email address is already verified."),
            409,
          );
        case "EMAIL_DELIVERY_FAILED":
          return c.json(
            apiErrorBody(
              "EMAIL_DELIVERY_FAILED",
              "Failed to send verification email. Please try again later.",
            ),
            502,
          );
      }
    }

    return c.json({ sent: true as const }, 200);
  });

  app.openapi(patchMeRoute, async (c) => {
    const member = authenticatedMembers.get(c.req.raw);
    if (member === undefined) {
      return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
    }

    const body = c.req.valid("json");
    const result = await authService.updateProfile(member, body);
    if (!result.ok) {
      switch (result.error.kind) {
        case "VALIDATION_FAILED":
          return c.json(validationErrorBody(result.error.fields), 400);
        case "MEMBER_NOT_FOUND":
          return c.json(apiErrorBody("UNAUTHENTICATED", "Authentication is required."), 401);
      }
    }

    return c.json(
      {
        member: serializeMember(result.value),
      },
      200,
    );
  });

  // Prefetcher-safe email verification link routes (ADR-0003: GET renders without mutating, POST consumes token).
  app.get("/verify-email", (c) => {
    const token = c.req.query("token")?.trim() ?? "";
    if (token.length === 0) {
      return c.html(
        renderHtmlPage(
          "Invalid verification link",
          "<p>This verification link is missing its token. Request a new verification email and try again.</p>",
        ),
        400,
      );
    }

    const escapedToken = escapeHtml(token);
    return c.html(
      renderHtmlPage(
        "Verify your email address",
        `<p>Confirm your email address to enable Occasion Reminders on Alaala.</p><form method="post" action="/verify-email"><input type="hidden" name="token" value="${escapedToken}" /><button type="submit">Confirm email address</button></form>`,
      ),
      200,
    );
  });

  app.post("/verify-email", async (c) => {
    const formBody = await c.req.parseBody();
    const rawToken = typeof formBody["token"] === "string" ? formBody["token"] : "";
    const result = await authService.verifyEmailByToken(rawToken);

    if (!result.ok) {
      switch (result.error.kind) {
        case "INVALID_TOKEN":
          return c.html(
            renderHtmlPage(
              "Invalid verification link",
              "<p>This verification link is invalid. Request a new verification email and try again.</p>",
            ),
            400,
          );
        case "TOKEN_EXPIRED":
          return c.html(
            renderHtmlPage(
              "Verification link expired",
              "<p>This verification link has expired. Sign in and request a fresh verification email.</p>",
            ),
            400,
          );
        case "TOKEN_ALREADY_USED":
          return c.html(
            renderHtmlPage(
              "Verification link already used",
              "<p>This verification link has already been used.</p>",
            ),
            409,
          );
        case "ALREADY_VERIFIED":
          return c.html(
            renderHtmlPage(
              "Email already verified",
              "<p>Your email address is already verified.</p>",
            ),
            409,
          );
      }
    }

    return c.html(
      renderHtmlPage(
        "Email verified",
        `<p>Thanks, ${escapeHtml(result.value.displayName)}. Your email address is now verified.</p>`,
      ),
      200,
    );
  });
}
