import * as fc from "fast-check";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { Result } from "../shared/result";
import { createUtcTimestamp, type UtcTimestamp } from "../shared/time";
import {
  acceptFriendship,
  cancelFriendship,
  createFriendshipId,
  createMemberPair,
  createPendingFriendship,
  declineFriendship,
  generateFriendshipId,
  getOtherMemberId,
  isMemberInPair,
  parseHandleLookupInput,
  rerequestFriendship,
  validateUnfriend,
  type AcceptedFriendship,
  type CancelledFriendship,
  type DeclinedFriendship,
  type Friendship,
  type FriendshipId,
  type MemberPair,
  type PendingFriendship,
} from "./friendship";
import { createMemberId, generateMemberId, type Handle, type MemberId } from "./member";

function applyTestEvent(
  current: Friendship,
  kind: "accept" | "decline" | "cancel" | "rerequest",
  actorId: MemberId,
  at: UtcTimestamp,
): Result<Friendship, string> {
  switch (kind) {
    case "accept":
      return acceptFriendship(current, actorId, at);
    case "decline":
      return declineFriendship(current, actorId, at);
    case "cancel":
      return cancelFriendship(current, actorId, at);
    case "rerequest":
      return rerequestFriendship(current, actorId, generateFriendshipId(), at);
  }
}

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

const ALICE_ID = mustMemberId("11111111-1111-4111-8111-111111111111");
const BOB_ID = mustMemberId("22222222-2222-4222-8222-222222222222");
const CHARLIE_ID = mustMemberId("33333333-3333-4333-8333-333333333333");

describe("FriendshipId", () => {
  it("validates and normalizes UUID FriendshipIds and keeps them distinct from MemberId", () => {
    const generated = generateFriendshipId();
    expect(createFriendshipId(generated)).toEqual({ ok: true, value: generated });
    expect(createFriendshipId(generated.toUpperCase())).toEqual({ ok: true, value: generated });
    expect(createFriendshipId("not-a-uuid")).toEqual({
      ok: false,
      error: "INVALID_FRIENDSHIP_ID",
    });

    expectTypeOf<string>().not.toExtend<FriendshipId>();
    expectTypeOf<FriendshipId>().not.toEqualTypeOf<MemberId>();
  });
});

describe("parseHandleLookupInput", () => {
  it("accepts exact handles with or without a single leading @ and rejects invalid inputs", () => {
    expect(parseHandleLookupInput("alice_01")).toEqual({ ok: true, value: "alice_01" });
    expect(parseHandleLookupInput("  @Alice_01  ")).toEqual({ ok: true, value: "alice_01" });
    expect(parseHandleLookupInput("@@alice_01")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });
    expect(parseHandleLookupInput("@ alice_01")).toEqual({
      ok: false,
      error: "INVALID_CHARACTERS",
    });
    expect(parseHandleLookupInput("@ab")).toEqual({ ok: false, error: "TOO_SHORT" });
    expect(parseHandleLookupInput("   ")).toEqual({ ok: false, error: "TOO_SHORT" });

    const parsed = parseHandleLookupInput("@bob_02");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expectTypeOf(parsed.value).toEqualTypeOf<Handle>();
    }
  });
});

describe("MemberPair", () => {
  it("orders distinct MemberIds canonically regardless of argument order and rejects self-friending", () => {
    const forward = createMemberPair(ALICE_ID, BOB_ID);
    const reverse = createMemberPair(BOB_ID, ALICE_ID);

    expect(forward).toEqual({
      ok: true,
      value: {
        memberLowId: ALICE_ID,
        memberHighId: BOB_ID,
      },
    });
    expect(reverse).toEqual(forward);
    expect(createMemberPair(ALICE_ID, ALICE_ID)).toEqual({
      ok: false,
      error: "SELF_FRIENDSHIP_NOT_ALLOWED",
    });

    if (!forward.ok) return;
    expect(isMemberInPair(forward.value, ALICE_ID)).toBe(true);
    expect(isMemberInPair(forward.value, BOB_ID)).toBe(true);
    expect(isMemberInPair(forward.value, CHARLIE_ID)).toBe(false);
    expect(getOtherMemberId(forward.value, ALICE_ID)).toBe(BOB_ID);
    expect(getOtherMemberId(forward.value, BOB_ID)).toBe(ALICE_ID);
    expect(getOtherMemberId(forward.value, CHARLIE_ID)).toBeUndefined();
    expectTypeOf(forward.value).toEqualTypeOf<MemberPair>();
    expectTypeOf<{
      readonly memberLowId: MemberId;
      readonly memberHighId: MemberId;
    }>().not.toExtend<MemberPair>();
  });

  it("satisfies canonical symmetry and strict ordering across arbitrary UUID pairs", async () => {
    const memberIdArb = fc.uuid().map((id) => mustMemberId(id));

    await fc.assert(
      fc.property(memberIdArb, memberIdArb, (a, b) => {
        const ab = createMemberPair(a, b);
        const ba = createMemberPair(b, a);

        if (a === b) {
          expect(ab).toEqual({ ok: false, error: "SELF_FRIENDSHIP_NOT_ALLOWED" });
          expect(ba).toEqual(ab);
          return;
        }

        expect(ab.ok).toBe(true);
        expect(ba).toEqual(ab);
        if (!ab.ok) return;

        expect(ab.value.memberLowId < ab.value.memberHighId).toBe(true);
        expect(getOtherMemberId(ab.value, a)).toBe(b);
        expect(getOtherMemberId(ab.value, b)).toBe(a);
        expect(isMemberInPair(ab.value, a)).toBe(true);
        expect(isMemberInPair(ab.value, b)).toBe(true);
        expect(isMemberInPair(ab.value, generateMemberId())).toBe(false);
      }),
    );
  });
});

describe("Friendship state machine", () => {
  const t1 = mustTimestamp("2026-05-01T09:00:00.000Z");
  const t2 = mustTimestamp("2026-05-01T09:10:00.000Z");
  const t3 = mustTimestamp("2026-05-01T09:20:00.000Z");
  const t4 = mustTimestamp("2026-05-01T09:30:00.000Z");

  function makePending(
    requesterId: MemberId = ALICE_ID,
    addresseeId: MemberId = BOB_ID,
  ): PendingFriendship {
    const result = createPendingFriendship({
      id: generateFriendshipId(),
      requesterId,
      addresseeId,
      now: t1,
    });
    if (!result.ok) {
      throw new Error(`Expected pending friendship, got ${result.error}`);
    }
    return result.value;
  }

  it("forbids self-friending when creating a pending request", () => {
    expect(
      createPendingFriendship({
        id: generateFriendshipId(),
        requesterId: ALICE_ID,
        addresseeId: ALICE_ID,
        now: t1,
      }),
    ).toEqual({
      ok: false,
      error: "SELF_FRIENDSHIP_NOT_ALLOWED",
    });
  });

  it("allows only the recipient to accept a Pending request and narrows to AcceptedFriendship", () => {
    const pending = makePending(ALICE_ID, BOB_ID);

    expect(acceptFriendship(pending, ALICE_ID, t2)).toEqual({
      ok: false,
      error: "ONLY_RECIPIENT_CAN_ACCEPT",
    });
    expect(acceptFriendship(pending, CHARLIE_ID, t2)).toEqual({
      ok: false,
      error: "NOT_A_PARTICIPANT",
    });

    const accepted = acceptFriendship(pending, BOB_ID, t2);
    expect(accepted).toEqual({
      ok: true,
      value: {
        status: "accepted",
        id: pending.id,
        pair: { memberLowId: ALICE_ID, memberHighId: BOB_ID },
        requesterId: ALICE_ID,
        addresseeId: BOB_ID,
        acceptedAt: t2,
        createdAt: t1,
        updatedAt: t2,
      },
    });

    if (!accepted.ok) return;
    expectTypeOf(accepted.value).toEqualTypeOf<AcceptedFriendship>();
    expect(acceptFriendship(accepted.value, BOB_ID, t3)).toEqual({
      ok: false,
      error: "ALREADY_ACCEPTED",
    });
    expect(declineFriendship(accepted.value, BOB_ID, t3)).toEqual({
      ok: false,
      error: "ALREADY_ACCEPTED",
    });
    expect(cancelFriendship(accepted.value, ALICE_ID, t3)).toEqual({
      ok: false,
      error: "ALREADY_ACCEPTED",
    });
    expect(rerequestFriendship(accepted.value, ALICE_ID, generateFriendshipId(), t3)).toEqual({
      ok: false,
      error: "ALREADY_FRIENDS",
    });
  });

  it("allows only the recipient to decline a Pending request and mints a fresh FriendshipId on re-request", () => {
    const pending = makePending(ALICE_ID, BOB_ID);

    expect(declineFriendship(pending, ALICE_ID, t2)).toEqual({
      ok: false,
      error: "ONLY_RECIPIENT_CAN_DECLINE",
    });
    expect(declineFriendship(pending, CHARLIE_ID, t2)).toEqual({
      ok: false,
      error: "NOT_A_PARTICIPANT",
    });

    const declined = declineFriendship(pending, BOB_ID, t2);
    expect(declined).toEqual({
      ok: true,
      value: {
        status: "declined",
        id: pending.id,
        pair: { memberLowId: ALICE_ID, memberHighId: BOB_ID },
        requesterId: ALICE_ID,
        addresseeId: BOB_ID,
        declinedAt: t2,
        createdAt: t1,
        updatedAt: t2,
      },
    });

    if (!declined.ok) return;
    expectTypeOf(declined.value).toEqualTypeOf<DeclinedFriendship>();
    expect(acceptFriendship(declined.value, BOB_ID, t3)).toEqual({
      ok: false,
      error: "NOT_PENDING",
    });
    expect(cancelFriendship(declined.value, ALICE_ID, t3)).toEqual({
      ok: false,
      error: "NOT_PENDING",
    });
    expect(validateUnfriend(declined.value, ALICE_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED",
    });

    // Original sender can re-request later with a fresh FriendshipId and createdAt
    const aliceRetryId = generateFriendshipId();
    const rerequestedByAlice = rerequestFriendship(declined.value, ALICE_ID, aliceRetryId, t3);
    expect(rerequestedByAlice).toEqual({
      ok: true,
      value: {
        status: "pending",
        id: aliceRetryId,
        pair: { memberLowId: ALICE_ID, memberHighId: BOB_ID },
        requesterId: ALICE_ID,
        addresseeId: BOB_ID,
        createdAt: t3,
        updatedAt: t3,
      },
    });

    // Decliner can also initiate a request later, reversing requester/addressee while keeping canonical pair
    const bobRetryId = generateFriendshipId();
    const rerequestedByBob = rerequestFriendship(declined.value, BOB_ID, bobRetryId, t4);
    expect(rerequestedByBob).toEqual({
      ok: true,
      value: {
        status: "pending",
        id: bobRetryId,
        pair: { memberLowId: ALICE_ID, memberHighId: BOB_ID },
        requesterId: BOB_ID,
        addresseeId: ALICE_ID,
        createdAt: t4,
        updatedAt: t4,
      },
    });
  });

  it("allows only the requester to cancel a Pending request and mints a fresh FriendshipId on re-request", () => {
    const pending = makePending(BOB_ID, ALICE_ID);

    expect(cancelFriendship(pending, ALICE_ID, t2)).toEqual({
      ok: false,
      error: "ONLY_REQUESTER_CAN_CANCEL",
    });
    expect(cancelFriendship(pending, CHARLIE_ID, t2)).toEqual({
      ok: false,
      error: "NOT_A_PARTICIPANT",
    });

    const cancelled = cancelFriendship(pending, BOB_ID, t2);
    expect(cancelled).toEqual({
      ok: true,
      value: {
        status: "cancelled",
        id: pending.id,
        pair: { memberLowId: ALICE_ID, memberHighId: BOB_ID },
        requesterId: BOB_ID,
        addresseeId: ALICE_ID,
        cancelledAt: t2,
        createdAt: t1,
        updatedAt: t2,
      },
    });

    if (!cancelled.ok) return;
    expectTypeOf(cancelled.value).toEqualTypeOf<CancelledFriendship>();
    expect(validateUnfriend(cancelled.value, BOB_ID)).toEqual({
      ok: false,
      error: "NOT_ACCEPTED",
    });

    const nextId = generateFriendshipId();
    const reopened = rerequestFriendship(cancelled.value, ALICE_ID, nextId, t3);
    expect(reopened).toEqual({
      ok: true,
      value: {
        status: "pending",
        id: nextId,
        pair: { memberLowId: ALICE_ID, memberHighId: BOB_ID },
        requesterId: ALICE_ID,
        addresseeId: BOB_ID,
        createdAt: t3,
        updatedAt: t3,
      },
    });
  });

  it("distinguishes outgoing vs incoming duplicate Pending requests", () => {
    const pending = makePending(ALICE_ID, BOB_ID);

    expect(rerequestFriendship(pending, ALICE_ID, generateFriendshipId(), t2)).toEqual({
      ok: false,
      error: "ALREADY_PENDING",
    });
    expect(rerequestFriendship(pending, BOB_ID, generateFriendshipId(), t2)).toEqual({
      ok: false,
      error: "INCOMING_REQUEST_ALREADY_PENDING",
    });
    expect(rerequestFriendship(pending, CHARLIE_ID, generateFriendshipId(), t2)).toEqual({
      ok: false,
      error: "NOT_A_PARTICIPANT",
    });
  });

  it("allows either participant to validateUnfriend an Accepted friendship and rejects non-accepted or outsider calls", () => {
    const pending = makePending(ALICE_ID, BOB_ID);
    expect(validateUnfriend(pending, ALICE_ID)).toEqual({ ok: false, error: "NOT_ACCEPTED" });
    expect(validateUnfriend(pending, CHARLIE_ID)).toEqual({
      ok: false,
      error: "NOT_A_PARTICIPANT",
    });

    const accepted = acceptFriendship(pending, BOB_ID, t2);
    if (!accepted.ok) throw new Error("expected accepted");

    expect(validateUnfriend(accepted.value, ALICE_ID)).toEqual({
      ok: true,
      value: accepted.value,
    });
    expect(validateUnfriend(accepted.value, BOB_ID)).toEqual({
      ok: true,
      value: accepted.value,
    });
    expect(validateUnfriend(accepted.value, CHARLIE_ID)).toEqual({
      ok: false,
      error: "NOT_A_PARTICIPANT",
    });
  });

  it("preserves all state-machine invariants across arbitrary event sequences", async () => {
    const actorArb = fc.constantFrom(ALICE_ID, BOB_ID, CHARLIE_ID);
    const kindArb = fc.constantFrom<"accept" | "decline" | "cancel" | "rerequest">(
      "accept",
      "decline",
      "cancel",
      "rerequest",
    );
    const eventSeqArb = fc.array(fc.tuple(kindArb, actorArb), { minLength: 1, maxLength: 25 });

    await fc.assert(
      fc.property(fc.boolean(), eventSeqArb, (aliceStarts, rawEvents) => {
        const initial = aliceStarts ? makePending(ALICE_ID, BOB_ID) : makePending(BOB_ID, ALICE_ID);

        let current: Friendship = initial;
        for (const [index, [kind, actorId]] of rawEvents.entries()) {
          const at = mustTimestamp(`2026-05-01T10:${String(index).padStart(2, "0")}:00.000Z`);
          const prevStatus = current.status;
          const prevId = current.id;

          const result = applyTestEvent(current, kind, actorId, at);

          if (actorId === CHARLIE_ID) {
            expect(result).toEqual({ ok: false, error: "NOT_A_PARTICIPANT" });
            continue;
          }

          if (prevStatus === "accepted") {
            expect(result.ok).toBe(false);
            continue;
          }

          if (result.ok) {
            current = result.value;
            expect(current.pair).toEqual({ memberLowId: ALICE_ID, memberHighId: BOB_ID });
            expect(current.requesterId).not.toBe(current.addresseeId);
            expect(isMemberInPair(current.pair, current.requesterId)).toBe(true);
            expect(isMemberInPair(current.pair, current.addresseeId)).toBe(true);
            if (kind === "rerequest") {
              expect(current.id).not.toBe(prevId);
            } else {
              expect(current.id).toBe(prevId);
            }
          }
        }
      }),
    );
  });
});
