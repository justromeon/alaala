import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createImageKey, type ImageKey } from "./image-key";
import { createUtcTimestamp, type UtcTimestamp } from "../shared/time";
import {
  acceptFriendship,
  cancelFriendship,
  createPendingFriendship,
  declineFriendship,
  generateFriendshipId,
  type FriendshipId,
} from "./friendship";
import { createMemberId, type MemberId } from "./member";
import {
  authorizeMemoryAssignment,
  createCaption,
  createHiddenMemoryState,
  createMemory,
  createMemoryId,
  createVisibleMemoryState,
  generateMemoryId,
  MAX_CAPTION_LENGTH,
  parseOptionalCaption,
  replaceMemory,
  type Caption,
  type MemoryId,
} from "./memory";

function mustMemberId(raw: string): MemberId {
  const result = createMemberId(raw);
  if (!result.ok) {
    throw new Error(`Invalid test MemberId: ${raw}`);
  }
  return result.value;
}

function mustTimestamp(raw: string): UtcTimestamp {
  const result = createUtcTimestamp(raw);
  if (!result.ok) {
    throw new Error(`Invalid test UtcTimestamp: ${raw}`);
  }
  return result.value;
}

function mustImageKey(raw: string): ImageKey {
  const result = createImageKey(raw);
  if (!result.ok) {
    throw new Error(`Invalid test ImageKey: ${raw}`);
  }
  return result.value;
}

function mustCaption(raw: string): Caption {
  const result = createCaption(raw);
  if (!result.ok) {
    throw new Error(`Invalid test Caption: ${raw}`);
  }
  return result.value;
}

const ALICE_ID = mustMemberId("11111111-1111-4111-8111-111111111111");
const BOB_ID = mustMemberId("22222222-2222-4222-8222-222222222222");
const CHARLIE_ID = mustMemberId("33333333-3333-4333-8333-333333333333");
const T1 = mustTimestamp("2026-05-01T09:00:00.000Z");
const T2 = mustTimestamp("2026-05-01T10:00:00.000Z");
const T3 = mustTimestamp("2026-05-02T12:00:00.000Z");

describe("MemoryId", () => {
  it("validates and normalizes UUID MemoryIds and keeps them nominally distinct", () => {
    const id = generateMemoryId();
    expect(createMemoryId(id)).toEqual({ ok: true, value: id });
    expect(createMemoryId(id.toUpperCase())).toEqual({ ok: true, value: id });
    expect(createMemoryId("not-a-uuid")).toEqual({ ok: false, error: "INVALID_MEMORY_ID" });

    expectTypeOf<string>().not.toExtend<MemoryId>();
    expectTypeOf<MemoryId>().not.toEqualTypeOf<MemberId>();
    expectTypeOf<MemoryId>().not.toEqualTypeOf<FriendshipId>();
  });
});

describe("Caption and parseOptionalCaption", () => {
  it("trims whitespace, normalizes CRLF to LF, enforces 1..200 chars, and rejects control characters", () => {
    expect(createCaption("  Roadtrip to Baguio!  ")).toEqual({
      ok: true,
      value: "Roadtrip to Baguio!",
    });
    expect(createCaption("Line 1\r\nLine 2")).toEqual({
      ok: true,
      value: "Line 1\nLine 2",
    });
    expect(createCaption("a".repeat(MAX_CAPTION_LENGTH))).toEqual({
      ok: true,
      value: "a".repeat(MAX_CAPTION_LENGTH),
    });

    expect(createCaption("")).toEqual({ ok: false, error: "EMPTY" });
    expect(createCaption("   \n  ")).toEqual({ ok: false, error: "EMPTY" });
    expect(createCaption("a".repeat(MAX_CAPTION_LENGTH + 1))).toEqual({
      ok: false,
      error: "TOO_LONG",
    });
    expect(createCaption("hello\u0000world")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });
    expect(createCaption("hello\rworld")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });
    expect(createCaption("hello\u2028world")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });

    expectTypeOf<string>().not.toExtend<Caption>();
  });

  it("treats undefined or blank optional captions as absent while still rejecting invalid chars or >200 chars", () => {
    expect(parseOptionalCaption(undefined)).toEqual({ ok: true, value: undefined });
    expect(parseOptionalCaption("")).toEqual({ ok: true, value: undefined });
    expect(parseOptionalCaption("  \t \r\n  ")).toEqual({ ok: true, value: undefined });
    expect(parseOptionalCaption("  Sunset over Manila Bay  ")).toEqual({
      ok: true,
      value: "Sunset over Manila Bay",
    });
    expect(parseOptionalCaption("a".repeat(MAX_CAPTION_LENGTH + 1))).toEqual({
      ok: false,
      error: "TOO_LONG",
    });
    expect(parseOptionalCaption("   \u0007   ")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });
  });

  it("canonicalizes arbitrary valid captions idempotently and enforces the 200-char boundary", async () => {
    const safeCharArb = fc.constantFrom("a", "Z", "0", " ", "!", "-", "\n");
    const validBodyArb = fc
      .array(safeCharArb, { minLength: 1, maxLength: MAX_CAPTION_LENGTH })
      .map((chars) => chars.join(""))
      .filter((s) => s.trim().length >= 1 && s.trim().length <= MAX_CAPTION_LENGTH);
    const padArb = fc.constantFrom("", " ", "  ", "\t", "\n", "\r\n");

    await fc.assert(
      fc.property(padArb, validBodyArb, padArb, (lead, body, trail) => {
        const result = createCaption(`${lead}${body}${trail}`);
        expect(result.ok).toBe(true);
        if (!result.ok) return;

        expect(result.value.length).toBeGreaterThanOrEqual(1);
        expect(result.value.length).toBeLessThanOrEqual(MAX_CAPTION_LENGTH);
        expect(createCaption(result.value)).toEqual(result);
        expect(parseOptionalCaption(result.value)).toEqual(result);
      }),
    );
  });
});

describe("authorizeMemoryAssignment", () => {
  it("allows only an Accepted Friendship between the directed author and recipient", () => {
    const pendingRes = createPendingFriendship({
      id: generateFriendshipId(),
      requesterId: ALICE_ID,
      addresseeId: BOB_ID,
      now: T1,
    });
    if (!pendingRes.ok) throw new Error("Expected pending friendship");
    const pending = pendingRes.value;

    const acceptedRes = acceptFriendship(pending, BOB_ID, T2);
    if (!acceptedRes.ok) throw new Error("Expected accepted friendship");
    const accepted = acceptedRes.value;

    const declinedRes = declineFriendship(pending, BOB_ID, T2);
    if (!declinedRes.ok) throw new Error("Expected declined friendship");

    const cancelledRes = cancelFriendship(pending, ALICE_ID, T2);
    if (!cancelledRes.ok) throw new Error("Expected cancelled friendship");

    expect(authorizeMemoryAssignment(accepted, ALICE_ID, BOB_ID)).toEqual({
      ok: true,
      value: { friendship: accepted, authorId: ALICE_ID, recipientId: BOB_ID },
    });
    expect(authorizeMemoryAssignment(accepted, BOB_ID, ALICE_ID)).toEqual({
      ok: true,
      value: { friendship: accepted, authorId: BOB_ID, recipientId: ALICE_ID },
    });

    expect(authorizeMemoryAssignment(undefined, ALICE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
    expect(authorizeMemoryAssignment(pending, ALICE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
    expect(authorizeMemoryAssignment(declinedRes.value, ALICE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
    expect(authorizeMemoryAssignment(cancelledRes.value, ALICE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
    expect(authorizeMemoryAssignment(accepted, ALICE_ID, CHARLIE_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
    expect(authorizeMemoryAssignment(accepted, ALICE_ID, ALICE_ID)).toEqual({
      ok: false,
      error: "SELF_MEMORY_NOT_ALLOWED",
    });
  });
});

describe("createMemory and replaceMemory", () => {
  it("creates a visible Memory from an AuthorizedMemoryAssignment", () => {
    const id = generateMemoryId();
    const key1 = mustImageKey(`memories/${ALICE_ID}/${BOB_ID}/img-1.webp`);
    const caption = mustCaption("Coffee after finals");
    const pendingRes = createPendingFriendship({
      id: generateFriendshipId(),
      requesterId: ALICE_ID,
      addresseeId: BOB_ID,
      now: T1,
    });
    if (!pendingRes.ok) throw new Error("Expected pending friendship");
    const acceptedRes = acceptFriendship(pendingRes.value, BOB_ID, T1);
    if (!acceptedRes.ok) throw new Error("Expected accepted friendship");
    const assignmentRes = authorizeMemoryAssignment(acceptedRes.value, ALICE_ID, BOB_ID);
    if (!assignmentRes.ok) throw new Error("Expected authorized memory assignment");

    const created = createMemory({
      id,
      assignment: assignmentRes.value,
      imageKey: key1,
      caption,
      now: T1,
    });
    expect(created).toEqual({
      id,
      authorId: ALICE_ID,
      recipientId: BOB_ID,
      imageKey: key1,
      caption,
      visibility: createVisibleMemoryState(),
      createdAt: T1,
      updatedAt: T1,
    });
  });

  it("replaces imageKey, caption, and updatedAt while preserving id, participants, createdAt, and visibility", () => {
    const id = generateMemoryId();
    const key1 = mustImageKey(`memories/${ALICE_ID}/${BOB_ID}/img-1.webp`);
    const key2 = mustImageKey(`memories/${ALICE_ID}/${BOB_ID}/img-2.webp`);

    const hiddenMemory = {
      id,
      authorId: ALICE_ID,
      recipientId: BOB_ID,
      imageKey: key1,
      caption: mustCaption("Original caption"),
      visibility: createHiddenMemoryState(T2),
      createdAt: T1,
      updatedAt: T1,
    };

    const replaced = replaceMemory(hiddenMemory, {
      imageKey: key2,
      caption: undefined,
      now: T3,
    });

    expect(replaced).toEqual({
      memory: {
        id,
        authorId: ALICE_ID,
        recipientId: BOB_ID,
        imageKey: key2,
        caption: undefined,
        visibility: { status: "hidden", hiddenAt: T2 },
        createdAt: T1,
        updatedAt: T3,
      },
      supersededImageKey: key1,
    });

    // If somehow replaced with the same key, supersededImageKey is undefined so the live key is never deleted.
    const sameKeyReplace = replaceMemory(replaced.memory, {
      imageKey: key2,
      caption: mustCaption("Updated caption"),
      now: T3,
    });
    expect(sameKeyReplace.supersededImageKey).toBeUndefined();
  });
});
