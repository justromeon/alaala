import { and, asc, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { createMemberPair, type Friendship } from "../domain/friendship";
import { createMemberId, type MemberId, type MemberIdError } from "../domain/member";
import {
  authorizeGalleryAccess,
  authorizeHiddenMemoriesAccess,
  createMemoryId,
  hideMemory,
  unhideMemory,
  type Caption,
  type HiddenMemory,
  type HiddenMemoryState,
  type Memory,
  type MemoryId,
  type MemoryIdError,
  type MemoryVisibility,
  type MemoryVisibilityTransition,
  type VisibleMemory,
  type VisibleMemoryState,
} from "../domain/memory";
import type { DatabaseClient, DatabaseTransaction } from "../infrastructure/db/client";
import { friendships, members, memories } from "../infrastructure/db/schema";
import { err, ok, type Result } from "../shared/result";
import { toEpochMs, type UtcTimestamp } from "../shared/time";
import {
  fetchMemberSummaryInTx,
  hydrateFriendship,
  hydrateMemberSummary,
  type MemberSummary,
} from "./friendship";
import { hydrateMemory, mapPresignError } from "./memory";
import type { Clock, ImageStore } from "./ports";

export type VisibleGalleryMemoryView = {
  readonly id: MemoryId;
  readonly author: MemberSummary;
  readonly caption: Caption | undefined;
  readonly imageUrl: string;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
};

export type GalleryView = {
  readonly owner: MemberSummary;
  readonly memories: readonly VisibleGalleryMemoryView[];
};

export type HiddenGalleryMemoryView = {
  readonly id: MemoryId;
  readonly author: MemberSummary;
  readonly caption: Caption | undefined;
  readonly imageUrl: string;
  readonly hiddenAt: UtcTimestamp;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
};

export type HiddenGalleryView = {
  readonly owner: MemberSummary;
  readonly memories: readonly HiddenGalleryMemoryView[];
};

export type GalleryMemoryVisibilityView<V extends MemoryVisibility = MemoryVisibility> = {
  readonly id: MemoryId;
  readonly author: MemberSummary;
  readonly caption: Caption | undefined;
  readonly imageUrl: string;
  readonly visibility: V;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
};

export type GalleryStorageError = {
  readonly kind: "STORAGE_UNAVAILABLE";
  readonly message: string;
};

export type GetGalleryError =
  | { readonly kind: "INVALID_MEMBER_ID"; readonly code: MemberIdError }
  | { readonly kind: "NOT_ACCEPTED_FRIEND" }
  | GalleryStorageError;

export type GetHiddenMemoriesError =
  | { readonly kind: "INVALID_MEMBER_ID"; readonly code: MemberIdError }
  | { readonly kind: "GALLERY_OWNER_REQUIRED" }
  | GalleryStorageError;

export type HideMemoryServiceError =
  | { readonly kind: "INVALID_MEMORY_ID"; readonly code: MemoryIdError }
  | { readonly kind: "MEMORY_NOT_FOUND" }
  | { readonly kind: "ONLY_RECIPIENT_CAN_HIDE" }
  | GalleryStorageError;

export type UnhideMemoryServiceError =
  | { readonly kind: "INVALID_MEMORY_ID"; readonly code: MemoryIdError }
  | { readonly kind: "MEMORY_NOT_FOUND" }
  | { readonly kind: "ONLY_RECIPIENT_CAN_UNHIDE" }
  | GalleryStorageError;

export type GalleryServiceDeps = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
  readonly imageStore: ImageStore;
};

export type GalleryService = {
  readonly getOwnGallery: (ownerId: MemberId) => Promise<Result<GalleryView, GalleryStorageError>>;
  readonly getGallery: (
    viewerId: MemberId,
    rawOwnerId: string,
  ) => Promise<Result<GalleryView, GetGalleryError>>;
  readonly getOwnHiddenMemories: (
    ownerId: MemberId,
  ) => Promise<Result<HiddenGalleryView, GalleryStorageError>>;
  readonly getHiddenMemories: (
    viewerId: MemberId,
    rawOwnerId: string,
  ) => Promise<Result<HiddenGalleryView, GetHiddenMemoriesError>>;
  readonly hideMemory: (
    actorId: MemberId,
    rawMemoryId: string,
  ) => Promise<Result<GalleryMemoryVisibilityView<HiddenMemoryState>, HideMemoryServiceError>>;
  readonly unhideMemory: (
    actorId: MemberId,
    rawMemoryId: string,
  ) => Promise<Result<GalleryMemoryVisibilityView<VisibleMemoryState>, UnhideMemoryServiceError>>;
};

type HydratedGalleryEntry = {
  readonly memory: Memory;
  readonly author: MemberSummary;
};

async function findFriendshipInTx(
  tx: DatabaseTransaction,
  firstId: MemberId,
  secondId: MemberId,
  lockForShare: boolean,
): Promise<Friendship | undefined> {
  const pairResult = createMemberPair(firstId, secondId);
  if (!pairResult.ok) {
    return undefined;
  }

  const pair = pairResult.value;
  const baseQuery = tx
    .select()
    .from(friendships)
    .where(
      and(
        eq(friendships.memberLowId, pair.memberLowId),
        eq(friendships.memberHighId, pair.memberHighId),
      ),
    );
  const rows = lockForShare ? await baseQuery.for("share").limit(1) : await baseQuery.limit(1);

  return rows[0] === undefined ? undefined : hydrateFriendship(rows[0]);
}

async function fetchVisibleGallerySnapshotInTx(
  tx: DatabaseTransaction,
  ownerId: MemberId,
): Promise<{
  readonly owner: MemberSummary;
  readonly entries: readonly HydratedGalleryEntry[];
}> {
  const owner = await fetchMemberSummaryInTx(tx, ownerId);
  const rows = await tx
    .select({
      memory: memories,
      author: {
        id: members.id,
        handle: members.handle,
        displayName: members.displayName,
      },
    })
    .from(memories)
    .innerJoin(members, eq(memories.authorId, members.id))
    .where(and(eq(memories.recipientId, ownerId), isNull(memories.hiddenAt)))
    .orderBy(desc(memories.updatedAt), asc(memories.id));

  return {
    owner,
    entries: rows.map((row) => ({
      memory: hydrateMemory(row.memory),
      author: hydrateMemberSummary(row.author),
    })),
  };
}

async function fetchHiddenGallerySnapshotInTx(
  tx: DatabaseTransaction,
  ownerId: MemberId,
): Promise<{
  readonly owner: MemberSummary;
  readonly entries: readonly HydratedGalleryEntry[];
}> {
  const owner = await fetchMemberSummaryInTx(tx, ownerId);
  const rows = await tx
    .select({
      memory: memories,
      author: {
        id: members.id,
        handle: members.handle,
        displayName: members.displayName,
      },
    })
    .from(memories)
    .innerJoin(members, eq(memories.authorId, members.id))
    .where(and(eq(memories.recipientId, ownerId), isNotNull(memories.hiddenAt)))
    .orderBy(desc(memories.hiddenAt), asc(memories.id));

  return {
    owner,
    entries: rows.map((row) => ({
      memory: hydrateMemory(row.memory),
      author: hydrateMemberSummary(row.author),
    })),
  };
}

async function presignVisibleGallery(
  deps: GalleryServiceDeps,
  owner: MemberSummary,
  entries: readonly HydratedGalleryEntry[],
): Promise<Result<GalleryView, GalleryStorageError>> {
  const now = deps.clock.now();
  const views: VisibleGalleryMemoryView[] = [];

  for (const entry of entries) {
    const presigned = await deps.imageStore.presignGetUrl(entry.memory.imageKey, now);
    if (!presigned.ok) {
      return err(mapPresignError(presigned.error));
    }

    views.push({
      id: entry.memory.id,
      author: entry.author,
      caption: entry.memory.caption,
      imageUrl: presigned.value,
      createdAt: entry.memory.createdAt,
      updatedAt: entry.memory.updatedAt,
    });
  }

  return ok({ owner, memories: views });
}

async function presignHiddenGallery(
  deps: GalleryServiceDeps,
  owner: MemberSummary,
  entries: readonly HydratedGalleryEntry[],
): Promise<Result<HiddenGalleryView, GalleryStorageError>> {
  const now = deps.clock.now();
  const views: HiddenGalleryMemoryView[] = [];

  for (const entry of entries) {
    if (entry.memory.visibility.status !== "hidden") {
      throw new Error(`Expected hidden visibility for hidden query row: ${entry.memory.id}`);
    }
    const presigned = await deps.imageStore.presignGetUrl(entry.memory.imageKey, now);
    if (!presigned.ok) {
      return err(mapPresignError(presigned.error));
    }

    views.push({
      id: entry.memory.id,
      author: entry.author,
      caption: entry.memory.caption,
      imageUrl: presigned.value,
      hiddenAt: entry.memory.visibility.hiddenAt,
      createdAt: entry.memory.createdAt,
      updatedAt: entry.memory.updatedAt,
    });
  }

  return ok({ owner, memories: views });
}

async function getOwnGallery(
  deps: GalleryServiceDeps,
  ownerId: MemberId,
): Promise<Result<GalleryView, GalleryStorageError>> {
  const snapshot = await deps.db.db.transaction((tx) =>
    fetchVisibleGallerySnapshotInTx(tx, ownerId),
  );
  return presignVisibleGallery(deps, snapshot.owner, snapshot.entries);
}

async function getGallery(
  deps: GalleryServiceDeps,
  viewerId: MemberId,
  rawOwnerId: string,
): Promise<Result<GalleryView, GetGalleryError>> {
  const ownerIdResult = createMemberId(rawOwnerId);
  if (!ownerIdResult.ok) {
    return err({ kind: "INVALID_MEMBER_ID", code: ownerIdResult.error });
  }
  const ownerId = ownerIdResult.value;

  if (viewerId === ownerId) {
    return getOwnGallery(deps, ownerId);
  }

  // Lock the friendship row in SHARE mode inside one transaction so a concurrent
  // unfriend (FOR UPDATE) cannot produce a torn, post-unfriend Gallery snapshot.
  const snapshot = await deps.db.db.transaction(async (tx) => {
    const friendship = await findFriendshipInTx(tx, viewerId, ownerId, true);
    const auth = authorizeGalleryAccess(friendship, viewerId, ownerId);
    if (!auth.ok) {
      return err({ kind: "NOT_ACCEPTED_FRIEND" as const });
    }
    return ok(await fetchVisibleGallerySnapshotInTx(tx, ownerId));
  });

  if (!snapshot.ok) {
    return snapshot;
  }

  return presignVisibleGallery(deps, snapshot.value.owner, snapshot.value.entries);
}

async function getOwnHiddenMemories(
  deps: GalleryServiceDeps,
  ownerId: MemberId,
): Promise<Result<HiddenGalleryView, GalleryStorageError>> {
  const snapshot = await deps.db.db.transaction((tx) =>
    fetchHiddenGallerySnapshotInTx(tx, ownerId),
  );
  return presignHiddenGallery(deps, snapshot.owner, snapshot.entries);
}

async function getHiddenMemories(
  deps: GalleryServiceDeps,
  viewerId: MemberId,
  rawOwnerId: string,
): Promise<Result<HiddenGalleryView, GetHiddenMemoriesError>> {
  const ownerIdResult = createMemberId(rawOwnerId);
  if (!ownerIdResult.ok) {
    return err({ kind: "INVALID_MEMBER_ID", code: ownerIdResult.error });
  }
  const ownerId = ownerIdResult.value;

  const access = authorizeHiddenMemoriesAccess(viewerId, ownerId);
  if (!access.ok) {
    return err({ kind: "GALLERY_OWNER_REQUIRED" });
  }

  return getOwnHiddenMemories(deps, ownerId);
}

async function canNonRecipientObserveMemoryInTx(
  tx: DatabaseTransaction,
  actorId: MemberId,
  memory: Memory,
): Promise<boolean> {
  // The author can always reference their authored Memory regardless of hidden state,
  // so returning 403 consistently prevents revealing whether the recipient hid it.
  if (actorId === memory.authorId) {
    return true;
  }

  // Non-author friends can only observe visible Memories on the recipient's Gallery.
  // Returning false when hidden yields 404 so friends cannot distinguish hidden from deleted.
  if (memory.visibility.status !== "visible") {
    return false;
  }

  const friendship = await findFriendshipInTx(tx, actorId, memory.recipientId, false);
  return authorizeGalleryAccess(friendship, actorId, memory.recipientId).ok;
}

type VisibilityTransitionSpec<
  TMemory extends HiddenMemory | VisibleMemory,
  TForbiddenKind extends "ONLY_RECIPIENT_CAN_HIDE" | "ONLY_RECIPIENT_CAN_UNHIDE",
> = {
  readonly actorId: MemberId;
  readonly rawMemoryId: string;
  readonly forbiddenKind: TForbiddenKind;
  readonly apply: (
    current: Memory,
    now: UtcTimestamp,
  ) => Result<MemoryVisibilityTransition<TMemory>, string>;
  readonly hiddenAtColumnValue: (memory: TMemory) => Date | null;
};

async function runVisibilityTransition<
  TMemory extends HiddenMemory | VisibleMemory,
  TForbiddenKind extends "ONLY_RECIPIENT_CAN_HIDE" | "ONLY_RECIPIENT_CAN_UNHIDE",
>(
  deps: GalleryServiceDeps,
  spec: VisibilityTransitionSpec<TMemory, TForbiddenKind>,
): Promise<
  Result<
    GalleryMemoryVisibilityView<TMemory["visibility"]>,
    | { readonly kind: "INVALID_MEMORY_ID"; readonly code: MemoryIdError }
    | { readonly kind: "MEMORY_NOT_FOUND" }
    | { readonly kind: TForbiddenKind }
    | GalleryStorageError
  >
> {
  const memoryIdResult = createMemoryId(spec.rawMemoryId);
  if (!memoryIdResult.ok) {
    return err({ kind: "INVALID_MEMORY_ID", code: memoryIdResult.error });
  }
  const memoryId = memoryIdResult.value;
  const now = deps.clock.now();

  const outcome = await deps.db.db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(memories)
      .where(eq(memories.id, memoryId))
      .for("update")
      .limit(1);

    const row = rows[0];
    if (row === undefined) {
      return err({ kind: "MEMORY_NOT_FOUND" as const });
    }

    const current = hydrateMemory(row);
    const transition = spec.apply(current, now);
    if (!transition.ok) {
      const observable = await canNonRecipientObserveMemoryInTx(tx, spec.actorId, current);
      return observable
        ? err({ kind: spec.forbiddenKind })
        : err({ kind: "MEMORY_NOT_FOUND" as const });
    }

    if (transition.value.changed) {
      await tx
        .update(memories)
        .set({ hiddenAt: spec.hiddenAtColumnValue(transition.value.memory) })
        .where(eq(memories.id, current.id));
    }

    const author = await fetchMemberSummaryInTx(tx, current.authorId);
    return ok({ memory: transition.value.memory, author });
  });

  if (!outcome.ok) {
    return outcome;
  }

  const presigned = await deps.imageStore.presignGetUrl(outcome.value.memory.imageKey, now);
  if (!presigned.ok) {
    return err(mapPresignError(presigned.error));
  }

  return ok({
    id: outcome.value.memory.id,
    author: outcome.value.author,
    caption: outcome.value.memory.caption,
    imageUrl: presigned.value,
    visibility: outcome.value.memory.visibility,
    createdAt: outcome.value.memory.createdAt,
    updatedAt: outcome.value.memory.updatedAt,
  });
}

function hideGalleryMemory(
  deps: GalleryServiceDeps,
  actorId: MemberId,
  rawMemoryId: string,
): Promise<Result<GalleryMemoryVisibilityView<HiddenMemoryState>, HideMemoryServiceError>> {
  return runVisibilityTransition<HiddenMemory, "ONLY_RECIPIENT_CAN_HIDE">(deps, {
    actorId,
    rawMemoryId,
    forbiddenKind: "ONLY_RECIPIENT_CAN_HIDE",
    apply: (current, now) => hideMemory(current, actorId, now),
    hiddenAtColumnValue: (memory) => new Date(toEpochMs(memory.visibility.hiddenAt)),
  });
}

function unhideGalleryMemory(
  deps: GalleryServiceDeps,
  actorId: MemberId,
  rawMemoryId: string,
): Promise<Result<GalleryMemoryVisibilityView<VisibleMemoryState>, UnhideMemoryServiceError>> {
  return runVisibilityTransition<VisibleMemory, "ONLY_RECIPIENT_CAN_UNHIDE">(deps, {
    actorId,
    rawMemoryId,
    forbiddenKind: "ONLY_RECIPIENT_CAN_UNHIDE",
    apply: (current) => unhideMemory(current, actorId),
    hiddenAtColumnValue: () => null,
  });
}

export function createGalleryService(deps: GalleryServiceDeps): GalleryService {
  return {
    getOwnGallery: (ownerId) => getOwnGallery(deps, ownerId),
    getGallery: (viewerId, rawOwnerId) => getGallery(deps, viewerId, rawOwnerId),
    getOwnHiddenMemories: (ownerId) => getOwnHiddenMemories(deps, ownerId),
    getHiddenMemories: (viewerId, rawOwnerId) => getHiddenMemories(deps, viewerId, rawOwnerId),
    hideMemory: (actorId, rawMemoryId) => hideGalleryMemory(deps, actorId, rawMemoryId),
    unhideMemory: (actorId, rawMemoryId) => unhideGalleryMemory(deps, actorId, rawMemoryId),
  };
}
