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
  authorizeGalleryAccess,
  authorizeHiddenMemoriesAccess,
  authorizeMemoryAssignment,
  createCaption,
  createHiddenMemoryState,
  createMemory,
  createMemoryId,
  createVisibleMemoryState,
  generateMemoryId,
  hideMemory,
  MAX_CAPTION_LENGTH,
  parseOptionalCaption,
  replaceMemory,
  unhideMemory,
  type Caption,
  type HiddenMemory,
  type Memory,
  type MemoryId,
  type VisibleMemory,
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

describe("authorizeGalleryAccess and authorizeHiddenMemoriesAccess", () => {
  it("allows only the Gallery owner or an Accepted friend to view a Gallery", () => {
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

    // Owner viewing own Gallery always succeeds regardless of friendship argument
    expect(authorizeGalleryAccess(undefined, BOB_ID, BOB_ID)).toEqual({
      ok: true,
      value: { kind: "owner", ownerId: BOB_ID },
    });

    // Accepted friend viewing owner's Gallery succeeds in either direction
    expect(authorizeGalleryAccess(accepted, ALICE_ID, BOB_ID)).toEqual({
      ok: true,
      value: { kind: "accepted_friend", ownerId: BOB_ID, viewerId: ALICE_ID, friendship: accepted },
    });
    expect(authorizeGalleryAccess(accepted, BOB_ID, ALICE_ID)).toEqual({
      ok: true,
      value: { kind: "accepted_friend", ownerId: ALICE_ID, viewerId: BOB_ID, friendship: accepted },
    });

    // Non-friend, pending, declined, cancelled, or mismatched pair are denied
    expect(authorizeGalleryAccess(undefined, ALICE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
    expect(authorizeGalleryAccess(pending, ALICE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
    expect(authorizeGalleryAccess(declinedRes.value, ALICE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
    expect(authorizeGalleryAccess(cancelledRes.value, ALICE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
    expect(authorizeGalleryAccess(accepted, CHARLIE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED_FRIEND",
    });
  });

  it("restricts hidden Memories access strictly to the Gallery owner", () => {
    expect(authorizeHiddenMemoriesAccess(BOB_ID, BOB_ID)).toEqual({
      ok: true,
      value: { ownerId: BOB_ID },
    });
    expect(authorizeHiddenMemoriesAccess(ALICE_ID, BOB_ID)).toEqual({
      ok: false,
      error: "GALLERY_OWNER_REQUIRED",
    });
  });
});

describe("hideMemory and unhideMemory", () => {
  function buildSampleMemory(): Memory {
    return {
      id: generateMemoryId(),
      authorId: ALICE_ID,
      recipientId: BOB_ID,
      imageKey: mustImageKey(`memories/${ALICE_ID}/${BOB_ID}/img-1.webp`),
      caption: mustCaption("Beach day"),
      visibility: createVisibleMemoryState(),
      createdAt: T1,
      updatedAt: T1,
    };
  }

  it("allows only the recipient to hide and unhide, preserving updatedAt and idempotence", () => {
    const initial = buildSampleMemory();

    // Author and third parties cannot hide
    expect(hideMemory(initial, ALICE_ID, T2)).toEqual({
      ok: false,
      error: "ONLY_RECIPIENT_CAN_HIDE",
    });
    expect(hideMemory(initial, CHARLIE_ID, T2)).toEqual({
      ok: false,
      error: "ONLY_RECIPIENT_CAN_HIDE",
    });

    // Recipient hides visible Memory -> transitions to hidden without altering updatedAt
    const hiddenRes = hideMemory(initial, BOB_ID, T2);
    expect(hiddenRes).toEqual({
      ok: true,
      value: {
        memory: {
          ...initial,
          visibility: { status: "hidden", hiddenAt: T2 },
        },
        changed: true,
      },
    });
    if (!hiddenRes.ok) throw new Error("Expected hidden result");
    expectTypeOf(hiddenRes.value.memory).toEqualTypeOf<HiddenMemory>();

    // Hiding an already-hidden Memory is idempotent and preserves original hiddenAt
    const hiddenAgainRes = hideMemory(hiddenRes.value.memory, BOB_ID, T3);
    expect(hiddenAgainRes).toEqual({
      ok: true,
      value: {
        memory: {
          ...initial,
          visibility: { status: "hidden", hiddenAt: T2 },
        },
        changed: false,
      },
    });

    // Author and third parties cannot unhide
    expect(unhideMemory(hiddenRes.value.memory, ALICE_ID)).toEqual({
      ok: false,
      error: "ONLY_RECIPIENT_CAN_UNHIDE",
    });
    expect(unhideMemory(hiddenRes.value.memory, CHARLIE_ID)).toEqual({
      ok: false,
      error: "ONLY_RECIPIENT_CAN_UNHIDE",
    });

    // Recipient unhides hidden Memory -> transitions back to visible
    const unhiddenRes = unhideMemory(hiddenRes.value.memory, BOB_ID);
    expect(unhiddenRes).toEqual({
      ok: true,
      value: {
        memory: initial,
        changed: true,
      },
    });
    if (!unhiddenRes.ok) throw new Error("Expected unhidden result");
    expectTypeOf(unhiddenRes.value.memory).toEqualTypeOf<VisibleMemory>();

    // Unhiding an already-visible Memory is idempotent
    expect(unhideMemory(unhiddenRes.value.memory, BOB_ID)).toEqual({
      ok: true,
      value: {
        memory: initial,
        changed: false,
      },
    });

    expectTypeOf<HiddenMemory>().not.toExtend<VisibleMemory>();
    expectTypeOf<VisibleMemory>().not.toExtend<HiddenMemory>();
  });

  it("maintains visibility invariants across arbitrary hide, unhide, and replace event sequences", async () => {
    const commandArb = fc.oneof(
      fc.record({
        type: fc.constant("hide" as const),
        actor: fc.constantFrom(ALICE_ID, BOB_ID, CHARLIE_ID),
        at: fc.constantFrom(T2, T3),
      }),
      fc.record({
        type: fc.constant("unhide" as const),
        actor: fc.constantFrom(ALICE_ID, BOB_ID, CHARLIE_ID),
      }),
      fc.record({
        type: fc.constant("replace" as const),
        at: fc.constantFrom(T2, T3),
        caption: fc.constantFrom(undefined, mustCaption("Updated caption")),
      }),
    );

    await fc.assert(
      fc.property(fc.array(commandArb, { minLength: 1, maxLength: 30 }), (commands) => {
        let current = buildSampleMemory();
        let expectedHidden = false;
        let lastAuthorUpdate = current.updatedAt;
        let replaceCounter = 1;

        for (const cmd of commands) {
          switch (cmd.type) {
            case "hide": {
              const res = hideMemory(current, cmd.actor, cmd.at);
              if (cmd.actor !== BOB_ID) {
                expect(res).toEqual({ ok: false, error: "ONLY_RECIPIENT_CAN_HIDE" });
                break;
              }
              expect(res.ok).toBe(true);
              if (!res.ok) return;
              expect(res.value.changed).toBe(!expectedHidden);
              expect(res.value.memory.updatedAt).toBe(lastAuthorUpdate);
              if (expectedHidden) {
                expect(res.value.memory.visibility).toEqual(current.visibility);
              }
              current = res.value.memory;
              expectedHidden = true;
              break;
            }
            case "unhide": {
              const res = unhideMemory(current, cmd.actor);
              if (cmd.actor !== BOB_ID) {
                expect(res).toEqual({ ok: false, error: "ONLY_RECIPIENT_CAN_UNHIDE" });
                break;
              }
              expect(res.ok).toBe(true);
              if (!res.ok) return;
              expect(res.value.changed).toBe(expectedHidden);
              expect(res.value.memory.updatedAt).toBe(lastAuthorUpdate);
              current = res.value.memory;
              expectedHidden = false;
              break;
            }
            case "replace": {
              replaceCounter += 1;
              const nextKey = mustImageKey(
                `memories/${ALICE_ID}/${BOB_ID}/img-${String(replaceCounter)}.webp`,
              );
              const replaced = replaceMemory(current, {
                imageKey: nextKey,
                caption: cmd.caption,
                now: cmd.at,
              });
              // Author replacement never alters recipient visibility
              expect(replaced.memory.visibility).toEqual(current.visibility);
              current = replaced.memory;
              lastAuthorUpdate = cmd.at;
              break;
            }
          }

          expect(current.visibility.status).toBe(expectedHidden ? "hidden" : "visible");
        }
      }),
    );
  });
});
