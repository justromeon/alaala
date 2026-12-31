import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { MemberAuthService } from "../application/member-auth";
import type { Member } from "../domain/member";

export const SESSION_COOKIE_NAME = "alaala_session";

export type SessionAuth = {
  readonly requireAuthMiddleware: MiddlewareHandler;
  readonly getAuthenticatedMember: (c: Context) => Member | undefined;
};

export function createSessionAuth(authService: MemberAuthService): SessionAuth {
  const authenticatedMembers = new WeakMap<Request, Member>();

  const requireAuthMiddleware: MiddlewareHandler = async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE_NAME);
    if (token === undefined || token.length === 0) {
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

    const member = await authService.authenticateSession(token);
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

    authenticatedMembers.set(c.req.raw, member);
    await next();
    return undefined;
  };

  return {
    requireAuthMiddleware,
    getAuthenticatedMember(c: Context): Member | undefined {
      return authenticatedMembers.get(c.req.raw);
    },
  };
}
