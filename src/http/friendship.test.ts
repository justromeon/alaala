import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createUtcTimestamp } from "../shared/time";
import { createTestDatabase, type TestDatabase } from "../testing/db-harness";
import {
  createFakeClock,
  createFakeEmailSender,
  createInMemoryImageStore,
  type FakeClock,
} from "../testing/fakes";
import { createApp, type AppAdapters } from "./app";

function mustTimestamp(raw: string) {
  const result = createUtcTimestamp(raw);
  if (!result.ok) {
    throw new Error(`Invalid test timestamp: ${raw}`);
  }
  return result.value;
}

type SignedUpMember = {
  readonly id: string;
  readonly handle: string;
  readonly displayName: string;
  readonly cookie: string;
};

function buildHarness(
  testDb: TestDatabase,
  options: {
    readonly isoNow?: string;
    readonly onUnfriendCleanup?: AppAdapters["onUnfriendCleanup"];
    readonly onUnfriendAfterCommitError?: AppAdapters["onUnfriendAfterCommitError"];
  } = {},
): {
  readonly app: ReturnType<typeof createApp>;
  readonly clock: FakeClock;
} {
  const clock = createFakeClock(mustTimestamp(options.isoNow ?? "2026-05-01T09:00:00.000Z"));
  const app = createApp({
    db: testDb.client,
    clock,
    emailSender: createFakeEmailSender(),
    imageStore: createInMemoryImageStore(),
    appBaseUrl: "https://alaala.test",
    ...(options.onUnfriendCleanup !== undefined
      ? { onUnfriendCleanup: options.onUnfriendCleanup }
      : {}),
    ...(options.onUnfriendAfterCommitError !== undefined
      ? { onUnfriendAfterCommitError: options.onUnfriendAfterCommitError }
      : {}),
  });
  return { app, clock };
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

async function signupMember(
  app: ReturnType<typeof createApp>,
  params: { readonly handle: string; readonly email: string; readonly displayName: string },
): Promise<SignedUpMember> {
  const response = await app.request("/api/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: params.email,
      password: "correct horse battery staple",
      handle: params.handle,
      displayName: params.displayName,
      birthdate: "1995-05-10",
      timezone: "Asia/Manila",
    }),
  });
  if (response.status !== 201) {
    throw new Error(`Failed test signup (${String(response.status)}): ${await response.text()}`);
  }

  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !("member" in body)) {
    throw new Error("Unexpected signup response body");
  }
  const member: unknown = Reflect.get(body, "member");
  if (typeof member !== "object" || member === null) {
    throw new Error("Unexpected member payload");
  }
  const id: unknown = Reflect.get(member, "id");
  const handle: unknown = Reflect.get(member, "handle");
  const displayName: unknown = Reflect.get(member, "displayName");
  if (typeof id !== "string" || typeof handle !== "string" || typeof displayName !== "string") {
    throw new Error("Missing member fields in signup response");
  }

  return {
    id,
    handle,
    displayName,
    cookie: extractSessionCookie(response),
  };
}

function extractFriendshipId(body: unknown): string {
  if (typeof body !== "object" || body === null || !("friendship" in body)) {
    throw new Error("Expected friendship envelope");
  }
  const friendship: unknown = Reflect.get(body, "friendship");
  if (typeof friendship !== "object" || friendship === null) {
    throw new Error("Expected friendship object");
  }
  const id: unknown = Reflect.get(friendship, "id");
  if (typeof id !== "string") {
    throw new Error("Expected string friendship.id");
  }
  return id;
}

describe("Mutual friendships and @handle discovery", () => {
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

  describe("GET /api/members/by-handle/:handle", () => {
    it("requires authentication before validating handle syntax", async () => {
      const { app } = buildHarness(testDb);

      const response = await app.request("/api/members/by-handle/ab");
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        error: { code: "UNAUTHENTICATED" },
      });
    });

    it("looks up another Member by exact @handle without exposing email or private profile fields", async () => {
      const { app } = buildHarness(testDb);
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });

      const byPlain = await app.request("/api/members/by-handle/Bob_02", {
        headers: { cookie: alice.cookie },
      });
      expect(byPlain.status).toBe(200);
      const plainBody = await byPlain.json();
      expect(plainBody).toEqual({
        member: {
          id: bob.id,
          handle: "bob_02",
          displayName: "Bob Santos",
        },
      });

      const byAtPrefix = await app.request("/api/members/by-handle/@bob_02", {
        headers: { cookie: alice.cookie },
      });
      expect(byAtPrefix.status).toBe(200);
      expect(await byAtPrefix.json()).toEqual({
        member: {
          id: bob.id,
          handle: "bob_02",
          displayName: "Bob Santos",
        },
      });

      // Unknown handle returns 404 without leaking directory info
      const notFound = await app.request("/api/members/by-handle/charlie_03", {
        headers: { cookie: alice.cookie },
      });
      expect(notFound.status).toBe(404);
      expect(await notFound.json()).toMatchObject({
        error: { code: "MEMBER_NOT_FOUND" },
      });

      // Malformed handle returns 400 VALIDATION_FAILED
      const invalid = await app.request("/api/members/by-handle/bad-handle!", {
        headers: { cookie: alice.cookie },
      });
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "handle", code: "INVALID_CHARACTERS" }],
        },
      });

      // No public member directory exists
      const directory = await app.request("/api/members", {
        headers: { cookie: alice.cookie },
      });
      expect(directory.status).toBe(404);
    });
  });

  describe("POST /api/friendships/requests and GET /api/friendships", () => {
    it("requires authentication before validating request body on friendship routes", async () => {
      const { app } = buildHarness(testDb);

      const postRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: "x" }),
      });
      expect(postRes.status).toBe(401);

      const listRes = await app.request("/api/friendships");
      expect(listRes.status).toBe(401);

      const acceptRes = await app.request("/api/friendships/not-a-uuid/accept", { method: "POST" });
      expect(acceptRes.status).toBe(401);

      const declineRes = await app.request("/api/friendships/not-a-uuid/decline", {
        method: "POST",
      });
      expect(declineRes.status).toBe(401);

      const cancelRes = await app.request("/api/friendships/not-a-uuid/cancel", { method: "POST" });
      expect(cancelRes.status).toBe(401);

      const deleteRes = await app.request("/api/friendships/not-a-uuid", { method: "DELETE" });
      expect(deleteRes.status).toBe(401);
    });

    it("creates a Pending request by exact @handle, lists incoming/outgoing requests, and rejects self-friending or duplicates", async () => {
      const { app } = buildHarness(testDb);
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });

      // Self-friending rejected
      const selfRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "@alice_01" }),
      });
      expect(selfRes.status).toBe(400);
      expect(await selfRes.json()).toMatchObject({
        error: { code: "SELF_FRIENDSHIP_NOT_ALLOWED" },
      });

      // Invalid handle rejected
      const invalidRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "!!" }),
      });
      expect(invalidRes.status).toBe(400);
      expect(await invalidRes.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "handle", code: "TOO_SHORT" }],
        },
      });

      // Unknown handle rejected
      const missingRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "nobody_99" }),
      });
      expect(missingRes.status).toBe(404);
      expect(await missingRes.json()).toMatchObject({
        error: { code: "MEMBER_NOT_FOUND" },
      });

      // Happy path: Alice sends request to Bob
      const createRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "@Bob_02" }),
      });
      expect(createRes.status).toBe(201);
      const createdBody = await createRes.json();
      expect(createdBody).toMatchObject({
        friendship: {
          status: "pending",
          requesterId: alice.id,
          addresseeId: bob.id,
          friend: {
            id: bob.id,
            handle: "bob_02",
            displayName: "Bob Santos",
          },
          createdAt: "2026-05-01T09:00:00.000Z",
          updatedAt: "2026-05-01T09:00:00.000Z",
        },
      });

      // Duplicate outgoing request rejected
      const dupRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "bob_02" }),
      });
      expect(dupRes.status).toBe(409);
      expect(await dupRes.json()).toMatchObject({
        error: { code: "ALREADY_PENDING" },
      });

      // Reverse duplicate request from Bob rejected
      const reverseRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bob.cookie },
        body: JSON.stringify({ handle: "alice_01" }),
      });
      expect(reverseRes.status).toBe(409);
      expect(await reverseRes.json()).toMatchObject({
        error: { code: "INCOMING_REQUEST_ALREADY_PENDING" },
      });

      // Alice sees outgoingPending; Bob sees incomingPending
      const aliceListRes = await app.request("/api/friendships", {
        headers: { cookie: alice.cookie },
      });
      expect(aliceListRes.status).toBe(200);
      expect(await aliceListRes.json()).toMatchObject({
        accepted: [],
        incomingPending: [],
        outgoingPending: [
          {
            status: "pending",
            requesterId: alice.id,
            addresseeId: bob.id,
            friend: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
          },
        ],
      });

      const bobListRes = await app.request("/api/friendships", {
        headers: { cookie: bob.cookie },
      });
      expect(bobListRes.status).toBe(200);
      const bobList = await bobListRes.json();
      expect(bobList).toMatchObject({
        accepted: [],
        outgoingPending: [],
        incomingPending: [
          {
            status: "pending",
            requesterId: alice.id,
            addresseeId: bob.id,
            friend: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
          },
        ],
      });
    });

    it("prevents concurrent reverse requests from creating duplicate rows via canonical pair uniqueness", async () => {
      const { app } = buildHarness(testDb);
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });

      const [resA, resB] = await Promise.all([
        app.request("/api/friendships/requests", {
          method: "POST",
          headers: { "content-type": "application/json", cookie: alice.cookie },
          body: JSON.stringify({ handle: "bob_02" }),
        }),
        app.request("/api/friendships/requests", {
          method: "POST",
          headers: { "content-type": "application/json", cookie: bob.cookie },
          body: JSON.stringify({ handle: "alice_01" }),
        }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);

      const loserResponse = resA.status === 409 ? resA : resB;
      expect(await loserResponse.json()).toMatchObject({
        error: { code: "INCOMING_REQUEST_ALREADY_PENDING" },
      });
    });
  });

  describe("Accept, decline, cancel, and re-request lifecycle", () => {
    it("allows only the recipient to accept a Pending request, updates both Members' accepted lists, and rejects re-requesting an existing friend", async () => {
      const { app, clock } = buildHarness(testDb);
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });
      const charlie = await signupMember(app, {
        handle: "charlie_03",
        email: "charlie@example.com",
        displayName: "Charlie Cruz",
      });

      const createRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "bob_02" }),
      });
      expect(createRes.status).toBe(201);
      const created: unknown = await createRes.json();
      const friendshipId = extractFriendshipId(created);

      // Invalid UUID param -> 400
      const badIdRes = await app.request("/api/friendships/not-a-uuid/accept", {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(badIdRes.status).toBe(400);
      expect(await badIdRes.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "friendshipId", code: "INVALID_FRIENDSHIP_ID" }],
        },
      });

      // Requester cannot accept their own outgoing request -> 403
      const selfAcceptRes = await app.request(`/api/friendships/${friendshipId}/accept`, {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      expect(selfAcceptRes.status).toBe(403);
      expect(await selfAcceptRes.json()).toMatchObject({
        error: { code: "ONLY_RECIPIENT_CAN_ACCEPT" },
      });

      // Outsider cannot accept someone else's request -> 404
      const outsiderRes = await app.request(`/api/friendships/${friendshipId}/accept`, {
        method: "POST",
        headers: { cookie: charlie.cookie },
      });
      expect(outsiderRes.status).toBe(404);
      expect(await outsiderRes.json()).toMatchObject({
        error: { code: "FRIENDSHIP_NOT_FOUND" },
      });

      // Recipient accepts
      clock.set(mustTimestamp("2026-05-01T09:15:00.000Z"));
      const acceptRes = await app.request(`/api/friendships/${friendshipId}/accept`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(acceptRes.status).toBe(200);
      expect(await acceptRes.json()).toEqual({
        friendship: {
          id: friendshipId,
          status: "accepted",
          requesterId: alice.id,
          addresseeId: bob.id,
          friend: {
            id: alice.id,
            handle: "alice_01",
            displayName: "Alice Reyes",
          },
          acceptedAt: "2026-05-01T09:15:00.000Z",
          createdAt: "2026-05-01T09:00:00.000Z",
          updatedAt: "2026-05-01T09:15:00.000Z",
        },
      });

      // Double-accept, decline, or cancel on accepted friendship fails with 409 ALREADY_ACCEPTED
      const doubleAccept = await app.request(`/api/friendships/${friendshipId}/accept`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(doubleAccept.status).toBe(409);
      expect(await doubleAccept.json()).toMatchObject({
        error: { code: "ALREADY_ACCEPTED" },
      });

      const declineAccepted = await app.request(`/api/friendships/${friendshipId}/decline`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(declineAccepted.status).toBe(409);
      expect(await declineAccepted.json()).toMatchObject({
        error: { code: "ALREADY_ACCEPTED" },
      });

      const cancelAccepted = await app.request(`/api/friendships/${friendshipId}/cancel`, {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      expect(cancelAccepted.status).toBe(409);
      expect(await cancelAccepted.json()).toMatchObject({
        error: { code: "ALREADY_ACCEPTED" },
      });

      // Requesting an existing friend fails with 409 ALREADY_FRIENDS in both directions
      const reqAgainAlice = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "bob_02" }),
      });
      expect(reqAgainAlice.status).toBe(409);
      expect(await reqAgainAlice.json()).toMatchObject({
        error: { code: "ALREADY_FRIENDS" },
      });

      const reqAgainBob = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bob.cookie },
        body: JSON.stringify({ handle: "alice_01" }),
      });
      expect(reqAgainBob.status).toBe(409);
      expect(await reqAgainBob.json()).toMatchObject({
        error: { code: "ALREADY_FRIENDS" },
      });

      // Both Members see each other in accepted list
      const aliceList = await app.request("/api/friendships", {
        headers: { cookie: alice.cookie },
      });
      expect(await aliceList.json()).toMatchObject({
        accepted: [
          {
            id: friendshipId,
            status: "accepted",
            friend: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
            acceptedAt: "2026-05-01T09:15:00.000Z",
          },
        ],
        incomingPending: [],
        outgoingPending: [],
      });

      const bobList = await app.request("/api/friendships", {
        headers: { cookie: bob.cookie },
      });
      expect(await bobList.json()).toMatchObject({
        accepted: [
          {
            id: friendshipId,
            status: "accepted",
            friend: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
            acceptedAt: "2026-05-01T09:15:00.000Z",
          },
        ],
        incomingPending: [],
        outgoingPending: [],
      });
    });

    it("allows recipient to decline and requester to re-request later, and allows requester to cancel", async () => {
      const { app, clock } = buildHarness(testDb);
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });

      const req1 = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "bob_02" }),
      });
      const req1Body: unknown = await req1.json();
      const friendshipId = extractFriendshipId(req1Body);

      // Sender cannot decline their own outgoing request -> 403
      const senderDecline = await app.request(`/api/friendships/${friendshipId}/decline`, {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      expect(senderDecline.status).toBe(403);
      expect(await senderDecline.json()).toMatchObject({
        error: { code: "ONLY_RECIPIENT_CAN_DECLINE" },
      });

      // Recipient cannot cancel an incoming request -> 403
      const recipientCancel = await app.request(`/api/friendships/${friendshipId}/cancel`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(recipientCancel.status).toBe(403);
      expect(await recipientCancel.json()).toMatchObject({
        error: { code: "ONLY_REQUESTER_CAN_CANCEL" },
      });

      // Bob declines
      clock.set(mustTimestamp("2026-05-01T09:10:00.000Z"));
      const declineRes = await app.request(`/api/friendships/${friendshipId}/decline`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(declineRes.status).toBe(200);
      expect(await declineRes.json()).toEqual({
        friendship: {
          id: friendshipId,
          status: "declined",
          requesterId: alice.id,
          addresseeId: bob.id,
          friend: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
          declinedAt: "2026-05-01T09:10:00.000Z",
          createdAt: "2026-05-01T09:00:00.000Z",
          updatedAt: "2026-05-01T09:10:00.000Z",
        },
      });

      // Declined request is excluded from active/pending lists and cannot be accepted
      const bobListAfterDecline = await app.request("/api/friendships", {
        headers: { cookie: bob.cookie },
      });
      expect(await bobListAfterDecline.json()).toEqual({
        accepted: [],
        incomingPending: [],
        outgoingPending: [],
      });

      const acceptDeclined = await app.request(`/api/friendships/${friendshipId}/accept`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(acceptDeclined.status).toBe(409);
      expect(await acceptDeclined.json()).toMatchObject({
        error: { code: "NOT_PENDING" },
      });

      const declineDeclined = await app.request(`/api/friendships/${friendshipId}/decline`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(declineDeclined.status).toBe(409);
      expect(await declineDeclined.json()).toMatchObject({
        error: { code: "NOT_PENDING" },
      });

      const cancelDeclined = await app.request(`/api/friendships/${friendshipId}/cancel`, {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      expect(cancelDeclined.status).toBe(409);
      expect(await cancelDeclined.json()).toMatchObject({
        error: { code: "NOT_PENDING" },
      });

      const deleteDeclined = await app.request(`/api/friendships/${friendshipId}`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(deleteDeclined.status).toBe(409);
      expect(await deleteDeclined.json()).toMatchObject({
        error: { code: "NOT_ACCEPTED" },
      });

      // Alice re-requests later -> succeeds cleanly with a fresh friendshipId and fresh createdAt
      clock.set(mustTimestamp("2026-05-01T09:20:00.000Z"));
      const rereqRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "bob_02" }),
      });
      expect(rereqRes.status).toBe(201);
      const rereqBody = await rereqRes.json();
      const secondFriendshipId = extractFriendshipId(rereqBody);
      expect(secondFriendshipId).not.toBe(friendshipId);
      expect(rereqBody).toEqual({
        friendship: {
          id: secondFriendshipId,
          status: "pending",
          requesterId: alice.id,
          addresseeId: bob.id,
          friend: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
          createdAt: "2026-05-01T09:20:00.000Z",
          updatedAt: "2026-05-01T09:20:00.000Z",
        },
      });

      // A stale action against the old declined friendshipId fails cleanly instead of mutating the new request
      const staleDecline = await app.request(`/api/friendships/${friendshipId}/decline`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(staleDecline.status).toBe(404);
      expect(await staleDecline.json()).toMatchObject({
        error: { code: "FRIENDSHIP_NOT_FOUND" },
      });

      // Alice cancels her outgoing request
      clock.set(mustTimestamp("2026-05-01T09:25:00.000Z"));
      const cancelRes = await app.request(`/api/friendships/${secondFriendshipId}/cancel`, {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      expect(cancelRes.status).toBe(200);
      expect(await cancelRes.json()).toEqual({
        friendship: {
          id: secondFriendshipId,
          status: "cancelled",
          requesterId: alice.id,
          addresseeId: bob.id,
          friend: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
          cancelledAt: "2026-05-01T09:25:00.000Z",
          createdAt: "2026-05-01T09:20:00.000Z",
          updatedAt: "2026-05-01T09:25:00.000Z",
        },
      });

      // Invalid transitions on a cancelled request fail cleanly
      for (const action of ["accept", "decline", "cancel"] as const) {
        const res = await app.request(`/api/friendships/${secondFriendshipId}/${action}`, {
          method: "POST",
          headers: { cookie: action === "cancel" ? alice.cookie : bob.cookie },
        });
        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ error: { code: "NOT_PENDING" } });
      }
      const deleteCancelled = await app.request(`/api/friendships/${secondFriendshipId}`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(deleteCancelled.status).toBe(409);
      expect(await deleteCancelled.json()).toMatchObject({ error: { code: "NOT_ACCEPTED" } });

      // Bob can now request Alice cleanly after cancellation with a fresh friendshipId
      clock.set(mustTimestamp("2026-05-01T09:30:00.000Z"));
      const bobReqRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bob.cookie },
        body: JSON.stringify({ handle: "alice_01" }),
      });
      expect(bobReqRes.status).toBe(201);
      const bobReqBody = await bobReqRes.json();
      const thirdFriendshipId = extractFriendshipId(bobReqBody);
      expect(thirdFriendshipId).not.toBe(secondFriendshipId);
      expect(bobReqBody).toEqual({
        friendship: {
          id: thirdFriendshipId,
          status: "pending",
          requesterId: bob.id,
          addresseeId: alice.id,
          friend: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
          createdAt: "2026-05-01T09:30:00.000Z",
          updatedAt: "2026-05-01T09:30:00.000Z",
        },
      });
    });

    it("enforces self-friendship, canonical ordering, and pair uniqueness directly at the PostgreSQL constraint level", async () => {
      const { app } = buildHarness(testDb);
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });

      const [lowId, highId] = alice.id < bob.id ? [alice.id, bob.id] : [bob.id, alice.id];

      // Self-friendship violates friendships_canonical_pair_check
      await expect(
        testDb.client.pool.query(
          `INSERT INTO friendships (id, member_low_id, member_high_id, requester_id, status, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $1, $1, 'pending', now(), now())`,
          [alice.id],
        ),
      ).rejects.toThrow(/friendships_canonical_pair_check/);

      // Unordered pair (high < low reversed) violates friendships_canonical_pair_check
      await expect(
        testDb.client.pool.query(
          `INSERT INTO friendships (id, member_low_id, member_high_id, requester_id, status, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, $1, 'pending', now(), now())`,
          [highId, lowId],
        ),
      ).rejects.toThrow(/friendships_canonical_pair_check/);

      // Accepted status without accepted_at violates friendships_status_timestamps_check
      await expect(
        testDb.client.pool.query(
          `INSERT INTO friendships (id, member_low_id, member_high_id, requester_id, status, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, $1, 'accepted', now(), now())`,
          [lowId, highId],
        ),
      ).rejects.toThrow(/friendships_status_timestamps_check/);

      // Insert valid canonical row, then verify duplicate canonical pair violates friendships_member_pair_unique
      await testDb.client.pool.query(
        `INSERT INTO friendships (id, member_low_id, member_high_id, requester_id, status, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $1, 'pending', now(), now())`,
        [lowId, highId],
      );

      await expect(
        testDb.client.pool.query(
          `INSERT INTO friendships (id, member_low_id, member_high_id, requester_id, status, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, $2, 'pending', now(), now())`,
          [lowId, highId],
        ),
      ).rejects.toThrow(/friendships_member_pair_unique/);
    });
  });

  describe("DELETE /api/friendships/:friendshipId (atomic unfriend)", () => {
    it("allows either accepted friend to unfriend cleanly, rejects non-accepted or outsider calls, and allows re-requesting afterwards", async () => {
      const { app } = buildHarness(testDb);
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });
      const charlie = await signupMember(app, {
        handle: "charlie_03",
        email: "charlie@example.com",
        displayName: "Charlie Cruz",
      });

      const createRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "bob_02" }),
      });
      const friendshipId = extractFriendshipId(await createRes.json());

      // Cannot unfriend a Pending request -> 409 NOT_ACCEPTED
      const unfriendPending = await app.request(`/api/friendships/${friendshipId}`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(unfriendPending.status).toBe(409);
      expect(await unfriendPending.json()).toMatchObject({
        error: { code: "NOT_ACCEPTED" },
      });

      // Bob accepts
      const acceptRes = await app.request(`/api/friendships/${friendshipId}/accept`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(acceptRes.status).toBe(200);

      // Outsider cannot unfriend -> 404 FRIENDSHIP_NOT_FOUND
      const outsiderUnfriend = await app.request(`/api/friendships/${friendshipId}`, {
        method: "DELETE",
        headers: { cookie: charlie.cookie },
      });
      expect(outsiderUnfriend.status).toBe(404);
      expect(await outsiderUnfriend.json()).toMatchObject({
        error: { code: "FRIENDSHIP_NOT_FOUND" },
      });

      // Invalid UUID -> 400 VALIDATION_FAILED
      const badIdRes = await app.request("/api/friendships/not-a-uuid", {
        method: "DELETE",
        headers: { cookie: bob.cookie },
      });
      expect(badIdRes.status).toBe(400);

      // Original addressee (Bob) unfriends Alice
      const unfriendRes = await app.request(`/api/friendships/${friendshipId}`, {
        method: "DELETE",
        headers: { cookie: bob.cookie },
      });
      expect(unfriendRes.status).toBe(200);
      expect(await unfriendRes.json()).toEqual({
        unfriended: true,
        friendshipId,
      });

      // Second unfriend returns 404
      const secondUnfriend = await app.request(`/api/friendships/${friendshipId}`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(secondUnfriend.status).toBe(404);

      // Both lists are now empty
      expect(
        await (await app.request("/api/friendships", { headers: { cookie: alice.cookie } })).json(),
      ).toEqual({ accepted: [], incomingPending: [], outgoingPending: [] });
      expect(
        await (await app.request("/api/friendships", { headers: { cookie: bob.cookie } })).json(),
      ).toEqual({ accepted: [], incomingPending: [], outgoingPending: [] });

      // Either friend can request again cleanly, creating a fresh Friendship
      const rereqRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: bob.cookie },
        body: JSON.stringify({ handle: "alice_01" }),
      });
      expect(rereqRes.status).toBe(201);
      const newFriendshipId = extractFriendshipId(await rereqRes.json());
      expect(newFriendshipId).not.toBe(friendshipId);
    });

    it("executes downstream cleanup hooks atomically inside the unfriend transaction, rolls back on hook failure, and runs afterCommit best-effort", async () => {
      let shouldFailHook = true;
      const hookInvocations: string[] = [];
      const afterCommitErrors: unknown[] = [];
      let afterCommitCalls = 0;

      const { app } = buildHarness(testDb, {
        onUnfriendAfterCommitError: (error) => {
          afterCommitErrors.push(error);
        },
        onUnfriendCleanup: [
          async (tx, friendship) => {
            await tx.execute(sql`SELECT 1`);
            hookInvocations.push(friendship.id);
            if (shouldFailHook) {
              throw new Error("Simulated downstream cleanup failure");
            }
            return {
              afterCommit: () => {
                afterCommitCalls += 1;
                return Promise.reject(
                  new Error("Best-effort S3 delete error should not fail unfriend"),
                );
              },
            };
          },
        ],
      });

      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });

      const createRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: "bob_02" }),
      });
      const friendshipId = extractFriendshipId(await createRes.json());

      expect(
        (
          await app.request(`/api/friendships/${friendshipId}/accept`, {
            method: "POST",
            headers: { cookie: bob.cookie },
          })
        ).status,
      ).toBe(200);

      // When transactional cleanup hook fails, unfriend returns 500 and rolls back completely
      const failedUnfriend = await app.request(`/api/friendships/${friendshipId}`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(failedUnfriend.status).toBe(500);
      expect(hookInvocations).toEqual([friendshipId]);
      expect(afterCommitCalls).toBe(0);
      expect(afterCommitErrors).toHaveLength(0);

      // Friendship is still Accepted after rollback
      const aliceListAfterRollback = await app.request("/api/friendships", {
        headers: { cookie: alice.cookie },
      });
      expect(await aliceListAfterRollback.json()).toMatchObject({
        accepted: [{ id: friendshipId, status: "accepted" }],
      });

      // When hook succeeds, transaction commits, afterCommit runs best-effort, and errors are reported
      shouldFailHook = false;
      const succeededUnfriend = await app.request(`/api/friendships/${friendshipId}`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(succeededUnfriend.status).toBe(200);
      expect(hookInvocations).toEqual([friendshipId, friendshipId]);
      expect(afterCommitCalls).toBe(1);
      expect(afterCommitErrors).toHaveLength(1);
      expect(afterCommitErrors[0]).toBeInstanceOf(Error);

      // Friendship is gone after commit
      const aliceListAfterCommit = await app.request("/api/friendships", {
        headers: { cookie: alice.cookie },
      });
      expect(await aliceListAfterCommit.json()).toEqual({
        accepted: [],
        incomingPending: [],
        outgoingPending: [],
      });
    });
  });

  describe("OpenAPI documentation", () => {
    it("documents all handle lookup and friendship endpoints in GET /api/openapi.json", async () => {
      const { app } = buildHarness(testDb);
      const response = await app.request("/api/openapi.json");
      expect(response.status).toBe(200);

      const spec = await response.json();
      expect(spec).toMatchObject({
        paths: {
          "/api/members/by-handle/{handle}": { get: {} },
          "/api/friendships": { get: {} },
          "/api/friendships/requests": { post: {} },
          "/api/friendships/{friendshipId}/accept": { post: {} },
          "/api/friendships/{friendshipId}/decline": { post: {} },
          "/api/friendships/{friendshipId}/cancel": { post: {} },
          "/api/friendships/{friendshipId}": { delete: {} },
        },
      });
    });
  });
});
