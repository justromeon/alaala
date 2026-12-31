import { and, asc, desc, eq, inArray, or } from "drizzle-orm";
import {
  acceptFriendship,
  cancelFriendship,
  createFriendshipId,
  createMemberPair,
  createPendingFriendship,
  declineFriendship,
  generateFriendshipId,
  getOtherMemberId,
  parseHandleLookupInput,
  rerequestFriendship,
  validateUnfriend,
  type AcceptedFriendship,
  type CancelledFriendship,
  type DeclinedFriendship,
  type Friendship,
  type FriendshipId,
  type FriendshipIdError,
  type PendingFriendship,
} from "../domain/friendship";
import {
  createDisplayName,
  createHandle,
  createMemberId,
  type DisplayName,
  type Handle,
  type HandleError,
  type MemberId,
} from "../domain/member";
import type { DatabaseClient, DatabaseTransaction } from "../infrastructure/db/client";
import { extractPgUniqueConstraint } from "../infrastructure/db/pg-errors";
import { friendships, members } from "../infrastructure/db/schema";
import { err, ok, type Result } from "../shared/result";
import { toEpochMs, utcTimestampFromEpochMs, type UtcTimestamp } from "../shared/time";
import type { Clock } from "./ports";

export type MemberSummary = {
  readonly id: MemberId;
  readonly handle: Handle;
  readonly displayName: DisplayName;
};

export type FriendshipView<T extends Friendship = Friendship> = {
  readonly friendship: T;
  readonly friend: MemberSummary;
};

export type FriendshipLists = {
  readonly accepted: readonly FriendshipView<AcceptedFriendship>[];
  readonly incomingPending: readonly FriendshipView<PendingFriendship>[];
  readonly outgoingPending: readonly FriendshipView<PendingFriendship>[];
};

export type LookupMemberByHandleError =
  | { readonly kind: "INVALID_HANDLE"; readonly code: HandleError }
  | { readonly kind: "MEMBER_NOT_FOUND" };

export type SendFriendshipRequestError =
  | { readonly kind: "INVALID_HANDLE"; readonly code: HandleError }
  | { readonly kind: "MEMBER_NOT_FOUND" }
  | { readonly kind: "SELF_FRIENDSHIP_NOT_ALLOWED" }
  | { readonly kind: "ALREADY_PENDING" }
  | { readonly kind: "INCOMING_REQUEST_ALREADY_PENDING" }
  | { readonly kind: "ALREADY_FRIENDS" };

export type AcceptFriendshipRequestError =
  | { readonly kind: "INVALID_FRIENDSHIP_ID"; readonly code: FriendshipIdError }
  | { readonly kind: "FRIENDSHIP_NOT_FOUND" }
  | { readonly kind: "ONLY_RECIPIENT_CAN_ACCEPT" }
  | { readonly kind: "ALREADY_ACCEPTED" }
  | { readonly kind: "NOT_PENDING" };

export type DeclineFriendshipRequestError =
  | { readonly kind: "INVALID_FRIENDSHIP_ID"; readonly code: FriendshipIdError }
  | { readonly kind: "FRIENDSHIP_NOT_FOUND" }
  | { readonly kind: "ONLY_RECIPIENT_CAN_DECLINE" }
  | { readonly kind: "ALREADY_ACCEPTED" }
  | { readonly kind: "NOT_PENDING" };

export type CancelFriendshipRequestError =
  | { readonly kind: "INVALID_FRIENDSHIP_ID"; readonly code: FriendshipIdError }
  | { readonly kind: "FRIENDSHIP_NOT_FOUND" }
  | { readonly kind: "ONLY_REQUESTER_CAN_CANCEL" }
  | { readonly kind: "ALREADY_ACCEPTED" }
  | { readonly kind: "NOT_PENDING" };

export type UnfriendError =
  | { readonly kind: "INVALID_FRIENDSHIP_ID"; readonly code: FriendshipIdError }
  | { readonly kind: "FRIENDSHIP_NOT_FOUND" }
  | { readonly kind: "NOT_ACCEPTED" };

export type UnfriendCleanupResult = {
  readonly afterCommit?: () => Promise<void>;
};

export type UnfriendCleanupHook = (
  tx: DatabaseTransaction,
  friendship: AcceptedFriendship,
) => Promise<UnfriendCleanupResult | undefined>;

export type FriendshipServiceDeps = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
  readonly onUnfriendCleanup?: readonly UnfriendCleanupHook[];
};

export type FriendshipService = {
  readonly lookupMemberByHandle: (
    rawHandle: string,
  ) => Promise<Result<MemberSummary, LookupMemberByHandleError>>;
  readonly sendRequestByHandle: (
    actorId: MemberId,
    rawHandle: string,
  ) => Promise<Result<FriendshipView<PendingFriendship>, SendFriendshipRequestError>>;
  readonly listFriendships: (actorId: MemberId) => Promise<FriendshipLists>;
  readonly acceptRequest: (
    actorId: MemberId,
    rawFriendshipId: string,
  ) => Promise<Result<FriendshipView<AcceptedFriendship>, AcceptFriendshipRequestError>>;
  readonly declineRequest: (
    actorId: MemberId,
    rawFriendshipId: string,
  ) => Promise<Result<FriendshipView<DeclinedFriendship>, DeclineFriendshipRequestError>>;
  readonly cancelRequest: (
    actorId: MemberId,
    rawFriendshipId: string,
  ) => Promise<Result<FriendshipView<CancelledFriendship>, CancelFriendshipRequestError>>;
  readonly unfriend: (
    actorId: MemberId,
    rawFriendshipId: string,
  ) => Promise<Result<FriendshipId, UnfriendError>>;
};

type FriendshipRow = typeof friendships.$inferSelect;

function dateToUtcTimestamp(date: Date, columnName: string): UtcTimestamp {
  const parsed = utcTimestampFromEpochMs(date.getTime());
  if (!parsed.ok) {
    throw new Error(`Corrupt timestamp in friendships.${columnName}`);
  }
  return parsed.value;
}

function hydrateMemberSummary(row: {
  readonly id: string;
  readonly handle: string;
  readonly displayName: string;
}): MemberSummary {
  const id = createMemberId(row.id);
  const handle = createHandle(row.handle);
  const displayName = createDisplayName(row.displayName);

  if (!id.ok || !handle.ok || !displayName.ok) {
    throw new Error(`Corrupt persisted member summary row: ${row.id}`);
  }

  return {
    id: id.value,
    handle: handle.value,
    displayName: displayName.value,
  };
}

function hydrateFriendship(row: FriendshipRow): Friendship {
  const id = createFriendshipId(row.id);
  const lowId = createMemberId(row.memberLowId);
  const highId = createMemberId(row.memberHighId);
  const requesterId = createMemberId(row.requesterId);

  if (!id.ok || !lowId.ok || !highId.ok || !requesterId.ok) {
    throw new Error(`Corrupt persisted friendship row IDs: ${row.id}`);
  }

  const pair = createMemberPair(lowId.value, highId.value);
  if (
    !pair.ok ||
    pair.value.memberLowId !== lowId.value ||
    pair.value.memberHighId !== highId.value
  ) {
    throw new Error(`Corrupt persisted friendship pair: ${row.id}`);
  }

  const addresseeId = getOtherMemberId(pair.value, requesterId.value);
  if (addresseeId === undefined) {
    throw new Error(`Corrupt persisted friendship requester: ${row.id}`);
  }

  const base = {
    id: id.value,
    pair: pair.value,
    requesterId: requesterId.value,
    addresseeId,
    createdAt: dateToUtcTimestamp(row.createdAt, "created_at"),
    updatedAt: dateToUtcTimestamp(row.updatedAt, "updated_at"),
  };

  switch (row.status) {
    case "pending":
      return { status: "pending", ...base };
    case "accepted": {
      if (row.acceptedAt === null) {
        throw new Error(`Corrupt accepted friendship missing accepted_at: ${row.id}`);
      }
      return {
        status: "accepted",
        ...base,
        acceptedAt: dateToUtcTimestamp(row.acceptedAt, "accepted_at"),
      };
    }
    case "declined": {
      if (row.declinedAt === null) {
        throw new Error(`Corrupt declined friendship missing declined_at: ${row.id}`);
      }
      return {
        status: "declined",
        ...base,
        declinedAt: dateToUtcTimestamp(row.declinedAt, "declined_at"),
      };
    }
    case "cancelled": {
      if (row.cancelledAt === null) {
        throw new Error(`Corrupt cancelled friendship missing cancelled_at: ${row.id}`);
      }
      return {
        status: "cancelled",
        ...base,
        cancelledAt: dateToUtcTimestamp(row.cancelledAt, "cancelled_at"),
      };
    }
    default:
      throw new Error(`Corrupt persisted friendship status: ${row.id} (${row.status})`);
  }
}

async function fetchMemberSummaryInTx(
  tx: DatabaseTransaction,
  memberId: MemberId,
): Promise<MemberSummary> {
  const rows = await tx
    .select({
      id: members.id,
      handle: members.handle,
      displayName: members.displayName,
    })
    .from(members)
    .where(eq(members.id, memberId))
    .limit(1);

  const row = rows[0];
  if (row === undefined) {
    throw new Error(`Missing member summary for participant: ${memberId}`);
  }
  return hydrateMemberSummary(row);
}

export function createFriendshipService(deps: FriendshipServiceDeps): FriendshipService {
  async function findMemberSummaryByHandle(handle: Handle): Promise<MemberSummary | undefined> {
    const rows = await deps.db.db
      .select({
        id: members.id,
        handle: members.handle,
        displayName: members.displayName,
      })
      .from(members)
      .where(eq(members.handle, handle))
      .limit(1);

    const row = rows[0];
    return row === undefined ? undefined : hydrateMemberSummary(row);
  }

  return {
    async lookupMemberByHandle(
      rawHandle: string,
    ): Promise<Result<MemberSummary, LookupMemberByHandleError>> {
      const handleResult = parseHandleLookupInput(rawHandle);
      if (!handleResult.ok) {
        return err({ kind: "INVALID_HANDLE", code: handleResult.error });
      }

      const member = await findMemberSummaryByHandle(handleResult.value);
      if (member === undefined) {
        return err({ kind: "MEMBER_NOT_FOUND" });
      }

      return ok(member);
    },

    async sendRequestByHandle(
      actorId: MemberId,
      rawHandle: string,
    ): Promise<Result<FriendshipView<PendingFriendship>, SendFriendshipRequestError>> {
      const handleResult = parseHandleLookupInput(rawHandle);
      if (!handleResult.ok) {
        return err({ kind: "INVALID_HANDLE", code: handleResult.error });
      }

      const target = await findMemberSummaryByHandle(handleResult.value);
      if (target === undefined) {
        return err({ kind: "MEMBER_NOT_FOUND" });
      }

      const pairResult = createMemberPair(actorId, target.id);
      if (!pairResult.ok) {
        return err({ kind: "SELF_FRIENDSHIP_NOT_ALLOWED" });
      }
      const pair = pairResult.value;
      const now = deps.clock.now();
      const nowDate = new Date(toEpochMs(now));

      try {
        return await deps.db.db.transaction(async (tx) => {
          const existingRows = await tx
            .select()
            .from(friendships)
            .where(
              and(
                eq(friendships.memberLowId, pair.memberLowId),
                eq(friendships.memberHighId, pair.memberHighId),
              ),
            )
            .for("update")
            .limit(1);

          const existingRow = existingRows[0];
          if (existingRow !== undefined) {
            const existing = hydrateFriendship(existingRow);
            const next = rerequestFriendship(existing, actorId, now);
            if (!next.ok) {
              switch (next.error) {
                case "ALREADY_PENDING":
                  return err({ kind: "ALREADY_PENDING" });
                case "INCOMING_REQUEST_ALREADY_PENDING":
                  return err({ kind: "INCOMING_REQUEST_ALREADY_PENDING" });
                case "ALREADY_FRIENDS":
                  return err({ kind: "ALREADY_FRIENDS" });
                case "NOT_A_PARTICIPANT":
                  throw new Error(`Actor ${actorId} missing from canonical pair ${existing.id}`);
              }
            }

            await tx
              .update(friendships)
              .set({
                requesterId: next.value.requesterId,
                status: next.value.status,
                acceptedAt: null,
                declinedAt: null,
                cancelledAt: null,
                updatedAt: nowDate,
              })
              .where(eq(friendships.id, next.value.id));

            return ok({
              friendship: next.value,
              friend: target,
            });
          }

          const created = createPendingFriendship({
            id: generateFriendshipId(),
            requesterId: actorId,
            addresseeId: target.id,
            now,
          });
          if (!created.ok) {
            return err({ kind: "SELF_FRIENDSHIP_NOT_ALLOWED" });
          }

          await tx.insert(friendships).values({
            id: created.value.id,
            memberLowId: created.value.pair.memberLowId,
            memberHighId: created.value.pair.memberHighId,
            requesterId: created.value.requesterId,
            status: created.value.status,
            acceptedAt: null,
            declinedAt: null,
            cancelledAt: null,
            createdAt: nowDate,
            updatedAt: nowDate,
          });

          return ok({
            friendship: created.value,
            friend: target,
          });
        });
      } catch (cause) {
        const constraint = extractPgUniqueConstraint(cause);
        if (constraint !== "friendships_member_pair_unique") {
          throw cause;
        }

        const winningRows = await deps.db.db
          .select()
          .from(friendships)
          .where(
            and(
              eq(friendships.memberLowId, pair.memberLowId),
              eq(friendships.memberHighId, pair.memberHighId),
            ),
          )
          .limit(1);

        const winningRow = winningRows[0];
        if (winningRow !== undefined) {
          const winning = hydrateFriendship(winningRow);
          switch (winning.status) {
            case "accepted":
              return err({ kind: "ALREADY_FRIENDS" });
            case "pending":
              return winning.requesterId === actorId
                ? err({ kind: "ALREADY_PENDING" })
                : err({ kind: "INCOMING_REQUEST_ALREADY_PENDING" });
            case "declined":
            case "cancelled":
              return err({ kind: "ALREADY_PENDING" });
          }
        }

        return err({ kind: "ALREADY_PENDING" });
      }
    },

    async listFriendships(actorId: MemberId): Promise<FriendshipLists> {
      const rows = await deps.db.db
        .select()
        .from(friendships)
        .where(
          and(
            or(eq(friendships.memberLowId, actorId), eq(friendships.memberHighId, actorId)),
            inArray(friendships.status, ["pending", "accepted"]),
          ),
        )
        .orderBy(desc(friendships.updatedAt), asc(friendships.id));

      if (rows.length === 0) {
        return {
          accepted: [],
          incomingPending: [],
          outgoingPending: [],
        };
      }

      const hydrated = rows.map(hydrateFriendship);
      const otherIds = new Set<MemberId>();
      for (const item of hydrated) {
        const otherId = getOtherMemberId(item.pair, actorId);
        if (otherId !== undefined) {
          otherIds.add(otherId);
        }
      }

      const memberRows = await deps.db.db
        .select({
          id: members.id,
          handle: members.handle,
          displayName: members.displayName,
        })
        .from(members)
        .where(inArray(members.id, [...otherIds]));

      const summariesById = new Map<MemberId, MemberSummary>();
      for (const row of memberRows) {
        const summary = hydrateMemberSummary(row);
        summariesById.set(summary.id, summary);
      }

      const accepted: FriendshipView<AcceptedFriendship>[] = [];
      const incomingPending: FriendshipView<PendingFriendship>[] = [];
      const outgoingPending: FriendshipView<PendingFriendship>[] = [];

      for (const item of hydrated) {
        const otherId = getOtherMemberId(item.pair, actorId);
        if (otherId === undefined) {
          continue;
        }
        const friend = summariesById.get(otherId);
        if (friend === undefined) {
          continue;
        }

        switch (item.status) {
          case "accepted":
            accepted.push({ friendship: item, friend });
            break;
          case "pending":
            if (item.requesterId === actorId) {
              outgoingPending.push({ friendship: item, friend });
            } else {
              incomingPending.push({ friendship: item, friend });
            }
            break;
          case "declined":
          case "cancelled":
            break;
        }
      }

      return {
        accepted,
        incomingPending,
        outgoingPending,
      };
    },

    async acceptRequest(
      actorId: MemberId,
      rawFriendshipId: string,
    ): Promise<Result<FriendshipView<AcceptedFriendship>, AcceptFriendshipRequestError>> {
      const idResult = createFriendshipId(rawFriendshipId);
      if (!idResult.ok) {
        return err({ kind: "INVALID_FRIENDSHIP_ID", code: idResult.error });
      }

      const now = deps.clock.now();
      const nowDate = new Date(toEpochMs(now));

      return deps.db.db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(friendships)
          .where(eq(friendships.id, idResult.value))
          .for("update")
          .limit(1);

        const row = rows[0];
        if (row === undefined) {
          return err({ kind: "FRIENDSHIP_NOT_FOUND" });
        }

        const current = hydrateFriendship(row);
        const transitioned = acceptFriendship(current, actorId, now);
        if (!transitioned.ok) {
          switch (transitioned.error) {
            case "NOT_A_PARTICIPANT":
              return err({ kind: "FRIENDSHIP_NOT_FOUND" });
            case "ONLY_RECIPIENT_CAN_ACCEPT":
              return err({ kind: "ONLY_RECIPIENT_CAN_ACCEPT" });
            case "ALREADY_ACCEPTED":
              return err({ kind: "ALREADY_ACCEPTED" });
            case "NOT_PENDING":
              return err({ kind: "NOT_PENDING" });
          }
        }

        await tx
          .update(friendships)
          .set({
            status: transitioned.value.status,
            acceptedAt: nowDate,
            declinedAt: null,
            cancelledAt: null,
            updatedAt: nowDate,
          })
          .where(eq(friendships.id, transitioned.value.id));

        const otherId = getOtherMemberId(transitioned.value.pair, actorId);
        if (otherId === undefined) {
          throw new Error(
            `Accepted friendship missing other participant: ${transitioned.value.id}`,
          );
        }
        const friend = await fetchMemberSummaryInTx(tx, otherId);

        return ok({ friendship: transitioned.value, friend });
      });
    },

    async declineRequest(
      actorId: MemberId,
      rawFriendshipId: string,
    ): Promise<Result<FriendshipView<DeclinedFriendship>, DeclineFriendshipRequestError>> {
      const idResult = createFriendshipId(rawFriendshipId);
      if (!idResult.ok) {
        return err({ kind: "INVALID_FRIENDSHIP_ID", code: idResult.error });
      }

      const now = deps.clock.now();
      const nowDate = new Date(toEpochMs(now));

      return deps.db.db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(friendships)
          .where(eq(friendships.id, idResult.value))
          .for("update")
          .limit(1);

        const row = rows[0];
        if (row === undefined) {
          return err({ kind: "FRIENDSHIP_NOT_FOUND" });
        }

        const current = hydrateFriendship(row);
        const transitioned = declineFriendship(current, actorId, now);
        if (!transitioned.ok) {
          switch (transitioned.error) {
            case "NOT_A_PARTICIPANT":
              return err({ kind: "FRIENDSHIP_NOT_FOUND" });
            case "ONLY_RECIPIENT_CAN_DECLINE":
              return err({ kind: "ONLY_RECIPIENT_CAN_DECLINE" });
            case "ALREADY_ACCEPTED":
              return err({ kind: "ALREADY_ACCEPTED" });
            case "NOT_PENDING":
              return err({ kind: "NOT_PENDING" });
          }
        }

        await tx
          .update(friendships)
          .set({
            status: transitioned.value.status,
            acceptedAt: null,
            declinedAt: nowDate,
            cancelledAt: null,
            updatedAt: nowDate,
          })
          .where(eq(friendships.id, transitioned.value.id));

        const otherId = getOtherMemberId(transitioned.value.pair, actorId);
        if (otherId === undefined) {
          throw new Error(
            `Declined friendship missing other participant: ${transitioned.value.id}`,
          );
        }
        const friend = await fetchMemberSummaryInTx(tx, otherId);

        return ok({ friendship: transitioned.value, friend });
      });
    },

    async cancelRequest(
      actorId: MemberId,
      rawFriendshipId: string,
    ): Promise<Result<FriendshipView<CancelledFriendship>, CancelFriendshipRequestError>> {
      const idResult = createFriendshipId(rawFriendshipId);
      if (!idResult.ok) {
        return err({ kind: "INVALID_FRIENDSHIP_ID", code: idResult.error });
      }

      const now = deps.clock.now();
      const nowDate = new Date(toEpochMs(now));

      return deps.db.db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(friendships)
          .where(eq(friendships.id, idResult.value))
          .for("update")
          .limit(1);

        const row = rows[0];
        if (row === undefined) {
          return err({ kind: "FRIENDSHIP_NOT_FOUND" });
        }

        const current = hydrateFriendship(row);
        const transitioned = cancelFriendship(current, actorId, now);
        if (!transitioned.ok) {
          switch (transitioned.error) {
            case "NOT_A_PARTICIPANT":
              return err({ kind: "FRIENDSHIP_NOT_FOUND" });
            case "ONLY_REQUESTER_CAN_CANCEL":
              return err({ kind: "ONLY_REQUESTER_CAN_CANCEL" });
            case "ALREADY_ACCEPTED":
              return err({ kind: "ALREADY_ACCEPTED" });
            case "NOT_PENDING":
              return err({ kind: "NOT_PENDING" });
          }
        }

        await tx
          .update(friendships)
          .set({
            status: transitioned.value.status,
            acceptedAt: null,
            declinedAt: null,
            cancelledAt: nowDate,
            updatedAt: nowDate,
          })
          .where(eq(friendships.id, transitioned.value.id));

        const otherId = getOtherMemberId(transitioned.value.pair, actorId);
        if (otherId === undefined) {
          throw new Error(
            `Cancelled friendship missing other participant: ${transitioned.value.id}`,
          );
        }
        const friend = await fetchMemberSummaryInTx(tx, otherId);

        return ok({ friendship: transitioned.value, friend });
      });
    },

    async unfriend(
      actorId: MemberId,
      rawFriendshipId: string,
    ): Promise<Result<FriendshipId, UnfriendError>> {
      const idResult = createFriendshipId(rawFriendshipId);
      if (!idResult.ok) {
        return err({ kind: "INVALID_FRIENDSHIP_ID", code: idResult.error });
      }

      const cleanupHooks = deps.onUnfriendCleanup ?? [];

      const outcome = await deps.db.db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(friendships)
          .where(eq(friendships.id, idResult.value))
          .for("update")
          .limit(1);

        const row = rows[0];
        if (row === undefined) {
          return err({ kind: "FRIENDSHIP_NOT_FOUND" as const });
        }

        const current = hydrateFriendship(row);
        const validated = validateUnfriend(current, actorId);
        if (!validated.ok) {
          switch (validated.error) {
            case "NOT_A_PARTICIPANT":
              return err({ kind: "FRIENDSHIP_NOT_FOUND" as const });
            case "NOT_ACCEPTED":
              return err({ kind: "NOT_ACCEPTED" as const });
          }
        }

        const afterCommitCallbacks: (() => Promise<void>)[] = [];
        for (const hook of cleanupHooks) {
          const hookResult = await hook(tx, validated.value);
          if (hookResult?.afterCommit !== undefined) {
            afterCommitCallbacks.push(hookResult.afterCommit);
          }
        }

        await tx.delete(friendships).where(eq(friendships.id, validated.value.id));

        return ok({
          friendshipId: validated.value.id,
          afterCommitCallbacks,
        });
      });

      if (!outcome.ok) {
        return outcome;
      }

      if (outcome.value.afterCommitCallbacks.length > 0) {
        await Promise.allSettled(
          outcome.value.afterCommitCallbacks.map(async (callback) => {
            await callback();
          }),
        );
      }

      return ok(outcome.value.friendshipId);
    },
  };
}
