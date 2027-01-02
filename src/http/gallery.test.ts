import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ImageStore } from "../application/ports";
import { err } from "../shared/result";
import { createUtcTimestamp } from "../shared/time";
import { createTestDatabase, type TestDatabase } from "../testing/db-harness";
import {
  createFakeClock,
  createFakeEmailSender,
  createInMemoryImageStore,
  type FakeClock,
  type InMemoryImageStore,
} from "../testing/fakes";
import { createApp } from "./app";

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

type MemoryPayload = {
  readonly id: string;
  readonly caption: string | null;
  readonly imageUrl: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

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
    throw new Error("Unexpected friendship response");
  }
  const friendship: unknown = Reflect.get(body, "friendship");
  if (typeof friendship !== "object" || friendship === null) {
    throw new Error("Unexpected friendship object");
  }
  const friendshipId: unknown = Reflect.get(friendship, "id");
  if (typeof friendshipId !== "string") {
    throw new Error("Expected friendship.id string");
  }
  return friendshipId;
}

function extractMemoryPayload(body: unknown): MemoryPayload {
  if (typeof body !== "object" || body === null || !("memory" in body)) {
    throw new Error("Unexpected memory envelope");
  }
  const memory: unknown = Reflect.get(body, "memory");
  if (typeof memory !== "object" || memory === null) {
    throw new Error("Unexpected memory object");
  }
  const id: unknown = Reflect.get(memory, "id");
  const caption: unknown = Reflect.get(memory, "caption");
  const imageUrl: unknown = Reflect.get(memory, "imageUrl");
  const createdAt: unknown = Reflect.get(memory, "createdAt");
  const updatedAt: unknown = Reflect.get(memory, "updatedAt");
  if (
    typeof id !== "string" ||
    (typeof caption !== "string" && caption !== null) ||
    typeof imageUrl !== "string" ||
    typeof createdAt !== "string" ||
    typeof updatedAt !== "string"
  ) {
    throw new Error("Missing expected fields in memory payload");
  }
  return { id, caption, imageUrl, createdAt, updatedAt };
}

async function becomeAcceptedFriends(
  app: ReturnType<typeof createApp>,
  requester: SignedUpMember,
  recipient: SignedUpMember,
): Promise<string> {
  const reqRes = await app.request("/api/friendships/requests", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: requester.cookie },
    body: JSON.stringify({ handle: recipient.handle }),
  });
  if (reqRes.status !== 201) {
    throw new Error(`Failed friendship request: ${await reqRes.text()}`);
  }
  const friendshipId = extractFriendshipId(await reqRes.json());

  const acceptRes = await app.request(`/api/friendships/${friendshipId}/accept`, {
    method: "POST",
    headers: { cookie: recipient.cookie },
  });
  if (acceptRes.status !== 200) {
    throw new Error(`Failed friendship accept: ${await acceptRes.text()}`);
  }

  return friendshipId;
}

async function makePngBytes(r: number, g: number, b: number): Promise<Uint8Array> {
  const buffer = await sharp({
    create: {
      width: 16,
      height: 16,
      channels: 3,
      background: { r, g, b },
    },
  })
    .png()
    .toBuffer();

  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

function buildMemoryFormData(options: {
  readonly imageBytes: Uint8Array;
  readonly caption?: string;
}): FormData {
  const form = new FormData();
  const copy = new Uint8Array(options.imageBytes.byteLength);
  copy.set(options.imageBytes);
  const file = new File([copy.buffer], "memory.png", { type: "image/png" });
  form.set("image", file);
  if (options.caption !== undefined) {
    form.set("caption", options.caption);
  }
  return form;
}

async function assignMemory(
  app: ReturnType<typeof createApp>,
  author: SignedUpMember,
  recipient: SignedUpMember,
  options: { readonly color: readonly [number, number, number]; readonly caption?: string },
): Promise<MemoryPayload> {
  const png = await makePngBytes(options.color[0], options.color[1], options.color[2]);
  const res = await app.request(`/api/friendships/${recipient.id}/memory`, {
    method: "PUT",
    headers: { cookie: author.cookie },
    body: buildMemoryFormData({
      imageBytes: png,
      ...(options.caption !== undefined ? { caption: options.caption } : {}),
    }),
  });
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`Failed memory assignment (${String(res.status)}): ${await res.text()}`);
  }
  return extractMemoryPayload(await res.json());
}

function buildHarness(
  testDb: TestDatabase,
  options: {
    readonly isoNow?: string;
    readonly imageStore?: ImageStore;
  } = {},
): {
  readonly app: ReturnType<typeof createApp>;
  readonly clock: FakeClock;
  readonly imageStore: InMemoryImageStore;
} {
  const clock = createFakeClock(mustTimestamp(options.isoNow ?? "2026-05-01T09:02:00.000Z"));
  const imageStore = createInMemoryImageStore();
  const app = createApp({
    db: testDb.client,
    clock,
    emailSender: createFakeEmailSender(),
    imageStore: options.imageStore ?? imageStore,
    appBaseUrl: "https://alaala.test",
  });
  return { app, clock, imageStore };
}

describe("Private Member Gallery and recipient hide/unhide controls", () => {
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

  describe("GET /api/galleries/me and GET /api/galleries/:memberId — visibility, attribution, and privacy", () => {
    it("denies unauthenticated visitors, non-friends, pending, declined, cancelled, and unfriended callers", async () => {
      const { app } = buildHarness(testDb);
      const owner = await signupMember(app, {
        handle: "owner_01",
        email: "owner@example.com",
        displayName: "Owner Reyes",
      });
      const stranger = await signupMember(app, {
        handle: "stranger_02",
        email: "stranger@example.com",
        displayName: "Stranger Santos",
      });
      const pendingMember = await signupMember(app, {
        handle: "pending_03",
        email: "pending@example.com",
        displayName: "Pending Cruz",
      });
      const declinedMember = await signupMember(app, {
        handle: "declined_04",
        email: "declined@example.com",
        displayName: "Declined Lim",
      });
      const cancelledMember = await signupMember(app, {
        handle: "cancelled_05",
        email: "cancelled@example.com",
        displayName: "Cancelled Tan",
      });
      const formerFriend = await signupMember(app, {
        handle: "former_06",
        email: "former@example.com",
        displayName: "Former Ong",
      });

      // Unauthenticated -> 401 (including malformed memberId checked after auth)
      expect((await app.request("/api/galleries/me")).status).toBe(401);
      expect((await app.request(`/api/galleries/${owner.id}`)).status).toBe(401);
      expect((await app.request("/api/galleries/not-a-uuid")).status).toBe(401);

      // Authenticated invalid memberId -> 400 VALIDATION_FAILED
      const invalidIdRes = await app.request("/api/galleries/not-a-uuid", {
        headers: { cookie: stranger.cookie },
      });
      expect(invalidIdRes.status).toBe(400);
      expect(await invalidIdRes.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "memberId", code: "INVALID_MEMBER_ID" }],
        },
      });

      // Non-friend -> 403
      const strangerRes = await app.request(`/api/galleries/${owner.id}`, {
        headers: { cookie: stranger.cookie },
      });
      expect(strangerRes.status).toBe(403);
      expect(await strangerRes.json()).toMatchObject({
        error: { code: "NOT_ACCEPTED_FRIEND" },
      });

      // Non-existent valid UUID -> 403 (does not leak Member existence)
      const unknownUuidRes = await app.request(
        "/api/galleries/99999999-9999-4999-8999-999999999999",
        {
          headers: { cookie: stranger.cookie },
        },
      );
      expect(unknownUuidRes.status).toBe(403);
      expect(await unknownUuidRes.json()).toMatchObject({
        error: { code: "NOT_ACCEPTED_FRIEND" },
      });

      // Pending friendship -> 403 in both directions
      const pendingReq = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: pendingMember.cookie },
        body: JSON.stringify({ handle: owner.handle }),
      });
      expect(pendingReq.status).toBe(201);
      expect(
        (
          await app.request(`/api/galleries/${owner.id}`, {
            headers: { cookie: pendingMember.cookie },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await app.request(`/api/galleries/${pendingMember.id}`, {
            headers: { cookie: owner.cookie },
          })
        ).status,
      ).toBe(403);

      // Declined friendship -> 403
      const declineReq = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: declinedMember.cookie },
        body: JSON.stringify({ handle: owner.handle }),
      });
      const declineId = extractFriendshipId(await declineReq.json());
      await app.request(`/api/friendships/${declineId}/decline`, {
        method: "POST",
        headers: { cookie: owner.cookie },
      });
      expect(
        (
          await app.request(`/api/galleries/${owner.id}`, {
            headers: { cookie: declinedMember.cookie },
          })
        ).status,
      ).toBe(403);

      // Cancelled friendship -> 403
      const cancelReq = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: cancelledMember.cookie },
        body: JSON.stringify({ handle: owner.handle }),
      });
      const cancelId = extractFriendshipId(await cancelReq.json());
      await app.request(`/api/friendships/${cancelId}/cancel`, {
        method: "POST",
        headers: { cookie: cancelledMember.cookie },
      });
      expect(
        (
          await app.request(`/api/galleries/${owner.id}`, {
            headers: { cookie: cancelledMember.cookie },
          })
        ).status,
      ).toBe(403);

      // Accepted then unfriended -> loses access immediately (403)
      const formerFriendshipId = await becomeAcceptedFriends(app, formerFriend, owner);
      expect(
        (
          await app.request(`/api/galleries/${owner.id}`, {
            headers: { cookie: formerFriend.cookie },
          })
        ).status,
      ).toBe(200);
      await app.request(`/api/friendships/${formerFriendshipId}`, {
        method: "DELETE",
        headers: { cookie: owner.cookie },
      });
      expect(
        (
          await app.request(`/api/galleries/${owner.id}`, {
            headers: { cookie: formerFriend.cookie },
          })
        ).status,
      ).toBe(403);
    });

    it("immediately displays newly assigned Memories to owner and accepted friends with attribution, caption, and bucketed presigned URLs", async () => {
      const { app, clock } = buildHarness(testDb, { isoNow: "2026-05-01T09:02:00.000Z" });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const charlie = await signupMember(app, {
        handle: "charlie_03",
        email: "charlie@example.com",
        displayName: "Charlie Cruz",
      });

      await becomeAcceptedFriends(app, alice, bob);
      await becomeAcceptedFriends(app, charlie, bob);

      // Empty Gallery initially for both owner (/me and /:memberId) and accepted friend
      const emptyOwnRes = await app.request("/api/galleries/me", {
        headers: { cookie: bob.cookie },
      });
      expect(emptyOwnRes.status).toBe(200);
      expect(await emptyOwnRes.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: [],
      });

      // Alice assigns a Memory with caption to Bob at 09:02
      const aliceMemory = await assignMemory(app, alice, bob, {
        color: [220, 140, 90],
        caption: "Tagaytay sunrise",
      });

      // Charlie assigns a Memory without caption to Bob at 09:05
      clock.set(mustTimestamp("2026-05-01T09:05:00.000Z"));
      const charlieMemory = await assignMemory(app, charlie, bob, {
        color: [80, 160, 220],
      });

      // Bob also assigns a Memory to Alice (must NOT appear on Bob's own Gallery)
      await assignMemory(app, bob, alice, {
        color: [100, 200, 120],
        caption: "For Alice only",
      });

      const expectedMemoriesInBucket1 = [
        {
          id: charlieMemory.id,
          author: { id: charlie.id, handle: "charlie_03", displayName: "Charlie Cruz" },
          caption: null,
          imageUrl: charlieMemory.imageUrl,
          createdAt: "2026-05-01T09:05:00.000Z",
          updatedAt: "2026-05-01T09:05:00.000Z",
        },
        {
          id: aliceMemory.id,
          author: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
          caption: "Tagaytay sunrise",
          imageUrl: aliceMemory.imageUrl,
          createdAt: "2026-05-01T09:02:00.000Z",
          updatedAt: "2026-05-01T09:02:00.000Z",
        },
      ];

      // Within the same 15-minute bucket (09:00..09:14:59), presigned URLs are identical
      clock.set(mustTimestamp("2026-05-01T09:14:59.000Z"));

      const bobMeRes = await app.request("/api/galleries/me", {
        headers: { cookie: bob.cookie },
      });
      expect(bobMeRes.status).toBe(200);
      expect(await bobMeRes.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: expectedMemoriesInBucket1,
      });

      // Owner fetching by own memberId gets the same Gallery
      const bobByIdRes = await app.request(`/api/galleries/${bob.id}`, {
        headers: { cookie: bob.cookie },
      });
      expect(bobByIdRes.status).toBe(200);
      expect(await bobByIdRes.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: expectedMemoriesInBucket1,
      });

      // Accepted friend (Alice) sees Bob's Gallery with both Alice's and Charlie's Memories
      // (even though Alice and Charlie are not friends with each other)
      const aliceViewingBobRes = await app.request(`/api/galleries/${bob.id}`, {
        headers: { cookie: alice.cookie },
      });
      expect(aliceViewingBobRes.status).toBe(200);
      expect(await aliceViewingBobRes.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: expectedMemoriesInBucket1,
      });

      // Crossing into the next 15-minute bucket (09:15) rotates the presigned URLs
      clock.set(mustTimestamp("2026-05-01T09:15:00.000Z"));
      const nextBucketRes = await app.request(`/api/galleries/${bob.id}`, {
        headers: { cookie: charlie.cookie },
      });
      expect(nextBucketRes.status).toBe(200);
      const nextBucketBody = await nextBucketRes.json();
      expect(nextBucketBody).toMatchObject({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: [
          { id: charlieMemory.id, author: { handle: "charlie_03" } },
          { id: aliceMemory.id, author: { handle: "alice_01" } },
        ],
      });
      if (typeof nextBucketBody !== "object" || nextBucketBody === null) {
        throw new Error("Expected object body");
      }
      const nextMemories: unknown = Reflect.get(nextBucketBody, "memories");
      if (!Array.isArray(nextMemories)) {
        throw new Error("Expected memories array");
      }
      const firstItem: unknown = nextMemories[0];
      const secondItem: unknown = nextMemories[1];
      if (
        typeof firstItem !== "object" ||
        firstItem === null ||
        typeof secondItem !== "object" ||
        secondItem === null
      ) {
        throw new Error("Expected gallery memory objects");
      }
      const rotatedCharlieUrl: unknown = Reflect.get(firstItem, "imageUrl");
      const rotatedAliceUrl: unknown = Reflect.get(secondItem, "imageUrl");
      expect(rotatedCharlieUrl).not.toBe(charlieMemory.imageUrl);
      expect(rotatedAliceUrl).not.toBe(aliceMemory.imageUrl);
    });

    it("returns 503 STORAGE_UNAVAILABLE when presigning Gallery image URLs fails", async () => {
      const backingStore = createInMemoryImageStore();
      let failPresign = false;
      const flakyStore: ImageStore = {
        putMemoryImage: (input) => backingStore.putMemoryImage(input),
        deleteObject: (key) => backingStore.deleteObject(key),
        presignGetUrl(key, now) {
          if (failPresign) {
            return Promise.resolve(
              err({ kind: "STORAGE_UNAVAILABLE", message: "Simulated presign outage" }),
            );
          }
          return backingStore.presignGetUrl(key, now);
        },
      };

      const { app } = buildHarness(testDb, { imageStore: flakyStore });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      await becomeAcceptedFriends(app, alice, bob);
      await assignMemory(app, alice, bob, { color: [100, 120, 140], caption: "Test" });

      failPresign = true;
      const res = await app.request("/api/galleries/me", {
        headers: { cookie: bob.cookie },
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({
        error: { code: "STORAGE_UNAVAILABLE" },
      });
    });
  });

  describe("Hide, unhide, and private hidden-Memories view", () => {
    it("allows the Gallery owner to hide and unhide a Memory without affecting Friendship or the author's Memory", async () => {
      const { app, clock } = buildHarness(testDb, { isoNow: "2026-05-01T09:02:00.000Z" });
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const charlie = await signupMember(app, {
        handle: "charlie_03",
        email: "charlie@example.com",
        displayName: "Charlie Cruz",
      });

      const aliceBobFriendshipId = await becomeAcceptedFriends(app, alice, bob);
      await becomeAcceptedFriends(app, charlie, bob);

      const aliceMemory = await assignMemory(app, alice, bob, {
        color: [220, 140, 90],
        caption: "From Alice",
      });
      clock.set(mustTimestamp("2026-05-01T09:04:00.000Z"));
      const charlieMemory = await assignMemory(app, charlie, bob, {
        color: [80, 140, 220],
        caption: "From Charlie",
      });

      // Initially hidden Memories list is empty
      const initialHiddenRes = await app.request("/api/galleries/me/hidden", {
        headers: { cookie: bob.cookie },
      });
      expect(initialHiddenRes.status).toBe(200);
      expect(await initialHiddenRes.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: [],
      });

      // Bob hides Alice's Memory at 09:06
      clock.set(mustTimestamp("2026-05-01T09:06:00.000Z"));
      const hideRes = await app.request(`/api/memories/${aliceMemory.id}/hide`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(hideRes.status).toBe(200);
      expect(await hideRes.json()).toEqual({
        memory: {
          id: aliceMemory.id,
          author: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
          caption: "From Alice",
          imageUrl: aliceMemory.imageUrl,
          visibility: { status: "hidden", hiddenAt: "2026-05-01T09:06:00.000Z" },
          createdAt: "2026-05-01T09:02:00.000Z",
          updatedAt: "2026-05-01T09:02:00.000Z",
        },
      });

      // Hiding again later is idempotent and preserves original hiddenAt
      clock.set(mustTimestamp("2026-05-01T09:08:00.000Z"));
      const hideAgainRes = await app.request(`/api/memories/${aliceMemory.id}/hide`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(hideAgainRes.status).toBe(200);
      expect(await hideAgainRes.json()).toMatchObject({
        memory: {
          id: aliceMemory.id,
          visibility: { status: "hidden", hiddenAt: "2026-05-01T09:06:00.000Z" },
        },
      });

      // Main Gallery for both Bob and accepted friends no longer shows Alice's Memory
      const bobMainAfterHide = await app.request("/api/galleries/me", {
        headers: { cookie: bob.cookie },
      });
      expect(bobMainAfterHide.status).toBe(200);
      expect(await bobMainAfterHide.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: [
          {
            id: charlieMemory.id,
            author: { id: charlie.id, handle: "charlie_03", displayName: "Charlie Cruz" },
            caption: "From Charlie",
            imageUrl: charlieMemory.imageUrl,
            createdAt: "2026-05-01T09:04:00.000Z",
            updatedAt: "2026-05-01T09:04:00.000Z",
          },
        ],
      });

      const charlieViewingBobAfterHide = await app.request(`/api/galleries/${bob.id}`, {
        headers: { cookie: charlie.cookie },
      });
      expect(charlieViewingBobAfterHide.status).toBe(200);
      expect(await charlieViewingBobAfterHide.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: [
          {
            id: charlieMemory.id,
            author: { id: charlie.id, handle: "charlie_03", displayName: "Charlie Cruz" },
            caption: "From Charlie",
            imageUrl: charlieMemory.imageUrl,
            createdAt: "2026-05-01T09:04:00.000Z",
            updatedAt: "2026-05-01T09:04:00.000Z",
          },
        ],
      });

      // Friendship remains Accepted
      const bobFriendships = await app.request("/api/friendships", {
        headers: { cookie: bob.cookie },
      });
      expect(bobFriendships.status).toBe(200);
      const bobFriendshipsBody = await bobFriendships.json();
      if (typeof bobFriendshipsBody !== "object" || bobFriendshipsBody === null) {
        throw new Error("Expected friendships response object");
      }
      const acceptedList: unknown = Reflect.get(bobFriendshipsBody, "accepted");
      expect(Array.isArray(acceptedList)).toBe(true);
      if (!Array.isArray(acceptedList)) {
        throw new Error("Expected accepted array");
      }
      expect(
        acceptedList.some(
          (entry: unknown) =>
            typeof entry === "object" &&
            entry !== null &&
            Reflect.get(entry, "id") === aliceBobFriendshipId &&
            Reflect.get(entry, "status") === "accepted",
        ),
      ).toBe(true);

      // Author's Memory is intact and updatedAt was NOT modified by hiding
      const aliceAuthored = await app.request("/api/memories/authored", {
        headers: { cookie: alice.cookie },
      });
      expect(aliceAuthored.status).toBe(200);
      expect(await aliceAuthored.json()).toEqual({
        memories: [
          {
            id: aliceMemory.id,
            recipient: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
            caption: "From Alice",
            imageUrl: aliceMemory.imageUrl,
            createdAt: "2026-05-01T09:02:00.000Z",
            updatedAt: "2026-05-01T09:02:00.000Z",
          },
        ],
      });

      // Owner sees hidden Memory in both /api/galleries/me/hidden and /api/galleries/:ownerId/hidden
      const expectedHiddenPayload = {
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: [
          {
            id: aliceMemory.id,
            author: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
            caption: "From Alice",
            imageUrl: aliceMemory.imageUrl,
            hiddenAt: "2026-05-01T09:06:00.000Z",
            createdAt: "2026-05-01T09:02:00.000Z",
            updatedAt: "2026-05-01T09:02:00.000Z",
          },
        ],
      };
      const bobHiddenMe = await app.request("/api/galleries/me/hidden", {
        headers: { cookie: bob.cookie },
      });
      expect(bobHiddenMe.status).toBe(200);
      expect(await bobHiddenMe.json()).toEqual(expectedHiddenPayload);

      const bobHiddenById = await app.request(`/api/galleries/${bob.id}/hidden`, {
        headers: { cookie: bob.cookie },
      });
      expect(bobHiddenById.status).toBe(200);
      expect(await bobHiddenById.json()).toEqual(expectedHiddenPayload);

      // Author replacing a hidden Memory keeps it hidden until owner unhides it
      clock.set(mustTimestamp("2026-05-01T09:09:00.000Z"));
      const replacedAliceMemory = await assignMemory(app, alice, bob, {
        color: [240, 200, 60],
        caption: "Replaced while hidden",
      });
      expect(replacedAliceMemory.id).toBe(aliceMemory.id);

      const bobMainStillHiding = await app.request("/api/galleries/me", {
        headers: { cookie: bob.cookie },
      });
      expect(await bobMainStillHiding.json()).toMatchObject({
        memories: [{ id: charlieMemory.id }],
      });

      const bobHiddenAfterReplace = await app.request("/api/galleries/me/hidden", {
        headers: { cookie: bob.cookie },
      });
      expect(await bobHiddenAfterReplace.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: [
          {
            id: aliceMemory.id,
            author: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
            caption: "Replaced while hidden",
            imageUrl: replacedAliceMemory.imageUrl,
            hiddenAt: "2026-05-01T09:06:00.000Z",
            createdAt: "2026-05-01T09:02:00.000Z",
            updatedAt: "2026-05-01T09:09:00.000Z",
          },
        ],
      });

      // Bob unhides Alice's Memory -> returns visible state and restores it to main Gallery
      clock.set(mustTimestamp("2026-05-01T09:10:00.000Z"));
      const unhideRes = await app.request(`/api/memories/${aliceMemory.id}/unhide`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(unhideRes.status).toBe(200);
      expect(await unhideRes.json()).toEqual({
        memory: {
          id: aliceMemory.id,
          author: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
          caption: "Replaced while hidden",
          imageUrl: replacedAliceMemory.imageUrl,
          visibility: { status: "visible" },
          createdAt: "2026-05-01T09:02:00.000Z",
          updatedAt: "2026-05-01T09:09:00.000Z",
        },
      });

      // Unhiding an already-visible Memory is idempotent
      const unhideAgainRes = await app.request(`/api/memories/${aliceMemory.id}/unhide`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(unhideAgainRes.status).toBe(200);
      expect(await unhideAgainRes.json()).toMatchObject({
        memory: {
          id: aliceMemory.id,
          visibility: { status: "visible" },
        },
      });

      // Hidden list is now empty again, and both Bob and Charlie see Alice's Memory on Bob's Gallery
      const bobHiddenAfterUnhide = await app.request("/api/galleries/me/hidden", {
        headers: { cookie: bob.cookie },
      });
      expect(await bobHiddenAfterUnhide.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: [],
      });

      const charlieViewingBobRestored = await app.request(`/api/galleries/${bob.id}`, {
        headers: { cookie: charlie.cookie },
      });
      expect(charlieViewingBobRestored.status).toBe(200);
      expect(await charlieViewingBobRestored.json()).toEqual({
        owner: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
        memories: [
          {
            id: aliceMemory.id,
            author: { id: alice.id, handle: "alice_01", displayName: "Alice Reyes" },
            caption: "Replaced while hidden",
            imageUrl: replacedAliceMemory.imageUrl,
            createdAt: "2026-05-01T09:02:00.000Z",
            updatedAt: "2026-05-01T09:09:00.000Z",
          },
          {
            id: charlieMemory.id,
            author: { id: charlie.id, handle: "charlie_03", displayName: "Charlie Cruz" },
            caption: "From Charlie",
            imageUrl: charlieMemory.imageUrl,
            createdAt: "2026-05-01T09:04:00.000Z",
            updatedAt: "2026-05-01T09:04:00.000Z",
          },
        ],
      });
    });

    it("denies non-owners from viewing another Member's hidden Memories or toggling visibility", async () => {
      const { app } = buildHarness(testDb);
      const bob = await signupMember(app, {
        handle: "bob_02",
        email: "bob@example.com",
        displayName: "Bob Santos",
      });
      const alice = await signupMember(app, {
        handle: "alice_01",
        email: "alice@example.com",
        displayName: "Alice Reyes",
      });
      const charlie = await signupMember(app, {
        handle: "charlie_03",
        email: "charlie@example.com",
        displayName: "Charlie Cruz",
      });
      const stranger = await signupMember(app, {
        handle: "stranger_04",
        email: "stranger@example.com",
        displayName: "Stranger Lim",
      });

      await becomeAcceptedFriends(app, alice, bob);
      await becomeAcceptedFriends(app, charlie, bob);

      const aliceMemory = await assignMemory(app, alice, bob, {
        color: [180, 120, 90],
        caption: "Private check",
      });

      // Unauthenticated requests -> 401 before param validation
      expect((await app.request("/api/galleries/me/hidden")).status).toBe(401);
      expect((await app.request(`/api/galleries/${bob.id}/hidden`)).status).toBe(401);
      expect((await app.request("/api/galleries/not-a-uuid/hidden")).status).toBe(401);
      expect(
        (await app.request(`/api/memories/${aliceMemory.id}/hide`, { method: "POST" })).status,
      ).toBe(401);
      expect(
        (await app.request("/api/memories/not-a-uuid/unhide", { method: "POST" })).status,
      ).toBe(401);

      // Invalid IDs -> 400 VALIDATION_FAILED
      const badHiddenId = await app.request("/api/galleries/not-a-uuid/hidden", {
        headers: { cookie: bob.cookie },
      });
      expect(badHiddenId.status).toBe(400);
      expect(await badHiddenId.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "memberId", code: "INVALID_MEMBER_ID" }],
        },
      });

      const badHideMemoryId = await app.request("/api/memories/not-a-uuid/hide", {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(badHideMemoryId.status).toBe(400);
      expect(await badHideMemoryId.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "memoryId", code: "INVALID_MEMORY_ID" }],
        },
      });

      const badUnhideMemoryId = await app.request("/api/memories/not-a-uuid/unhide", {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(badUnhideMemoryId.status).toBe(400);
      expect(await badUnhideMemoryId.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "memoryId", code: "INVALID_MEMORY_ID" }],
        },
      });

      // Accepted friend (Alice), another accepted friend (Charlie), and stranger cannot view Bob's hidden Memories -> 403
      for (const viewer of [alice, charlie, stranger]) {
        const res = await app.request(`/api/galleries/${bob.id}/hidden`, {
          headers: { cookie: viewer.cookie },
        });
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({
          error: { code: "GALLERY_OWNER_REQUIRED" },
        });
      }

      // Author (Alice) and another accepted friend (Charlie) cannot hide Bob's Memory -> 403
      const authorHide = await app.request(`/api/memories/${aliceMemory.id}/hide`, {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      expect(authorHide.status).toBe(403);
      expect(await authorHide.json()).toMatchObject({
        error: { code: "ONLY_RECIPIENT_CAN_HIDE" },
      });

      const friendHide = await app.request(`/api/memories/${aliceMemory.id}/hide`, {
        method: "POST",
        headers: { cookie: charlie.cookie },
      });
      expect(friendHide.status).toBe(403);
      expect(await friendHide.json()).toMatchObject({
        error: { code: "ONLY_RECIPIENT_CAN_HIDE" },
      });

      // Unrelated stranger gets 404 (prevents memory UUID existence probing)
      const strangerHide = await app.request(`/api/memories/${aliceMemory.id}/hide`, {
        method: "POST",
        headers: { cookie: stranger.cookie },
      });
      expect(strangerHide.status).toBe(404);
      expect(await strangerHide.json()).toMatchObject({
        error: { code: "MEMORY_NOT_FOUND" },
      });

      // Unknown valid memory UUID -> 404
      const missingHide = await app.request(
        "/api/memories/99999999-9999-4999-8999-999999999999/hide",
        {
          method: "POST",
          headers: { cookie: bob.cookie },
        },
      );
      expect(missingHide.status).toBe(404);

      // Owner hides it, then non-owners cannot toggle or probe hidden state
      const ownerHide = await app.request(`/api/memories/${aliceMemory.id}/hide`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      expect(ownerHide.status).toBe(200);

      // Author still receives 403 consistently (does not reveal whether recipient hid it)
      const authorHideWhileHidden = await app.request(`/api/memories/${aliceMemory.id}/hide`, {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      expect(authorHideWhileHidden.status).toBe(403);
      expect(await authorHideWhileHidden.json()).toMatchObject({
        error: { code: "ONLY_RECIPIENT_CAN_HIDE" },
      });

      const authorUnhide = await app.request(`/api/memories/${aliceMemory.id}/unhide`, {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      expect(authorUnhide.status).toBe(403);
      expect(await authorUnhide.json()).toMatchObject({
        error: { code: "ONLY_RECIPIENT_CAN_UNHIDE" },
      });

      // Another accepted friend receives 404 on hidden Memories (indistinguishable from deleted)
      const friendHideWhileHidden = await app.request(`/api/memories/${aliceMemory.id}/hide`, {
        method: "POST",
        headers: { cookie: charlie.cookie },
      });
      expect(friendHideWhileHidden.status).toBe(404);
      expect(await friendHideWhileHidden.json()).toMatchObject({
        error: { code: "MEMORY_NOT_FOUND" },
      });

      const friendUnhide = await app.request(`/api/memories/${aliceMemory.id}/unhide`, {
        method: "POST",
        headers: { cookie: charlie.cookie },
      });
      expect(friendUnhide.status).toBe(404);
      expect(await friendUnhide.json()).toMatchObject({
        error: { code: "MEMORY_NOT_FOUND" },
      });

      const strangerUnhide = await app.request(`/api/memories/${aliceMemory.id}/unhide`, {
        method: "POST",
        headers: { cookie: stranger.cookie },
      });
      expect(strangerUnhide.status).toBe(404);
      expect(await strangerUnhide.json()).toMatchObject({
        error: { code: "MEMORY_NOT_FOUND" },
      });

      // Memory remains hidden on Bob's Gallery despite all unauthorized attempts
      const bobGalleryStillEmpty = await app.request("/api/galleries/me", {
        headers: { cookie: bob.cookie },
      });
      expect(await bobGalleryStillEmpty.json()).toMatchObject({
        memories: [],
      });
    });

    it("documents Gallery and visibility endpoints in GET /api/openapi.json", async () => {
      const { app } = buildHarness(testDb);
      const specRes = await app.request("/api/openapi.json");
      expect(specRes.status).toBe(200);
      expect(await specRes.json()).toMatchObject({
        paths: {
          "/api/galleries/me": { get: {} },
          "/api/galleries/me/hidden": { get: {} },
          "/api/galleries/{memberId}": { get: {} },
          "/api/galleries/{memberId}/hidden": { get: {} },
          "/api/memories/{memoryId}/hide": { post: {} },
          "/api/memories/{memoryId}/unhide": { post: {} },
        },
      });
    });
  });
});
