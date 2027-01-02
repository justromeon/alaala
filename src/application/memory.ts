import { and, asc, desc, eq, or } from "drizzle-orm";
import { createMemberPair, type MemberPair } from "../domain/friendship";
import { createImageKey, type ImageKey } from "../domain/image-key";
import { createMemberId, type MemberId, type MemberIdError } from "../domain/member";
import {
  authorizeMemoryAssignment,
  createCaption,
  createHiddenMemoryState,
  createMemory,
  createMemoryId,
  createVisibleMemoryState,
  generateMemoryId,
  parseOptionalCaption,
  replaceMemory,
  type Caption,
  type Memory,
  type MemoryAuthorizationError,
  type MemoryId,
  type OptionalCaptionError,
} from "../domain/memory";
import type { DatabaseClient, DatabaseTransaction } from "../infrastructure/db/client";
import { extractPgUniqueConstraint } from "../infrastructure/db/pg-errors";
import { friendships, members, memories } from "../infrastructure/db/schema";
import { err, ok, type Result } from "../shared/result";
import { toEpochMs, utcTimestampFromEpochMs, type UtcTimestamp } from "../shared/time";
import {
  fetchMemberSummaryInTx,
  hydrateFriendship,
  hydrateMemberSummary,
  type MemberSummary,
  type UnfriendCleanupHook,
} from "./friendship";
import type { Clock, ImageStore, ImageStoreError } from "./ports";

export type AuthoredMemoryView = {
  readonly id: MemoryId;
  readonly recipient: MemberSummary;
  readonly caption: Caption | undefined;
  readonly imageUrl: string;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
};

export type AssignOrReplaceMemoryInput = {
  readonly actorId: MemberId;
  readonly rawRecipientId: string;
  readonly rawCaption: string | undefined;
  readonly imageBytes: Uint8Array;
};

export type AssignOrReplaceMemorySuccess =
  | { readonly outcome: "created"; readonly memory: AuthoredMemoryView }
  | { readonly outcome: "replaced"; readonly memory: AuthoredMemoryView };

export type AssignOrReplaceMemoryError =
  | { readonly kind: "INVALID_RECIPIENT_ID"; readonly code: MemberIdError }
  | { readonly kind: "INVALID_CAPTION"; readonly code: OptionalCaptionError }
  | { readonly kind: "SELF_MEMORY_NOT_ALLOWED" }
  | { readonly kind: "NOT_ACCEPTED_FRIEND" }
  | { readonly kind: "INVALID_IMAGE"; readonly reason: string }
  | { readonly kind: "IMAGE_TOO_LARGE"; readonly maxBytes: number }
  | { readonly kind: "STORAGE_UNAVAILABLE"; readonly message: string };

export type DeleteMemorySuccess = {
  readonly memoryId: MemoryId;
  readonly recipientId: MemberId;
};

export type DeleteMemoryError =
  | { readonly kind: "INVALID_RECIPIENT_ID"; readonly code: MemberIdError }
  | { readonly kind: "MEMORY_NOT_FOUND" };

export type ListAuthoredMemoriesError = {
  readonly kind: "STORAGE_UNAVAILABLE";
  readonly message: string;
};

export type MemoryServiceDeps = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
  readonly imageStore: ImageStore;
  readonly onStorageCleanupError?: (error: unknown) => void;
};

export type MemoryService = {
  readonly assignOrReplaceMemory: (
    input: AssignOrReplaceMemoryInput,
  ) => Promise<Result<AssignOrReplaceMemorySuccess, AssignOrReplaceMemoryError>>;
  readonly deleteMemory: (
    actorId: MemberId,
    rawRecipientId: string,
  ) => Promise<Result<DeleteMemorySuccess, DeleteMemoryError>>;
  readonly listAuthoredMemories: (
    actorId: MemberId,
  ) => Promise<Result<readonly AuthoredMemoryView[], ListAuthoredMemoriesError>>;
};

type MemoryRow = typeof memories.$inferSelect;

type CommitSuccess =
  | {
      readonly outcome: "created";
      readonly memory: Memory;
      readonly recipient: MemberSummary;
      readonly committedAt: UtcTimestamp;
    }
  | {
      readonly outcome: "replaced";
      readonly memory: Memory;
      readonly recipient: MemberSummary;
      readonly supersededImageKey: ImageKey | undefined;
      readonly committedAt: UtcTimestamp;
    };

type AuthorizationFailure =
  { readonly kind: "SELF_MEMORY_NOT_ALLOWED" } | { readonly kind: "NOT_ACCEPTED_FRIEND" };

type CommitOutcome = Result<CommitSuccess, AuthorizationFailure>;

const MAX_MEMORY_UPSERT_ATTEMPTS = 2;

function dateToUtcTimestamp(date: Date, columnName: string): UtcTimestamp {
  const parsed = utcTimestampFromEpochMs(date.getTime());
  if (!parsed.ok) {
    throw new Error(`Corrupt timestamp in memories.${columnName}`);
  }
  return parsed.value;
}

export function hydrateMemory(row: MemoryRow): Memory {
  const id = createMemoryId(row.id);
  const authorId = createMemberId(row.authorId);
  const recipientId = createMemberId(row.recipientId);
  const imageKey = createImageKey(row.imageKey);

  if (!id.ok || !authorId.ok || !recipientId.ok || !imageKey.ok) {
    throw new Error(`Corrupt persisted memory row: ${row.id}`);
  }

  let caption: Caption | undefined;
  if (row.caption !== null) {
    const parsedCaption = createCaption(row.caption);
    if (!parsedCaption.ok) {
      throw new Error(`Corrupt persisted memory caption: ${row.id}`);
    }
    caption = parsedCaption.value;
  }

  const visibility =
    row.hiddenAt === null
      ? createVisibleMemoryState()
      : createHiddenMemoryState(dateToUtcTimestamp(row.hiddenAt, "hidden_at"));

  return {
    id: id.value,
    authorId: authorId.value,
    recipientId: recipientId.value,
    imageKey: imageKey.value,
    caption,
    visibility,
    createdAt: dateToUtcTimestamp(row.createdAt, "created_at"),
    updatedAt: dateToUtcTimestamp(row.updatedAt, "updated_at"),
  };
}

function mapMemoryAuthorizationError(error: MemoryAuthorizationError): AuthorizationFailure {
  switch (error) {
    case "SELF_MEMORY_NOT_ALLOWED":
      return { kind: "SELF_MEMORY_NOT_ALLOWED" };
    case "NOT_ACCEPTED_FRIEND":
      return { kind: "NOT_ACCEPTED_FRIEND" };
  }
}

export function mapPresignError(error: ImageStoreError): {
  readonly kind: "STORAGE_UNAVAILABLE";
  readonly message: string;
} {
  switch (error.kind) {
    case "STORAGE_UNAVAILABLE":
      return { kind: "STORAGE_UNAVAILABLE", message: error.message };
    case "INVALID_IMAGE":
      return { kind: "STORAGE_UNAVAILABLE", message: error.reason };
    case "IMAGE_TOO_LARGE":
      return {
        kind: "STORAGE_UNAVAILABLE",
        message: `Unexpected image size error (${String(error.maxBytes)} bytes) while signing URL`,
      };
  }
}

export function createMemoryUnfriendCleanupHook(deps: {
  readonly imageStore: ImageStore;
}): UnfriendCleanupHook {
  return async (tx, friendship) => {
    const { memberLowId, memberHighId } = friendship.pair;

    const deletedRows = await tx
      .delete(memories)
      .where(
        or(
          and(eq(memories.authorId, memberLowId), eq(memories.recipientId, memberHighId)),
          and(eq(memories.authorId, memberHighId), eq(memories.recipientId, memberLowId)),
        ),
      )
      .returning({
        id: memories.id,
        imageKey: memories.imageKey,
      });

    if (deletedRows.length === 0) {
      return undefined;
    }

    const keysToDelete: ImageKey[] = [];
    for (const row of deletedRows) {
      const parsedKey = createImageKey(row.imageKey);
      if (!parsedKey.ok) {
        throw new Error(`Corrupt persisted memory image_key during unfriend cleanup: ${row.id}`);
      }
      keysToDelete.push(parsedKey.value);
    }

    return {
      afterCommit: async () => {
        const settled = await Promise.allSettled(
          keysToDelete.map(async (key) => {
            const deleted = await deps.imageStore.deleteObject(key);
            if (!deleted.ok) {
              throw new Error(
                `Failed to delete stored memory object ${key} after unfriend: ${deleted.error.kind}`,
              );
            }
          }),
        );

        const failures: unknown[] = [];
        for (const entry of settled) {
          if (entry.status === "rejected") {
            failures.push(entry.reason);
          }
        }

        if (failures.length > 0) {
          throw new AggregateError(
            failures,
            `Failed to delete ${String(failures.length)} stored memory object(s) after unfriend`,
          );
        }
      },
    };
  };
}

type CleanupErrorReporter = (error: unknown) => void;

type UpsertMemoryTxParams = {
  readonly actorId: MemberId;
  readonly recipientId: MemberId;
  readonly pair: MemberPair;
  readonly uploadedKey: ImageKey;
  readonly caption: Caption | undefined;
  readonly clock: Clock;
};

async function bestEffortDeleteMemoryObject(
  imageStore: ImageStore,
  reportCleanupError: CleanupErrorReporter,
  key: ImageKey,
): Promise<void> {
  try {
    const deleted = await imageStore.deleteObject(key);
    if (!deleted.ok) {
      reportCleanupError(
        new Error(`Failed to delete stored memory object ${key}: ${deleted.error.kind}`),
      );
    }
  } catch (error) {
    reportCleanupError(error);
  }
}

async function precheckMemoryAssignment(
  db: DatabaseClient,
  pair: MemberPair,
  actorId: MemberId,
  recipientId: MemberId,
): Promise<Result<void, AuthorizationFailure>> {
  const precheckRows = await db.db
    .select()
    .from(friendships)
    .where(
      and(
        eq(friendships.memberLowId, pair.memberLowId),
        eq(friendships.memberHighId, pair.memberHighId),
      ),
    )
    .limit(1);

  const precheckFriendship =
    precheckRows[0] === undefined ? undefined : hydrateFriendship(precheckRows[0]);
  const precheckAuth = authorizeMemoryAssignment(precheckFriendship, actorId, recipientId);
  if (!precheckAuth.ok) {
    return err(mapMemoryAuthorizationError(precheckAuth.error));
  }

  return ok(undefined);
}

async function upsertMemoryInTx(
  tx: DatabaseTransaction,
  params: UpsertMemoryTxParams,
): Promise<CommitOutcome> {
  // Lock the friendship row in SHARE mode so a concurrent unfriend (FOR UPDATE)
  // cannot race with memory creation/replacement.
  const friendshipRows = await tx
    .select()
    .from(friendships)
    .where(
      and(
        eq(friendships.memberLowId, params.pair.memberLowId),
        eq(friendships.memberHighId, params.pair.memberHighId),
      ),
    )
    .for("share")
    .limit(1);

  const currentFriendship =
    friendshipRows[0] === undefined ? undefined : hydrateFriendship(friendshipRows[0]);
  const auth = authorizeMemoryAssignment(currentFriendship, params.actorId, params.recipientId);
  if (!auth.ok) {
    return err(mapMemoryAuthorizationError(auth.error));
  }

  const existingRows = await tx
    .select()
    .from(memories)
    .where(and(eq(memories.authorId, params.actorId), eq(memories.recipientId, params.recipientId)))
    .for("update")
    .limit(1);

  const now = params.clock.now();
  const nowDate = new Date(toEpochMs(now));
  const existingRow = existingRows[0];

  if (existingRow !== undefined) {
    const existing = hydrateMemory(existingRow);
    const replaced = replaceMemory(existing, {
      imageKey: params.uploadedKey,
      caption: params.caption,
      now,
    });

    await tx
      .update(memories)
      .set({
        imageKey: replaced.memory.imageKey,
        caption: replaced.memory.caption ?? null,
        updatedAt: nowDate,
      })
      .where(eq(memories.id, existing.id));

    const recipient = await fetchMemberSummaryInTx(tx, params.recipientId);
    return ok({
      outcome: "replaced",
      memory: replaced.memory,
      recipient,
      supersededImageKey: replaced.supersededImageKey,
      committedAt: now,
    });
  }

  const created = createMemory({
    id: generateMemoryId(),
    assignment: auth.value,
    imageKey: params.uploadedKey,
    caption: params.caption,
    now,
  });

  await tx.insert(memories).values({
    id: created.id,
    authorId: created.authorId,
    recipientId: created.recipientId,
    imageKey: created.imageKey,
    caption: created.caption ?? null,
    hiddenAt: null,
    createdAt: nowDate,
    updatedAt: nowDate,
  });

  const recipient = await fetchMemberSummaryInTx(tx, params.recipientId);
  return ok({
    outcome: "created",
    memory: created,
    recipient,
    committedAt: now,
  });
}

async function commitMemoryUpsertWithRetry(
  deps: MemoryServiceDeps,
  reportCleanupError: CleanupErrorReporter,
  params: UpsertMemoryTxParams,
): Promise<CommitOutcome> {
  for (let attempt = 0; attempt < MAX_MEMORY_UPSERT_ATTEMPTS; attempt += 1) {
    try {
      return await deps.db.db.transaction((tx) => upsertMemoryInTx(tx, params));
    } catch (cause) {
      const constraint = extractPgUniqueConstraint(cause);
      if (
        constraint === "memories_author_recipient_unique" &&
        attempt + 1 < MAX_MEMORY_UPSERT_ATTEMPTS
      ) {
        continue;
      }

      await bestEffortDeleteMemoryObject(deps.imageStore, reportCleanupError, params.uploadedKey);
      throw cause;
    }
  }

  await bestEffortDeleteMemoryObject(deps.imageStore, reportCleanupError, params.uploadedKey);
  throw new Error("Exhausted memory upsert attempts");
}

async function assignOrReplaceMemory(
  deps: MemoryServiceDeps,
  reportCleanupError: CleanupErrorReporter,
  input: AssignOrReplaceMemoryInput,
): Promise<Result<AssignOrReplaceMemorySuccess, AssignOrReplaceMemoryError>> {
  const recipientIdResult = createMemberId(input.rawRecipientId);
  if (!recipientIdResult.ok) {
    return err({ kind: "INVALID_RECIPIENT_ID", code: recipientIdResult.error });
  }
  const recipientId = recipientIdResult.value;

  const pairResult = createMemberPair(input.actorId, recipientId);
  if (!pairResult.ok) {
    return err({ kind: "SELF_MEMORY_NOT_ALLOWED" });
  }
  const pair = pairResult.value;

  // Verify Accepted Friendship before validating payload contents or running sharp/S3 upload
  // so unauthorized callers consistently receive 403 and cannot trigger image processing.
  const precheck = await precheckMemoryAssignment(deps.db, pair, input.actorId, recipientId);
  if (!precheck.ok) {
    return precheck;
  }

  const captionResult = parseOptionalCaption(input.rawCaption);
  if (!captionResult.ok) {
    return err({ kind: "INVALID_CAPTION", code: captionResult.error });
  }

  if (input.imageBytes.byteLength === 0) {
    return err({ kind: "INVALID_IMAGE", reason: "Image file must not be empty" });
  }

  const stored = await deps.imageStore.putMemoryImage({
    authorId: input.actorId,
    recipientId,
    bytes: input.imageBytes,
  });
  if (!stored.ok) {
    return stored;
  }

  const uploadedKey = stored.value.key;
  const commitOutcome = await commitMemoryUpsertWithRetry(deps, reportCleanupError, {
    actorId: input.actorId,
    recipientId,
    pair,
    uploadedKey,
    caption: captionResult.value,
    clock: deps.clock,
  });

  if (!commitOutcome.ok) {
    await bestEffortDeleteMemoryObject(deps.imageStore, reportCleanupError, uploadedKey);
    return commitOutcome;
  }

  if (
    commitOutcome.value.outcome === "replaced" &&
    commitOutcome.value.supersededImageKey !== undefined
  ) {
    await bestEffortDeleteMemoryObject(
      deps.imageStore,
      reportCleanupError,
      commitOutcome.value.supersededImageKey,
    );
  }

  const presigned = await deps.imageStore.presignGetUrl(
    commitOutcome.value.memory.imageKey,
    commitOutcome.value.committedAt,
  );
  if (!presigned.ok) {
    return err(mapPresignError(presigned.error));
  }

  return ok({
    outcome: commitOutcome.value.outcome,
    memory: {
      id: commitOutcome.value.memory.id,
      recipient: commitOutcome.value.recipient,
      caption: commitOutcome.value.memory.caption,
      imageUrl: presigned.value,
      createdAt: commitOutcome.value.memory.createdAt,
      updatedAt: commitOutcome.value.memory.updatedAt,
    },
  });
}

async function deleteMemory(
  deps: MemoryServiceDeps,
  reportCleanupError: CleanupErrorReporter,
  actorId: MemberId,
  rawRecipientId: string,
): Promise<Result<DeleteMemorySuccess, DeleteMemoryError>> {
  const recipientIdResult = createMemberId(rawRecipientId);
  if (!recipientIdResult.ok) {
    return err({ kind: "INVALID_RECIPIENT_ID", code: recipientIdResult.error });
  }
  const recipientId = recipientIdResult.value;

  const deletedRows = await deps.db.db
    .delete(memories)
    .where(and(eq(memories.authorId, actorId), eq(memories.recipientId, recipientId)))
    .returning({
      id: memories.id,
      imageKey: memories.imageKey,
    });

  const deletedRow = deletedRows[0];
  if (deletedRow === undefined) {
    return err({ kind: "MEMORY_NOT_FOUND" });
  }

  const memoryId = createMemoryId(deletedRow.id);
  const imageKey = createImageKey(deletedRow.imageKey);
  if (!memoryId.ok || !imageKey.ok) {
    throw new Error(`Corrupt persisted memory deleted row: ${deletedRow.id}`);
  }

  await bestEffortDeleteMemoryObject(deps.imageStore, reportCleanupError, imageKey.value);

  return ok({
    memoryId: memoryId.value,
    recipientId,
  });
}

async function listAuthoredMemories(
  deps: MemoryServiceDeps,
  actorId: MemberId,
): Promise<Result<readonly AuthoredMemoryView[], ListAuthoredMemoriesError>> {
  const rows = await deps.db.db
    .select({
      memory: memories,
      recipient: {
        id: members.id,
        handle: members.handle,
        displayName: members.displayName,
      },
    })
    .from(memories)
    .innerJoin(members, eq(memories.recipientId, members.id))
    .where(eq(memories.authorId, actorId))
    .orderBy(desc(memories.updatedAt), asc(memories.id));

  const now = deps.clock.now();
  const views: AuthoredMemoryView[] = [];

  for (const row of rows) {
    const memory = hydrateMemory(row.memory);
    const recipient = hydrateMemberSummary(row.recipient);
    const presigned = await deps.imageStore.presignGetUrl(memory.imageKey, now);
    if (!presigned.ok) {
      return err(mapPresignError(presigned.error));
    }

    views.push({
      id: memory.id,
      recipient,
      caption: memory.caption,
      imageUrl: presigned.value,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
    });
  }

  return ok(views);
}

export function createMemoryService(deps: MemoryServiceDeps): MemoryService {
  const reportCleanupError: CleanupErrorReporter =
    deps.onStorageCleanupError ??
    ((error: unknown) => {
      console.error("Best-effort memory image cleanup failed:", error);
    });

  return {
    assignOrReplaceMemory: (input) => assignOrReplaceMemory(deps, reportCleanupError, input),
    deleteMemory: (actorId, rawRecipientId) =>
      deleteMemory(deps, reportCleanupError, actorId, rawRecipientId),
    listAuthoredMemories: (actorId) => listAuthoredMemories(deps, actorId),
  };
}
