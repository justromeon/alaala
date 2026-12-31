import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EmailSender } from "../application/ports";
import { err } from "../shared/result";
import { createUtcTimestamp } from "../shared/time";
import { createTestDatabase, type TestDatabase } from "../testing/db-harness";
import {
  createFakeClock,
  createFakeEmailSender,
  createInMemoryImageStore,
  type FakeClock,
  type FakeEmailSender,
} from "../testing/fakes";
import { createApp } from "./app";

function mustTimestamp(raw: string) {
  const result = createUtcTimestamp(raw);
  if (!result.ok) {
    throw new Error(`Invalid test timestamp: ${raw}`);
  }
  return result.value;
}

type TestHarness = {
  readonly app: ReturnType<typeof createApp>;
  readonly clock: FakeClock;
  readonly emailSender: FakeEmailSender;
};

function buildHarness(testDb: TestDatabase, isoNow = "2026-05-01T09:00:00.000Z"): TestHarness {
  const clock = createFakeClock(mustTimestamp(isoNow));
  const emailSender = createFakeEmailSender();
  const app = createApp({
    db: testDb.client,
    clock,
    emailSender,
    imageStore: createInMemoryImageStore(),
    appBaseUrl: "https://alaala.test",
  });
  return { app, clock, emailSender };
}

function validSignupPayload(overrides: Record<string, unknown> = {}) {
  return {
    email: "Alice@Example.com",
    password: "correct horse battery staple",
    handle: "Alice_01",
    displayName: "  Alice Reyes  ",
    birthdate: "1995-05-10",
    timezone: "asia/manila",
    ...overrides,
  };
}

function extractSessionCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (setCookie === null) {
    throw new Error("Expected Set-Cookie header");
  }
  const pair = setCookie.split(";")[0];
  if (pair?.startsWith("alaala_session=") !== true) {
    throw new Error(`Expected alaala_session cookie, got: ${setCookie}`);
  }
  return pair;
}

function extractVerificationToken(emailText: string): string {
  const match = /verify-email\?token=([^\s]+)/.exec(emailText);
  const encoded = match?.[1];
  if (encoded === undefined) {
    throw new Error(`No verification token found in email text: ${emailText}`);
  }
  return decodeURIComponent(encoded);
}

function assertHasNonEmptyStringProperty(value: unknown, key: string): void {
  expect(typeof value === "object" && value !== null && key in value).toBe(true);
  if (typeof value === "object" && value !== null && key in value) {
    const prop: unknown = Reflect.get(value, key);
    expect(typeof prop).toBe("string");
    if (typeof prop === "string") {
      expect(prop.length).toBeGreaterThan(0);
    }
  }
}

describe("Member signup, sessions, verification, and profile", () => {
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

  describe("POST /api/auth/signup", () => {
    it("creates an Unverified Member, sets an HttpOnly session cookie, and dispatches a verification email", async () => {
      const { app, emailSender } = buildHarness(testDb);

      const response = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });

      expect(response.status).toBe(201);
      const setCookie = response.headers.get("set-cookie");
      expect(setCookie).toContain("alaala_session=");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).toContain("Secure");

      const body = await response.json();
      expect(body).toMatchObject({
        member: {
          email: "alice@example.com",
          emailVerification: { status: "unverified" },
          handle: "alice_01",
          displayName: "Alice Reyes",
          birthdate: "1995-05-10",
          timezone: "Asia/Manila",
          createdAt: "2026-05-01T09:00:00.000Z",
          updatedAt: "2026-05-01T09:00:00.000Z",
        },
        verificationEmailSent: true,
      });
      if (typeof body === "object" && body !== null && "member" in body) {
        assertHasNonEmptyStringProperty(body.member, "id");
        expect(body.member).not.toHaveProperty("passwordHash");
      }

      expect(emailSender.sent).toHaveLength(1);
      expect(emailSender.sent[0]?.to).toBe("alice@example.com");
      expect(emailSender.sent[0]?.text).toContain("https://alaala.test/verify-email?token=");
    });

    it("rejects invalid signup fields with typed error codes without sending verification email", async () => {
      const { app, emailSender } = buildHarness(testDb);

      const response = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "not-an-email",
          password: "short",
          handle: "bad-handle!",
          displayName: "Line1\nLine2",
          birthdate: "2015-01-01",
          timezone: "Mars/Olympus",
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [
            { field: "email", code: "INVALID_FORMAT" },
            { field: "password", code: "TOO_SHORT" },
            { field: "handle", code: "INVALID_CHARACTERS" },
            { field: "displayName", code: "INVALID_CHARACTERS" },
            { field: "timezone", code: "INVALID_TIMEZONE" },
            { field: "birthdate", code: "UNDER_MINIMUM_AGE" },
          ],
        },
      });
      expect(emailSender.sent).toHaveLength(0);
    });

    it("enforces unique email and @handle constraints in PostgreSQL", async () => {
      const { app } = buildHarness(testDb);

      const first = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      expect(first.status).toBe(201);

      const duplicateEmail = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          validSignupPayload({
            email: "ALICE@EXAMPLE.COM",
            handle: "alice_02",
          }),
        ),
      });
      expect(duplicateEmail.status).toBe(409);
      expect(await duplicateEmail.json()).toMatchObject({
        error: {
          code: "EMAIL_ALREADY_EXISTS",
        },
      });

      const duplicateHandle = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          validSignupPayload({
            email: "bob@example.com",
            handle: "ALICE_01",
          }),
        ),
      });
      expect(duplicateHandle.status).toBe(409);
      expect(await duplicateHandle.json()).toMatchObject({
        error: {
          code: "HANDLE_ALREADY_EXISTS",
        },
      });
    });
  });

  describe("POST /api/auth/login, POST /api/auth/logout, and GET /api/members/me", () => {
    it("authenticates with Argon2id password, serves GET /api/members/me, and invalidates sessions immediately on logout", async () => {
      const { app } = buildHarness(testDb);

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      expect(signupRes.status).toBe(201);

      // Login with canonicalized (different-case) email and valid password.
      const loginRes = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "  ALICE@EXAMPLE.COM  ",
          password: "correct horse battery staple",
        }),
      });
      expect(loginRes.status).toBe(200);
      const loginSetCookie = loginRes.headers.get("set-cookie");
      expect(loginSetCookie).toContain("alaala_session=");
      expect(loginSetCookie).toContain("HttpOnly");
      expect(loginSetCookie).toContain("SameSite=Lax");
      const sessionCookie = extractSessionCookie(loginRes);

      const meRes = await app.request("/api/members/me", {
        method: "GET",
        headers: { cookie: sessionCookie },
      });
      expect(meRes.status).toBe(200);
      const meBody = await meRes.json();
      expect(meBody).toMatchObject({
        member: {
          email: "alice@example.com",
          emailVerification: { status: "unverified" },
          handle: "alice_01",
          displayName: "Alice Reyes",
          birthdate: "1995-05-10",
          timezone: "Asia/Manila",
          createdAt: "2026-05-01T09:00:00.000Z",
          updatedAt: "2026-05-01T09:00:00.000Z",
        },
      });
      if (typeof meBody === "object" && meBody !== null && "member" in meBody) {
        assertHasNonEmptyStringProperty(meBody.member, "id");
        expect(meBody.member).not.toHaveProperty("passwordHash");
      }

      // Logout revokes the PostgreSQL session immediately and clears the cookie.
      const logoutRes = await app.request("/api/auth/logout", {
        method: "POST",
        headers: { cookie: sessionCookie },
      });
      expect(logoutRes.status).toBe(200);
      expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
      expect(await logoutRes.json()).toEqual({ loggedOut: true });

      // Reusing the revoked session cookie is immediately rejected with 401.
      const afterLogoutMeRes = await app.request("/api/members/me", {
        method: "GET",
        headers: { cookie: sessionCookie },
      });
      expect(afterLogoutMeRes.status).toBe(401);
    });

    it("rejects wrong passwords and unknown emails with 401 without issuing a cookie", async () => {
      const { app } = buildHarness(testDb);

      await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });

      const wrongPassword = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "wrong password",
        }),
      });
      expect(wrongPassword.status).toBe(401);
      expect(wrongPassword.headers.get("set-cookie")).toBeNull();
      expect(await wrongPassword.json()).toMatchObject({
        error: {
          code: "INVALID_CREDENTIALS",
        },
      });

      const unknownEmail = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "nobody@example.com",
          password: "correct horse battery staple",
        }),
      });
      expect(unknownEmail.status).toBe(401);
      expect(unknownEmail.headers.get("set-cookie")).toBeNull();
    });

    it("returns 401 for unauthenticated requests and expired sessions", async () => {
      const { app, clock } = buildHarness(testDb);

      expect((await app.request("/api/members/me")).status).toBe(401);
      expect(
        (
          await app.request("/api/members/me", {
            headers: { cookie: "alaala_session=totally-invalid-token" },
          })
        ).status,
      ).toBe(401);

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      const sessionCookie = extractSessionCookie(signupRes);

      // Advance clock 31 days past the 30-day session TTL.
      clock.advanceMs(31 * 24 * 60 * 60 * 1000);

      const expiredMe = await app.request("/api/members/me", {
        headers: { cookie: sessionCookie },
      });
      expect(expiredMe.status).toBe(401);
    });
  });

  describe("POST /api/auth/verify-email and POST /api/auth/verify-email/resend", () => {
    it("verifies a Member from Unverified -> Verified with timestamp and rejects token reuse", async () => {
      const { app, clock, emailSender } = buildHarness(testDb, "2026-05-01T09:00:00.000Z");

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      expect(signupRes.status).toBe(201);
      const sessionCookie = extractSessionCookie(signupRes);
      const sentEmail = emailSender.sent[0];
      if (sentEmail === undefined) {
        throw new Error("Expected verification email to be sent");
      }
      const token = extractVerificationToken(sentEmail.text);

      clock.set(mustTimestamp("2026-05-01T10:15:00.000Z"));

      const verifyRes = await app.request("/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      expect(verifyRes.status).toBe(200);
      expect(await verifyRes.json()).toMatchObject({
        member: {
          email: "alice@example.com",
          emailVerification: {
            status: "verified",
            verifiedAt: "2026-05-01T10:15:00.000Z",
          },
          handle: "alice_01",
          displayName: "Alice Reyes",
          birthdate: "1995-05-10",
          timezone: "Asia/Manila",
          createdAt: "2026-05-01T09:00:00.000Z",
          updatedAt: "2026-05-01T10:15:00.000Z",
        },
      });

      // Verified state is reflected on GET /api/members/me.
      const meRes = await app.request("/api/members/me", {
        headers: { cookie: sessionCookie },
      });
      expect(meRes.status).toBe(200);
      expect(await meRes.json()).toMatchObject({
        member: {
          emailVerification: {
            status: "verified",
            verifiedAt: "2026-05-01T10:15:00.000Z",
          },
        },
      });

      // Re-using the same token is rejected.
      const reuseRes = await app.request("/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      expect(reuseRes.status).toBe(409);
      expect(await reuseRes.json()).toMatchObject({
        error: {
          code: "TOKEN_ALREADY_USED",
        },
      });
    });

    it("rejects invalid and expired verification tokens", async () => {
      const { app, clock, emailSender } = buildHarness(testDb, "2026-05-01T09:00:00.000Z");

      const invalidRes = await app.request("/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "not-a-real-token" }),
      });
      expect(invalidRes.status).toBe(400);
      expect(await invalidRes.json()).toMatchObject({
        error: {
          code: "INVALID_TOKEN",
        },
      });

      await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      const sentEmail = emailSender.sent[0];
      if (sentEmail === undefined) {
        throw new Error("Expected verification email");
      }
      const token = extractVerificationToken(sentEmail.text);

      // Advance clock 25 hours past the 24-hour verification token TTL.
      clock.advanceMs(25 * 60 * 60 * 1000);

      const expiredRes = await app.request("/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      expect(expiredRes.status).toBe(400);
      expect(await expiredRes.json()).toMatchObject({
        error: {
          code: "TOKEN_EXPIRED",
        },
      });
    });

    it("resends verification emails for Unverified Members and rejects unauthenticated or already-verified resend attempts", async () => {
      const { app, clock, emailSender } = buildHarness(testDb, "2026-05-01T09:00:00.000Z");

      // Unauthenticated resend returns 401.
      const unauthRes = await app.request("/api/auth/verify-email/resend", {
        method: "POST",
      });
      expect(unauthRes.status).toBe(401);

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      const sessionCookie = extractSessionCookie(signupRes);
      expect(emailSender.sent).toHaveLength(1);

      const resendRes = await app.request("/api/auth/verify-email/resend", {
        method: "POST",
        headers: { cookie: sessionCookie },
      });
      expect(resendRes.status).toBe(200);
      expect(await resendRes.json()).toEqual({ sent: true });
      expect(emailSender.sent).toHaveLength(2);

      const resentEmail = emailSender.sent[1];
      if (resentEmail === undefined) {
        throw new Error("Expected resent verification email");
      }
      const resentToken = extractVerificationToken(resentEmail.text);

      clock.set(mustTimestamp("2026-05-01T09:45:00.000Z"));
      const verifyRes = await app.request("/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: resentToken }),
      });
      expect(verifyRes.status).toBe(200);

      // Resending once verified returns 409 without sending another email.
      const resendAfterVerify = await app.request("/api/auth/verify-email/resend", {
        method: "POST",
        headers: { cookie: sessionCookie },
      });
      expect(resendAfterVerify.status).toBe(409);
      expect(await resendAfterVerify.json()).toMatchObject({
        error: {
          code: "ALREADY_VERIFIED",
        },
      });
      expect(emailSender.sent).toHaveLength(2);
    });
  });

  describe("PATCH /api/members/me", () => {
    it("returns 401 for unauthenticated profile update requests", async () => {
      const { app } = buildHarness(testDb);

      const res = await app.request("/api/members/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ displayName: "New Name" }),
      });
      expect(res.status).toBe(401);
    });

    it("updates displayName, birthdate, and timezone for an authenticated Member and persists changes", async () => {
      const { app, clock } = buildHarness(testDb, "2026-05-01T09:00:00.000Z");

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      const sessionCookie = extractSessionCookie(signupRes);

      clock.set(mustTimestamp("2026-05-01T11:30:00.000Z"));
      const patchRes = await app.request("/api/members/me", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: sessionCookie,
        },
        body: JSON.stringify({
          displayName: "  Alice Santos  ",
          birthdate: "1994-11-22",
          timezone: "america/new_york",
        }),
      });

      expect(patchRes.status).toBe(200);
      expect(await patchRes.json()).toMatchObject({
        member: {
          email: "alice@example.com",
          emailVerification: { status: "unverified" },
          handle: "alice_01",
          displayName: "Alice Santos",
          birthdate: "1994-11-22",
          timezone: "America/New_York",
          createdAt: "2026-05-01T09:00:00.000Z",
          updatedAt: "2026-05-01T11:30:00.000Z",
        },
      });

      // Partial update preserves untouched fields.
      clock.set(mustTimestamp("2026-05-01T12:00:00.000Z"));
      const partialRes = await app.request("/api/members/me", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: sessionCookie,
        },
        body: JSON.stringify({ displayName: "Ali" }),
      });
      expect(partialRes.status).toBe(200);
      expect(await partialRes.json()).toMatchObject({
        member: {
          displayName: "Ali",
          birthdate: "1994-11-22",
          timezone: "America/New_York",
          updatedAt: "2026-05-01T12:00:00.000Z",
        },
      });

      // Verify persistence via GET /api/members/me.
      const meRes = await app.request("/api/members/me", {
        headers: { cookie: sessionCookie },
      });
      expect(meRes.status).toBe(200);
      expect(await meRes.json()).toMatchObject({
        member: {
          displayName: "Ali",
          birthdate: "1994-11-22",
          timezone: "America/New_York",
        },
      });
    });

    it("rejects invalid displayName, timezone, and under-13 birthdate evaluated in the effective timezone", async () => {
      // At 2026-05-01T02:00:00Z it is 2026-04-30 in America/Los_Angeles, so 2013-05-01 is still age 12.
      const { app } = buildHarness(testDb, "2026-05-01T02:00:00.000Z");

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      const sessionCookie = extractSessionCookie(signupRes);

      const underAgeInTzRes = await app.request("/api/members/me", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: sessionCookie,
        },
        body: JSON.stringify({
          timezone: "America/Los_Angeles",
          birthdate: "2013-05-01",
        }),
      });
      expect(underAgeInTzRes.status).toBe(400);
      expect(await underAgeInTzRes.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "birthdate", code: "UNDER_MINIMUM_AGE" }],
        },
      });

      const invalidFieldsRes = await app.request("/api/members/me", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: sessionCookie,
        },
        body: JSON.stringify({
          displayName: "   ",
          timezone: "Not/A_Zone",
        }),
      });
      expect(invalidFieldsRes.status).toBe(400);
      expect(await invalidFieldsRes.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [
            { field: "displayName", code: "EMPTY" },
            { field: "timezone", code: "INVALID_TIMEZONE" },
          ],
        },
      });
    });

    it("documents all auth and member endpoints in GET /api/openapi.json", async () => {
      const { app } = buildHarness(testDb);
      const res = await app.request("/api/openapi.json");
      expect(res.status).toBe(200);
      const spec = await res.json();
      expect(spec).toMatchObject({
        paths: {
          "/api/auth/signup": { post: {} },
          "/api/auth/login": { post: {} },
          "/api/auth/logout": { post: {} },
          "/api/auth/verify-email": { post: {} },
          "/api/auth/verify-email/resend": { post: {} },
          "/api/members/me": { get: {}, patch: {} },
        },
      });
    });

    it("returns 401 before body validation for unauthenticated PATCH with empty, malformed, or non-JSON bodies", async () => {
      const { app } = buildHarness(testDb);

      expect((await app.request("/api/members/me", { method: "PATCH" })).status).toBe(401);
      expect(
        (
          await app.request("/api/members/me", {
            method: "PATCH",
            headers: { "content-type": "text/plain" },
            body: "not json",
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await app.request("/api/members/me", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: "{invalid",
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await app.request("/api/members/me", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ displayName: 123 }),
          })
        ).status,
      ).toBe(401);
    });

    it("rejects empty patches, unknown keys, malformed JSON, and timezone-only updates that violate minimum age", async () => {
      const { app } = buildHarness(testDb, "2026-05-01T02:00:00.000Z");

      // Malformed JSON returns structured 400 JSON.
      const malformedRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{bad",
      });
      expect(malformedRes.status).toBe(400);
      expect(await malformedRes.json()).toMatchObject({
        error: { code: "INVALID_JSON" },
      });

      // Member turns 13 today in Asia/Manila (2026-05-01), still 12 in America/Los_Angeles (2026-04-30).
      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          validSignupPayload({
            birthdate: "2013-05-01",
            timezone: "Asia/Manila",
          }),
        ),
      });
      expect(signupRes.status).toBe(201);
      const sessionCookie = extractSessionCookie(signupRes);

      const emptyPatchRes = await app.request("/api/members/me", {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: sessionCookie },
        body: JSON.stringify({}),
      });
      expect(emptyPatchRes.status).toBe(400);

      const unknownKeyRes = await app.request("/api/members/me", {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: sessionCookie },
        body: JSON.stringify({ email: "other@example.com" }),
      });
      expect(unknownKeyRes.status).toBe(400);

      const tzOnlyUnderAgeRes = await app.request("/api/members/me", {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: sessionCookie },
        body: JSON.stringify({ timezone: "America/Los_Angeles" }),
      });
      expect(tzOnlyUnderAgeRes.status).toBe(400);
      expect(await tzOnlyUnderAgeRes.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "birthdate", code: "UNDER_MINIMUM_AGE" }],
        },
      });
    });
  });

  describe("Security, email link confirmation, and delivery edge cases", () => {
    it("HTML-escapes displayName in verification emails and supports prefetcher-safe GET + POST /verify-email", async () => {
      const { app, clock, emailSender } = buildHarness(testDb, "2026-05-01T09:00:00.000Z");

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          validSignupPayload({
            displayName: '<a href="https://evil.test">Click</a>',
          }),
        ),
      });
      expect(signupRes.status).toBe(201);
      const sessionCookie = extractSessionCookie(signupRes);

      const email = emailSender.sent[0];
      if (email === undefined) {
        throw new Error("Expected verification email");
      }
      expect(email.html).toContain("&lt;a href=&quot;https://evil.test&quot;&gt;Click&lt;/a&gt;");
      expect(email.html).not.toContain('<a href="https://evil.test">');

      const token = extractVerificationToken(email.text);

      // GET /verify-email renders a confirmation form without mutating verification state.
      const getPage = await app.request(`/verify-email?token=${encodeURIComponent(token)}`);
      expect(getPage.status).toBe(200);
      expect(getPage.headers.get("content-type")).toContain("text/html");
      const getHtml = await getPage.text();
      expect(getHtml).toContain('method="post"');
      expect(getHtml).toContain('action="/verify-email"');

      const meBeforePost = await app.request("/api/members/me", {
        headers: { cookie: sessionCookie },
      });
      expect(await meBeforePost.json()).toMatchObject({
        member: { emailVerification: { status: "unverified" } },
      });

      // Submitting POST /verify-email consumes the token and transitions Unverified -> Verified.
      clock.set(mustTimestamp("2026-05-01T10:00:00.000Z"));
      const formBody = new URLSearchParams({ token }).toString();
      const postPage = await app.request("/verify-email", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: formBody,
      });
      expect(postPage.status).toBe(200);
      const postHtml = await postPage.text();
      expect(postHtml).toContain("Email verified");
      expect(postHtml).not.toContain('<a href="https://evil.test">');

      const meAfterPost = await app.request("/api/members/me", {
        headers: { cookie: sessionCookie },
      });
      expect(await meAfterPost.json()).toMatchObject({
        member: {
          emailVerification: {
            status: "verified",
            verifiedAt: "2026-05-01T10:00:00.000Z",
          },
        },
      });
    });

    it("keeps earlier unused tokens untouched when returning ALREADY_VERIFIED", async () => {
      const { app, emailSender } = buildHarness(testDb, "2026-05-01T09:00:00.000Z");

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      const sessionCookie = extractSessionCookie(signupRes);

      await app.request("/api/auth/verify-email/resend", {
        method: "POST",
        headers: { cookie: sessionCookie },
      });

      const firstEmail = emailSender.sent[0];
      const secondEmail = emailSender.sent[1];
      if (firstEmail === undefined || secondEmail === undefined) {
        throw new Error("Expected two verification emails");
      }
      const firstToken = extractVerificationToken(firstEmail.text);
      const secondToken = extractVerificationToken(secondEmail.text);

      // Verify using the second token.
      const verifySecond = await app.request("/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: secondToken }),
      });
      expect(verifySecond.status).toBe(200);

      // Submitting the earlier unused token returns ALREADY_VERIFIED repeatedly without mutating used_at.
      const firstAttempt = await app.request("/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: firstToken }),
      });
      expect(firstAttempt.status).toBe(409);
      expect(await firstAttempt.json()).toMatchObject({ error: { code: "ALREADY_VERIFIED" } });

      const secondAttempt = await app.request("/api/auth/verify-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: firstToken }),
      });
      expect(secondAttempt.status).toBe(409);
      expect(await secondAttempt.json()).toMatchObject({ error: { code: "ALREADY_VERIFIED" } });
    });

    it("revokes superseded session on re-login, rejects oversized login passwords, and sets Secure for uppercase HTTPS appBaseUrl", async () => {
      const clock = createFakeClock(mustTimestamp("2026-05-01T09:00:00.000Z"));
      const app = createApp({
        db: testDb.client,
        clock,
        emailSender: createFakeEmailSender(),
        imageStore: createInMemoryImageStore(),
        appBaseUrl: "HTTPS://ALAALA.TEST/",
      });

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      expect(signupRes.headers.get("set-cookie")).toContain("Secure");
      const firstCookie = extractSessionCookie(signupRes);

      const oversizedLogin = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "x".repeat(500),
        }),
      });
      expect(oversizedLogin.status).toBe(401);

      const reloginRes = await app.request("/api/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: firstCookie,
        },
        body: JSON.stringify({
          email: "alice@example.com",
          password: "correct horse battery staple",
        }),
      });
      expect(reloginRes.status).toBe(200);
      const secondCookie = extractSessionCookie(reloginRes);

      // Superseded session was revoked; new session works.
      expect(
        (await app.request("/api/members/me", { headers: { cookie: firstCookie } })).status,
      ).toBe(401);
      expect(
        (await app.request("/api/members/me", { headers: { cookie: secondCookie } })).status,
      ).toBe(200);
    });

    it("handles email delivery failure cleanly on signup and hides raw SMTP diagnostics on resend 502", async () => {
      const failingSender: EmailSender = {
        send() {
          return Promise.resolve(
            err({
              kind: "EMAIL_DELIVERY_FAILED",
              message: "connect ECONNREFUSED 10.0.0.5:1025",
            }),
          );
        },
      };

      const app = createApp({
        db: testDb.client,
        clock: createFakeClock(mustTimestamp("2026-05-01T09:00:00.000Z")),
        emailSender: failingSender,
        imageStore: createInMemoryImageStore(),
        appBaseUrl: "https://alaala.test",
      });

      const signupRes = await app.request("/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validSignupPayload()),
      });
      expect(signupRes.status).toBe(201);
      expect(await signupRes.json()).toMatchObject({
        verificationEmailSent: false,
      });
      const sessionCookie = extractSessionCookie(signupRes);

      const resendRes = await app.request("/api/auth/verify-email/resend", {
        method: "POST",
        headers: { cookie: sessionCookie },
      });
      expect(resendRes.status).toBe(502);
      const resendBody = await resendRes.json();
      expect(resendBody).toEqual({
        error: {
          code: "EMAIL_DELIVERY_FAILED",
          message: "Failed to send verification email. Please try again later.",
        },
      });
    });
  });
});
