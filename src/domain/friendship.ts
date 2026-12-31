import { randomUUID } from "node:crypto";
import { createBrandedTransform, createBrandedValidator, type Brand } from "../shared/brand";
import { err, ok, type Result } from "../shared/result";
import type { UtcTimestamp } from "../shared/time";
import { createHandle, type Handle, type HandleError, type MemberId } from "./member";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FriendshipId = Brand<string, "FriendshipId">;
export type FriendshipIdError = "INVALID_FRIENDSHIP_ID";

export const createFriendshipId = createBrandedValidator<string, "FriendshipId", FriendshipIdError>(
  (input) => {
    if (!UUID_REGEX.test(input)) {
      return err("INVALID_FRIENDSHIP_ID");
    }
    return ok(input.toLowerCase());
  },
);

const brandFriendshipId = createBrandedTransform<string, string, "FriendshipId">((id) => id);

export function generateFriendshipId(): FriendshipId {
  return brandFriendshipId(randomUUID());
}

export function parseHandleLookupInput(raw: string): Result<Handle, HandleError> {
  const trimmed = raw.trim();
  if (trimmed.startsWith("@")) {
    const withoutAt = trimmed.slice(1);
    if (withoutAt !== withoutAt.trim()) {
      return err("INVALID_CHARACTERS");
    }
    return createHandle(withoutAt);
  }
  return createHandle(trimmed);
}

export type MemberPair = {
  readonly memberLowId: MemberId;
  readonly memberHighId: MemberId;
};

export type MemberPairError = "SELF_FRIENDSHIP_NOT_ALLOWED";

export function createMemberPair(
  firstId: MemberId,
  secondId: MemberId,
): Result<MemberPair, MemberPairError> {
  if (firstId === secondId) {
    return err("SELF_FRIENDSHIP_NOT_ALLOWED");
  }

  return firstId < secondId
    ? ok({ memberLowId: firstId, memberHighId: secondId })
    : ok({ memberLowId: secondId, memberHighId: firstId });
}

export function isMemberInPair(pair: MemberPair, memberId: MemberId): boolean {
  return pair.memberLowId === memberId || pair.memberHighId === memberId;
}

export function getOtherMemberId(pair: MemberPair, memberId: MemberId): MemberId | undefined {
  if (pair.memberLowId === memberId) {
    return pair.memberHighId;
  }
  if (pair.memberHighId === memberId) {
    return pair.memberLowId;
  }
  return undefined;
}

type FriendshipBase = {
  readonly id: FriendshipId;
  readonly pair: MemberPair;
  readonly requesterId: MemberId;
  readonly addresseeId: MemberId;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
};

export type PendingFriendship = FriendshipBase & {
  readonly status: "pending";
};

export type AcceptedFriendship = FriendshipBase & {
  readonly status: "accepted";
  readonly acceptedAt: UtcTimestamp;
};

export type DeclinedFriendship = FriendshipBase & {
  readonly status: "declined";
  readonly declinedAt: UtcTimestamp;
};

export type CancelledFriendship = FriendshipBase & {
  readonly status: "cancelled";
  readonly cancelledAt: UtcTimestamp;
};

export type Friendship =
  PendingFriendship | AcceptedFriendship | DeclinedFriendship | CancelledFriendship;

export type CreatePendingFriendshipInput = {
  readonly id: FriendshipId;
  readonly requesterId: MemberId;
  readonly addresseeId: MemberId;
  readonly now: UtcTimestamp;
};

export function createPendingFriendship(
  input: CreatePendingFriendshipInput,
): Result<PendingFriendship, MemberPairError> {
  const pair = createMemberPair(input.requesterId, input.addresseeId);
  if (!pair.ok) {
    return pair;
  }

  return ok({
    status: "pending",
    id: input.id,
    pair: pair.value,
    requesterId: input.requesterId,
    addresseeId: input.addresseeId,
    createdAt: input.now,
    updatedAt: input.now,
  });
}

export type AcceptFriendshipError =
  "NOT_A_PARTICIPANT" | "ONLY_RECIPIENT_CAN_ACCEPT" | "ALREADY_ACCEPTED" | "NOT_PENDING";

export function acceptFriendship(
  friendship: Friendship,
  actorId: MemberId,
  acceptedAt: UtcTimestamp,
): Result<AcceptedFriendship, AcceptFriendshipError> {
  if (!isMemberInPair(friendship.pair, actorId)) {
    return err("NOT_A_PARTICIPANT");
  }

  switch (friendship.status) {
    case "pending":
      if (actorId !== friendship.addresseeId) {
        return err("ONLY_RECIPIENT_CAN_ACCEPT");
      }
      return ok({
        status: "accepted",
        id: friendship.id,
        pair: friendship.pair,
        requesterId: friendship.requesterId,
        addresseeId: friendship.addresseeId,
        acceptedAt,
        createdAt: friendship.createdAt,
        updatedAt: acceptedAt,
      });
    case "accepted":
      return err("ALREADY_ACCEPTED");
    case "declined":
    case "cancelled":
      return err("NOT_PENDING");
  }
}

export type DeclineFriendshipError =
  "NOT_A_PARTICIPANT" | "ONLY_RECIPIENT_CAN_DECLINE" | "ALREADY_ACCEPTED" | "NOT_PENDING";

export function declineFriendship(
  friendship: Friendship,
  actorId: MemberId,
  declinedAt: UtcTimestamp,
): Result<DeclinedFriendship, DeclineFriendshipError> {
  if (!isMemberInPair(friendship.pair, actorId)) {
    return err("NOT_A_PARTICIPANT");
  }

  switch (friendship.status) {
    case "pending":
      if (actorId !== friendship.addresseeId) {
        return err("ONLY_RECIPIENT_CAN_DECLINE");
      }
      return ok({
        status: "declined",
        id: friendship.id,
        pair: friendship.pair,
        requesterId: friendship.requesterId,
        addresseeId: friendship.addresseeId,
        declinedAt,
        createdAt: friendship.createdAt,
        updatedAt: declinedAt,
      });
    case "accepted":
      return err("ALREADY_ACCEPTED");
    case "declined":
    case "cancelled":
      return err("NOT_PENDING");
  }
}

export type CancelFriendshipError =
  "NOT_A_PARTICIPANT" | "ONLY_REQUESTER_CAN_CANCEL" | "ALREADY_ACCEPTED" | "NOT_PENDING";

export function cancelFriendship(
  friendship: Friendship,
  actorId: MemberId,
  cancelledAt: UtcTimestamp,
): Result<CancelledFriendship, CancelFriendshipError> {
  if (!isMemberInPair(friendship.pair, actorId)) {
    return err("NOT_A_PARTICIPANT");
  }

  switch (friendship.status) {
    case "pending":
      if (actorId !== friendship.requesterId) {
        return err("ONLY_REQUESTER_CAN_CANCEL");
      }
      return ok({
        status: "cancelled",
        id: friendship.id,
        pair: friendship.pair,
        requesterId: friendship.requesterId,
        addresseeId: friendship.addresseeId,
        cancelledAt,
        createdAt: friendship.createdAt,
        updatedAt: cancelledAt,
      });
    case "accepted":
      return err("ALREADY_ACCEPTED");
    case "declined":
    case "cancelled":
      return err("NOT_PENDING");
  }
}

export type RerequestFriendshipError =
  "NOT_A_PARTICIPANT" | "ALREADY_PENDING" | "INCOMING_REQUEST_ALREADY_PENDING" | "ALREADY_FRIENDS";

export function rerequestFriendship(
  friendship: Friendship,
  actorId: MemberId,
  requestedAt: UtcTimestamp,
): Result<PendingFriendship, RerequestFriendshipError> {
  const otherMemberId = getOtherMemberId(friendship.pair, actorId);
  if (otherMemberId === undefined) {
    return err("NOT_A_PARTICIPANT");
  }

  switch (friendship.status) {
    case "pending":
      return actorId === friendship.requesterId
        ? err("ALREADY_PENDING")
        : err("INCOMING_REQUEST_ALREADY_PENDING");
    case "accepted":
      return err("ALREADY_FRIENDS");
    case "declined":
    case "cancelled":
      return ok({
        status: "pending",
        id: friendship.id,
        pair: friendship.pair,
        requesterId: actorId,
        addresseeId: otherMemberId,
        createdAt: friendship.createdAt,
        updatedAt: requestedAt,
      });
  }
}

export type UnfriendValidationError = "NOT_A_PARTICIPANT" | "NOT_ACCEPTED";

export function validateUnfriend(
  friendship: Friendship,
  actorId: MemberId,
): Result<AcceptedFriendship, UnfriendValidationError> {
  if (!isMemberInPair(friendship.pair, actorId)) {
    return err("NOT_A_PARTICIPANT");
  }

  switch (friendship.status) {
    case "accepted":
      return ok(friendship);
    case "pending":
    case "declined":
    case "cancelled":
      return err("NOT_ACCEPTED");
  }
}

export type FriendshipEvent =
  | { readonly kind: "accept"; readonly actorId: MemberId; readonly at: UtcTimestamp }
  | { readonly kind: "decline"; readonly actorId: MemberId; readonly at: UtcTimestamp }
  | { readonly kind: "cancel"; readonly actorId: MemberId; readonly at: UtcTimestamp }
  | { readonly kind: "rerequest"; readonly actorId: MemberId; readonly at: UtcTimestamp };

export type FriendshipTransitionError =
  AcceptFriendshipError | DeclineFriendshipError | CancelFriendshipError | RerequestFriendshipError;

export function transitionFriendship(
  friendship: Friendship,
  event: FriendshipEvent,
): Result<Friendship, FriendshipTransitionError> {
  switch (event.kind) {
    case "accept":
      return acceptFriendship(friendship, event.actorId, event.at);
    case "decline":
      return declineFriendship(friendship, event.actorId, event.at);
    case "cancel":
      return cancelFriendship(friendship, event.actorId, event.at);
    case "rerequest":
      return rerequestFriendship(friendship, event.actorId, event.at);
  }
}
