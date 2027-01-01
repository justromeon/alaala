import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ImageKey, ImageStore } from "../application/ports";
import { MAX_CAPTION_LENGTH } from "../domain/memory";
import { MAX_IMAGE_BYTES } from "../infrastructure/storage/image-pipeline";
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

type MemoryPayload = {
  readonly id: string;
  readonly caption: string | null;
  readonly imageUrl: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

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
  readonly imageBytes?: Uint8Array;
  readonly filename?: string;
  readonly contentType?: string;
  readonly caption?: string;
}): FormData {
  const form = new FormData();
  if (options.imageBytes !== undefined) {
    const copy = new Uint8Array(options.imageBytes.byteLength);
    copy.set(options.imageBytes);
    const file = new File([copy.buffer], options.filename ?? "memory.png", {
      type: options.contentType ?? "image/png",
    });
    form.set("image", file);
  }
  if (options.caption !== undefined) {
    form.set("caption", options.caption);
  }
  return form;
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

function buildHarness(
  testDb: TestDatabase,
  options: {
    readonly isoNow?: string;
    readonly imageStore?: ImageStore;
    readonly onUnfriendCleanup?: AppAdapters["onUnfriendCleanup"];
    readonly onUnfriendAfterCommitError?: AppAdapters["onUnfriendAfterCommitError"];
    readonly onStorageCleanupError?: AppAdapters["onStorageCleanupError"];
  } = {},
): {
  readonly app: ReturnType<typeof createApp>;
  readonly clock: FakeClock;
  readonly imageStore: InMemoryImageStore;
} {
  const clock = createFakeClock(mustTimestamp(options.isoNow ?? "2026-05-01T09:07:00.000Z"));
  const imageStore = createInMemoryImageStore();
  const app = createApp({
    db: testDb.client,
    clock,
    emailSender: createFakeEmailSender(),
    imageStore: options.imageStore ?? imageStore,
    appBaseUrl: "https://alaala.test",
    ...(options.onUnfriendCleanup !== undefined
      ? { onUnfriendCleanup: options.onUnfriendCleanup }
      : {}),
    ...(options.onUnfriendAfterCommitError !== undefined
      ? { onUnfriendAfterCommitError: options.onUnfriendAfterCommitError }
      : {}),
    ...(options.onStorageCleanupError !== undefined
      ? { onStorageCleanupError: options.onStorageCleanupError }
      : {}),
  });
  return { app, clock, imageStore };
}

describe("Memory assignment, replacement, deletion, and author management", () => {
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

  describe("PUT /api/friendships/:friendId/memory — assignment and authorization", () => {
    it("rejects unauthenticated requests, non-friends, pending/declined/cancelled requests, and self-assignment", async () => {
      const { app, imageStore } = buildHarness(testDb);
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
      const png = await makePngBytes(120, 180, 220);

      // Unauthenticated -> 401
      const unauthRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        body: buildMemoryFormData({ imageBytes: png, caption: "Hello" }),
      });
      expect(unauthRes.status).toBe(401);

      // Non-friend -> 403 (even with invalid caption or oversized image, auth fails first)
      const nonFriendRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: png, caption: "Not friends yet" }),
      });
      expect(nonFriendRes.status).toBe(403);
      expect(await nonFriendRes.json()).toMatchObject({
        error: { code: "NOT_ACCEPTED_FRIEND" },
      });

      const nonFriendInvalidPayloadRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({
          imageBytes: new Uint8Array(MAX_IMAGE_BYTES + 1),
          caption: "x".repeat(MAX_CAPTION_LENGTH + 1),
        }),
      });
      expect(nonFriendInvalidPayloadRes.status).toBe(403);
      expect(await nonFriendInvalidPayloadRes.json()).toMatchObject({
        error: { code: "NOT_ACCEPTED_FRIEND" },
      });

      // Self-assignment -> 403
      const selfRes = await app.request(`/api/friendships/${alice.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: png }),
      });
      expect(selfRes.status).toBe(403);

      // Pending request -> 403 for both requester and recipient
      const pendingReqRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: bob.handle }),
      });
      expect(pendingReqRes.status).toBe(201);

      const pendingFromAlice = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: png }),
      });
      expect(pendingFromAlice.status).toBe(403);

      const pendingFromBob = await app.request(`/api/friendships/${alice.id}/memory`, {
        method: "PUT",
        headers: { cookie: bob.cookie },
        body: buildMemoryFormData({ imageBytes: png }),
      });
      expect(pendingFromBob.status).toBe(403);

      // Declined request -> 403
      const friendshipId = extractFriendshipId(await pendingReqRes.json());
      await app.request(`/api/friendships/${friendshipId}/decline`, {
        method: "POST",
        headers: { cookie: bob.cookie },
      });
      const declinedRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: png }),
      });
      expect(declinedRes.status).toBe(403);

      // Cancelled request -> 403
      const cancelReqRes = await app.request("/api/friendships/requests", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ handle: charlie.handle }),
      });
      const cancelId = extractFriendshipId(await cancelReqRes.json());
      await app.request(`/api/friendships/${cancelId}/cancel`, {
        method: "POST",
        headers: { cookie: alice.cookie },
      });
      const cancelledRes = await app.request(`/api/friendships/${charlie.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: png }),
      });
      expect(cancelledRes.status).toBe(403);

      // None of the unauthorized attempts uploaded objects to ImageStore
      expect(imageStore.keys()).toEqual([]);
    });

    it("validates friendId, multipart content-type, image presence/size, caption bounds, and keeps A->B and B->A independent", async () => {
      const { app, imageStore } = buildHarness(testDb);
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
      await becomeAcceptedFriends(app, alice, bob);

      const alicePng = await makePngBytes(200, 100, 80);
      const bobPng = await makePngBytes(60, 140, 210);

      // Invalid friendId UUID -> 400
      const badFriendIdRes = await app.request("/api/friendships/not-a-uuid/memory", {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: alicePng }),
      });
      expect(badFriendIdRes.status).toBe(400);
      expect(await badFriendIdRes.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "friendId", code: "INVALID_MEMBER_ID" }],
        },
      });

      // Non-multipart request -> 400
      const jsonRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: alice.cookie },
        body: JSON.stringify({ caption: "Wrong content type" }),
      });
      expect(jsonRes.status).toBe(400);
      expect(await jsonRes.json()).toMatchObject({
        error: { code: "INVALID_MULTIPART" },
      });

      // Missing image field -> 400
      const missingImageRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ caption: "Missing image" }),
      });
      expect(missingImageRes.status).toBe(400);
      expect(await missingImageRes.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "image", code: "REQUIRED" }],
        },
      });

      // Oversized image (> 5 MiB) -> 413
      const oversizedRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({
          imageBytes: new Uint8Array(MAX_IMAGE_BYTES + 1),
          caption: "Too large",
        }),
      });
      expect(oversizedRes.status).toBe(413);
      expect(await oversizedRes.json()).toMatchObject({
        error: { code: "IMAGE_TOO_LARGE" },
      });

      // Invalid caption (> 200 chars) -> 400 without uploading to ImageStore
      const longCaptionRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({
          imageBytes: alicePng,
          caption: "x".repeat(MAX_CAPTION_LENGTH + 1),
        }),
      });
      expect(longCaptionRes.status).toBe(400);
      expect(await longCaptionRes.json()).toEqual({
        error: {
          code: "VALIDATION_FAILED",
          fields: [{ field: "caption", code: "TOO_LONG" }],
        },
      });

      // Invalid image bytes (plain text pretending to be PNG) -> 400
      const badImageRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({
          imageBytes: new TextEncoder().encode("<html>not an image</html>"),
          caption: "Sneaky HTML",
        }),
      });
      expect(badImageRes.status).toBe(400);
      expect(await badImageRes.json()).toMatchObject({
        error: { code: "INVALID_IMAGE" },
      });
      expect(imageStore.keys()).toEqual([]);

      // Alice assigns Memory to Bob with trimmed caption
      const aliceToBobRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({
          imageBytes: alicePng,
          caption: "  First roadtrip to Tagaytay  ",
        }),
      });
      expect(aliceToBobRes.status).toBe(201);
      expect(await aliceToBobRes.json()).toMatchObject({
        memory: {
          recipient: {
            id: bob.id,
            handle: "bob_02",
            displayName: "Bob Santos",
          },
          caption: "First roadtrip to Tagaytay",
          createdAt: "2026-05-01T09:07:00.000Z",
          updatedAt: "2026-05-01T09:07:00.000Z",
        },
      });

      // Bob assigns completely independent Memory to Alice without a caption
      const bobToAliceRes = await app.request(`/api/friendships/${alice.id}/memory`, {
        method: "PUT",
        headers: { cookie: bob.cookie },
        body: buildMemoryFormData({
          imageBytes: bobPng,
          caption: "   ",
        }),
      });
      expect(bobToAliceRes.status).toBe(201);
      expect(await bobToAliceRes.json()).toMatchObject({
        memory: {
          recipient: {
            id: alice.id,
            handle: "alice_01",
            displayName: "Alice Reyes",
          },
          caption: null,
        },
      });

      // Both versioned object keys exist independently in ImageStore
      const storedKeys = imageStore.keys();
      expect(storedKeys).toHaveLength(2);
      expect(storedKeys.some((key) => key.startsWith(`memories/${alice.id}/${bob.id}/`))).toBe(
        true,
      );
      expect(storedKeys.some((key) => key.startsWith(`memories/${bob.id}/${alice.id}/`))).toBe(
        true,
      );
    });
  });

  describe("PUT /api/friendships/:friendId/memory — replacement and failure safety", () => {
    it("swaps to a new versioned key, preserves id/createdAt, deletes the superseded key, and preserves existing Memory on failed replacement", async () => {
      const backingStore = createInMemoryImageStore();
      let failUpload = false;
      const failDeleteKeys = new Set<ImageKey>();
      const cleanupErrors: unknown[] = [];

      const controlledStore: ImageStore = {
        putMemoryImage(input) {
          if (failUpload) {
            return Promise.resolve(
              err({ kind: "STORAGE_UNAVAILABLE", message: "Simulated S3 outage" }),
            );
          }
          return backingStore.putMemoryImage(input);
        },
        deleteObject(key) {
          if (failDeleteKeys.has(key)) {
            return Promise.resolve(
              err({ kind: "STORAGE_UNAVAILABLE", message: "Simulated S3 delete failure" }),
            );
          }
          return backingStore.deleteObject(key);
        },
        presignGetUrl(key, now) {
          return backingStore.presignGetUrl(key, now);
        },
      };

      const { app, clock } = buildHarness(testDb, {
        isoNow: "2026-05-01T09:05:00.000Z",
        imageStore: controlledStore,
        onStorageCleanupError: (error) => {
          cleanupErrors.push(error);
        },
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
      await becomeAcceptedFriends(app, alice, bob);

      const png1 = await makePngBytes(200, 80, 60);
      const png2 = await makePngBytes(60, 200, 120);
      const png3 = await makePngBytes(80, 80, 220);

      // Initial assignment -> 201
      const firstRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: png1, caption: "Original memory" }),
      });
      expect(firstRes.status).toBe(201);
      const firstMemory = extractMemoryPayload(await firstRes.json());
      const firstKey = backingStore.keys()[0];
      expect(firstKey).toBeDefined();
      if (firstKey === undefined) throw new Error("Expected first stored key");

      // Failed replacement due to invalid image keeps existing Memory & object intact
      clock.advanceMs(60_000);
      const invalidReplaceRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({
          imageBytes: new TextEncoder().encode("corrupt"),
          caption: "Should not overwrite",
        }),
      });
      expect(invalidReplaceRes.status).toBe(400);
      expect(backingStore.keys()).toEqual([firstKey]);

      // Failed replacement due to S3 upload outage keeps existing Memory & object intact
      failUpload = true;
      const outageRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: png2, caption: "During outage" }),
      });
      expect(outageRes.status).toBe(503);
      failUpload = false;
      expect(backingStore.keys()).toEqual([firstKey]);

      // Verify existing Memory is completely unchanged in authored list
      const authoredBeforeReplace = await app.request("/api/memories/authored", {
        headers: { cookie: alice.cookie },
      });
      expect(authoredBeforeReplace.status).toBe(200);
      expect(await authoredBeforeReplace.json()).toEqual({
        memories: [
          {
            id: firstMemory.id,
            recipient: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
            caption: "Original memory",
            imageUrl: firstMemory.imageUrl,
            createdAt: "2026-05-01T09:05:00.000Z",
            updatedAt: "2026-05-01T09:05:00.000Z",
          },
        ],
      });

      // Valid replacement -> 200, new versioned key, superseded key deleted, id & createdAt preserved
      clock.advanceMs(120_000);
      const secondRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: png2, caption: "Updated memory" }),
      });
      expect(secondRes.status).toBe(200);
      const secondMemory = extractMemoryPayload(await secondRes.json());

      expect(secondMemory.id).toBe(firstMemory.id);
      expect(secondMemory.createdAt).toBe(firstMemory.createdAt);
      expect(secondMemory.updatedAt).toBe("2026-05-01T09:08:00.000Z");
      expect(secondMemory.caption).toBe("Updated memory");
      expect(secondMemory.imageUrl).not.toBe(firstMemory.imageUrl);

      expect(backingStore.hasObject(firstKey)).toBe(false);
      expect(backingStore.keys()).toHaveLength(1);
      const secondKey = backingStore.keys()[0];
      expect(secondKey).toBeDefined();
      expect(secondKey).not.toBe(firstKey);
      if (secondKey === undefined) throw new Error("Expected second stored key");

      // Best-effort delete failure on superseded key still commits replacement and reports error
      failDeleteKeys.add(secondKey);
      clock.advanceMs(60_000);
      const thirdRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: png3 }),
      });
      expect(thirdRes.status).toBe(200);
      const thirdMemory = extractMemoryPayload(await thirdRes.json());
      expect(thirdMemory.id).toBe(firstMemory.id);
      expect(thirdMemory.caption).toBeNull();
      expect(cleanupErrors).toHaveLength(1);
    });

    it("cleans up newly uploaded object if friendship is unfriended concurrently before DB commit", async () => {
      const backingStore = createInMemoryImageStore();
      let unfriendDuringUpload: (() => Promise<void>) | undefined;

      const racingStore: ImageStore = {
        async putMemoryImage(input) {
          const uploaded = await backingStore.putMemoryImage(input);
          if (unfriendDuringUpload !== undefined) {
            const trigger = unfriendDuringUpload;
            unfriendDuringUpload = undefined;
            await trigger();
          }
          return uploaded;
        },
        deleteObject(key) {
          return backingStore.deleteObject(key);
        },
        presignGetUrl(key, now) {
          return backingStore.presignGetUrl(key, now);
        },
      };

      const { app } = buildHarness(testDb, { imageStore: racingStore });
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
      const friendshipId = await becomeAcceptedFriends(app, alice, bob);

      unfriendDuringUpload = async () => {
        const res = await app.request(`/api/friendships/${friendshipId}`, {
          method: "DELETE",
          headers: { cookie: bob.cookie },
        });
        expect(res.status).toBe(200);
      };

      const res = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: await makePngBytes(10, 20, 30) }),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: "NOT_ACCEPTED_FRIEND" } });

      // Orphan object uploaded before commit was best-effort deleted
      expect(backingStore.keys()).toEqual([]);
    });
  });

  describe("GET /api/memories/authored and DELETE /api/friendships/:friendId/memory", () => {
    it("lists authored Memories with stable 15-minute bucketed presigned URLs and deletes both record and stored object", async () => {
      const { app, clock, imageStore } = buildHarness(testDb, {
        isoNow: "2026-05-01T09:02:00.000Z",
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
      const charlie = await signupMember(app, {
        handle: "charlie_03",
        email: "charlie@example.com",
        displayName: "Charlie Cruz",
      });

      await becomeAcceptedFriends(app, alice, bob);
      await becomeAcceptedFriends(app, alice, charlie);

      // Unauthenticated list & delete -> 401
      expect((await app.request("/api/memories/authored")).status).toBe(401);
      expect(
        (await app.request(`/api/friendships/${bob.id}/memory`, { method: "DELETE" })).status,
      ).toBe(401);

      // Alice assigns Memory to Bob at 09:02
      const aliceBobRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({
          imageBytes: await makePngBytes(100, 120, 140),
          caption: "For Bob",
        }),
      });
      expect(aliceBobRes.status).toBe(201);
      const aliceBobMemory = extractMemoryPayload(await aliceBobRes.json());

      // Alice assigns Memory to Charlie at 09:05
      clock.set(mustTimestamp("2026-05-01T09:05:00.000Z"));
      const aliceCharlieRes = await app.request(`/api/friendships/${charlie.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({
          imageBytes: await makePngBytes(200, 150, 90),
          caption: "For Charlie",
        }),
      });
      expect(aliceCharlieRes.status).toBe(201);
      const aliceCharlieMemory = extractMemoryPayload(await aliceCharlieRes.json());

      // Bob assigns Memory to Alice (should NOT appear in Alice's authored list)
      const bobAliceRes = await app.request(`/api/friendships/${alice.id}/memory`, {
        method: "PUT",
        headers: { cookie: bob.cookie },
        body: buildMemoryFormData({
          imageBytes: await makePngBytes(40, 180, 100),
          caption: "From Bob to Alice",
        }),
      });
      expect(bobAliceRes.status).toBe(201);

      // Within the same 15-minute bucket (09:00..09:14), presigned URLs are identical
      clock.set(mustTimestamp("2026-05-01T09:14:59.000Z"));
      const listInBucket1 = await app.request("/api/memories/authored", {
        headers: { cookie: alice.cookie },
      });
      expect(listInBucket1.status).toBe(200);
      expect(await listInBucket1.json()).toEqual({
        memories: [
          {
            id: aliceCharlieMemory.id,
            recipient: { id: charlie.id, handle: "charlie_03", displayName: "Charlie Cruz" },
            caption: "For Charlie",
            imageUrl: aliceCharlieMemory.imageUrl,
            createdAt: "2026-05-01T09:05:00.000Z",
            updatedAt: "2026-05-01T09:05:00.000Z",
          },
          {
            id: aliceBobMemory.id,
            recipient: { id: bob.id, handle: "bob_02", displayName: "Bob Santos" },
            caption: "For Bob",
            imageUrl: aliceBobMemory.imageUrl,
            createdAt: "2026-05-01T09:02:00.000Z",
            updatedAt: "2026-05-01T09:02:00.000Z",
          },
        ],
      });

      // Crossing into the next 15-minute bucket (09:15) rotates the presigned URLs
      clock.set(mustTimestamp("2026-05-01T09:15:00.000Z"));
      const listInBucket2 = await app.request("/api/memories/authored", {
        headers: { cookie: alice.cookie },
      });
      expect(listInBucket2.status).toBe(200);
      const bucket2Body = await listInBucket2.json();
      expect(
        typeof bucket2Body === "object" && bucket2Body !== null && "memories" in bucket2Body,
      ).toBe(true);
      const bucket2Memories: unknown =
        typeof bucket2Body === "object" && bucket2Body !== null
          ? Reflect.get(bucket2Body, "memories")
          : undefined;
      expect(Array.isArray(bucket2Memories)).toBe(true);
      if (!Array.isArray(bucket2Memories)) {
        throw new Error("Expected memories array");
      }
      const bucket2Urls = bucket2Memories.map((entry: unknown) => {
        if (typeof entry !== "object" || entry === null) {
          throw new Error("Expected memory entry object");
        }
        const url: unknown = Reflect.get(entry, "imageUrl");
        if (typeof url !== "string") {
          throw new Error("Expected string imageUrl");
        }
        return url;
      });
      expect(bucket2Urls).toHaveLength(2);
      expect(bucket2Urls[0]).toContain("2026-05-01T09%3A15%3A00.000Z");
      expect(bucket2Urls[1]).toContain("2026-05-01T09%3A15%3A00.000Z");
      expect(bucket2Urls[0]).not.toBe(aliceCharlieMemory.imageUrl);
      expect(bucket2Urls[1]).not.toBe(aliceBobMemory.imageUrl);

      // Invalid friendId on DELETE -> 400
      const badDeleteRes = await app.request("/api/friendships/not-a-uuid/memory", {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(badDeleteRes.status).toBe(400);

      // Delete Alice->Bob Memory -> removes DB row and Alice->Bob stored object, leaves Bob->Alice & Alice->Charlie intact
      const aliceBobKey = imageStore
        .keys()
        .find((k) => k.startsWith(`memories/${alice.id}/${bob.id}/`));
      const bobAliceKey = imageStore
        .keys()
        .find((k) => k.startsWith(`memories/${bob.id}/${alice.id}/`));
      expect(aliceBobKey).toBeDefined();
      expect(bobAliceKey).toBeDefined();
      if (aliceBobKey === undefined || bobAliceKey === undefined) {
        throw new Error("Expected both Alice->Bob and Bob->Alice keys");
      }

      const deleteRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(deleteRes.status).toBe(200);
      expect(await deleteRes.json()).toEqual({
        deleted: true,
        memoryId: aliceBobMemory.id,
        recipientId: bob.id,
      });

      expect(imageStore.hasObject(aliceBobKey)).toBe(false);
      expect(imageStore.hasObject(bobAliceKey)).toBe(true);

      // Deleting again -> 404
      const secondDeleteRes = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(secondDeleteRes.status).toBe(404);
      expect(await secondDeleteRes.json()).toMatchObject({
        error: { code: "MEMORY_NOT_FOUND" },
      });

      // Alice's authored list now contains only Charlie's Memory; Bob's still contains Alice's Memory
      const aliceAfterDelete = await app.request("/api/memories/authored", {
        headers: { cookie: alice.cookie },
      });
      expect(await aliceAfterDelete.json()).toMatchObject({
        memories: [{ id: aliceCharlieMemory.id }],
      });

      const bobAfterDelete = await app.request("/api/memories/authored", {
        headers: { cookie: bob.cookie },
      });
      expect(await bobAfterDelete.json()).toMatchObject({
        memories: [{ recipient: { id: alice.id }, caption: "From Bob to Alice" }],
      });
    });
  });

  describe("Unfriend cleanup of directed Memories and stored objects", () => {
    it("atomically deletes both directed Memories on unfriend, cleans up both stored objects, preserves unrelated Memories, and rolls back on transactional failure", async () => {
      let shouldFailDownstreamHook = true;
      const { app, imageStore } = buildHarness(testDb, {
        onUnfriendCleanup: [
          () => {
            if (shouldFailDownstreamHook) {
              return Promise.reject(new Error("Simulated downstream unfriend hook failure"));
            }
            return Promise.resolve(undefined);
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
      const charlie = await signupMember(app, {
        handle: "charlie_03",
        email: "charlie@example.com",
        displayName: "Charlie Cruz",
      });

      const aliceBobFriendshipId = await becomeAcceptedFriends(app, alice, bob);
      await becomeAcceptedFriends(app, alice, charlie);

      // Set A->B, B->A, and unrelated A->C Memories
      expect(
        (
          await app.request(`/api/friendships/${bob.id}/memory`, {
            method: "PUT",
            headers: { cookie: alice.cookie },
            body: buildMemoryFormData({
              imageBytes: await makePngBytes(210, 90, 90),
              caption: "Alice for Bob",
            }),
          })
        ).status,
      ).toBe(201);

      expect(
        (
          await app.request(`/api/friendships/${alice.id}/memory`, {
            method: "PUT",
            headers: { cookie: bob.cookie },
            body: buildMemoryFormData({
              imageBytes: await makePngBytes(90, 210, 90),
              caption: "Bob for Alice",
            }),
          })
        ).status,
      ).toBe(201);

      expect(
        (
          await app.request(`/api/friendships/${charlie.id}/memory`, {
            method: "PUT",
            headers: { cookie: alice.cookie },
            body: buildMemoryFormData({
              imageBytes: await makePngBytes(90, 90, 210),
              caption: "Alice for Charlie",
            }),
          })
        ).status,
      ).toBe(201);

      const aliceBobKey = imageStore
        .keys()
        .find((k) => k.startsWith(`memories/${alice.id}/${bob.id}/`));
      const bobAliceKey = imageStore
        .keys()
        .find((k) => k.startsWith(`memories/${bob.id}/${alice.id}/`));
      const aliceCharlieKey = imageStore
        .keys()
        .find((k) => k.startsWith(`memories/${alice.id}/${charlie.id}/`));
      expect(aliceBobKey).toBeDefined();
      expect(bobAliceKey).toBeDefined();
      expect(aliceCharlieKey).toBeDefined();
      if (aliceBobKey === undefined || bobAliceKey === undefined || aliceCharlieKey === undefined) {
        throw new Error("Expected all three memory object keys");
      }

      // When a downstream hook fails inside the same transaction, both Memories and stored objects survive rollback
      const failedUnfriend = await app.request(`/api/friendships/${aliceBobFriendshipId}`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(failedUnfriend.status).toBe(500);
      expect(imageStore.hasObject(aliceBobKey)).toBe(true);
      expect(imageStore.hasObject(bobAliceKey)).toBe(true);
      expect(
        await (
          await app.request("/api/memories/authored", { headers: { cookie: bob.cookie } })
        ).json(),
      ).toMatchObject({
        memories: [{ recipient: { id: alice.id }, caption: "Bob for Alice" }],
      });

      // When unfriend succeeds, both directed Memories and both stored objects are removed while A->C stays intact
      shouldFailDownstreamHook = false;
      const unfriendRes = await app.request(`/api/friendships/${aliceBobFriendshipId}`, {
        method: "DELETE",
        headers: { cookie: bob.cookie },
      });
      expect(unfriendRes.status).toBe(200);

      expect(imageStore.hasObject(aliceBobKey)).toBe(false);
      expect(imageStore.hasObject(bobAliceKey)).toBe(false);
      expect(imageStore.hasObject(aliceCharlieKey)).toBe(true);

      expect(
        await (
          await app.request("/api/memories/authored", { headers: { cookie: alice.cookie } })
        ).json(),
      ).toMatchObject({
        memories: [{ recipient: { id: charlie.id }, caption: "Alice for Charlie" }],
      });

      expect(
        await (
          await app.request("/api/memories/authored", { headers: { cookie: bob.cookie } })
        ).json(),
      ).toEqual({
        memories: [],
      });

      // Subsequent Memory assignment after unfriending is rejected with 403
      const postUnfriendPut = await app.request(`/api/friendships/${bob.id}/memory`, {
        method: "PUT",
        headers: { cookie: alice.cookie },
        body: buildMemoryFormData({ imageBytes: await makePngBytes(120, 120, 120) }),
      });
      expect(postUnfriendPut.status).toBe(403);
    });

    it("reports best-effort object deletion errors on unfriend without failing the committed unfriend", async () => {
      const backingStore = createInMemoryImageStore();
      const afterCommitErrors: unknown[] = [];

      const failingDeleteStore: ImageStore = {
        putMemoryImage(input) {
          return backingStore.putMemoryImage(input);
        },
        deleteObject() {
          return Promise.resolve(
            err({ kind: "STORAGE_UNAVAILABLE", message: "Simulated S3 delete failure" }),
          );
        },
        presignGetUrl(key, now) {
          return backingStore.presignGetUrl(key, now);
        },
      };

      const { app } = buildHarness(testDb, {
        imageStore: failingDeleteStore,
        onUnfriendAfterCommitError: (error) => {
          afterCommitErrors.push(error);
        },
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
      const friendshipId = await becomeAcceptedFriends(app, alice, bob);

      expect(
        (
          await app.request(`/api/friendships/${bob.id}/memory`, {
            method: "PUT",
            headers: { cookie: alice.cookie },
            body: buildMemoryFormData({ imageBytes: await makePngBytes(50, 100, 150) }),
          })
        ).status,
      ).toBe(201);

      const unfriendRes = await app.request(`/api/friendships/${friendshipId}`, {
        method: "DELETE",
        headers: { cookie: alice.cookie },
      });
      expect(unfriendRes.status).toBe(200);
      expect(afterCommitErrors).toHaveLength(1);
      expect(afterCommitErrors[0]).toBeInstanceOf(AggregateError);

      expect(
        await (
          await app.request("/api/memories/authored", { headers: { cookie: alice.cookie } })
        ).json(),
      ).toEqual({
        memories: [],
      });
    });
  });

  describe("OpenAPI documentation", () => {
    it("documents all Memory endpoints in GET /api/openapi.json", async () => {
      const { app } = buildHarness(testDb);
      const response = await app.request("/api/openapi.json");
      expect(response.status).toBe(200);

      const spec = await response.json();
      expect(spec).toMatchObject({
        paths: {
          "/api/friendships/{friendId}/memory": { put: {}, delete: {} },
          "/api/memories/authored": { get: {} },
        },
      });
    });
  });
});
