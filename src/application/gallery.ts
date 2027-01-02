import { and, asc, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { createMemberPair } from "../domain/friendship";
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

export type GetGalleryError =
  | { readonly kind: "INVALID_MEMBER_ID"; readonly code: MemberIdError }
  | { readonly kind: "NOT_ACCEPTED_FRIEND" }
  | { readonly kind: "STORAGE_UNAVAILABLE"; readonly message: string };

export type GetHiddenMemoriesError =
  | { readonly kind: "INVALID_MEMBER_ID"; readonly code: MemberIdError }
  | { readonly kind: "GALLERY_OWNER_REQUIRED" }
  | { readonly kind: "STORAGE_UNAVAILABLE"; readonly message: string };

export type HideMemoryServiceError =
  | { readonly kind: "INVALID_MEMORY_ID"; readonly code: MemoryIdError }
  | { readonly kind: "MEMORY_NOT_FOUND" }
  | { readonly kind: "ONLY_RECIPIENT_CAN_HIDE" }
  | { readonly kind: "STORAGE_UNAVAILABLE"; readonly message: string };

export type UnhideMemoryServiceError =
  | { readonly kind: "INVALID_MEMORY_ID"; readonly code: MemoryIdError }
  | { readonly kind: "MEMORY_NOT_FOUND" }
  | { readonly kind: "ONLY_RECIPIENT_CAN_UNHIDE" }
  | { readonly kind: "STORAGE_UNAVAILABLE"; readonly message: string };

export type GalleryServiceDeps = {
  readonly db: DatabaseClient;
  readonly clock: Clock;
  readonly imageStore: ImageStore;
};

export type GalleryService = {
  readonly getGallery: (
    viewerId: MemberId,
    rawOwnerId: string,
  ) => Promise<Result<GalleryView, GetGalleryError>>;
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

async function fetchMemberSummary(db: DatabaseClient, memberId: MemberId): Promise<MemberSummary> {
  const rows = await db.db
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
    throw new Error(`Expected member summary to exist: ${memberId}`);
  }
  return hydrateMemberSummary(row);
}

async function authorizeViewerForGallery(
  db: DatabaseClient,
  viewerId: MemberId,
  ownerId: MemberId,
): Promise<Result<void, { readonly kind: "NOT_ACCEPTED_FRIEND" }>> {
  const pairResult = createMemberPair(viewerId, ownerId);
  if (!pairResult.ok) {
    const selfAuth = authorizeGalleryAccess(undefined, viewerId, ownerId);
    return selfAuth.ok ? ok(undefined) : err({ kind: "NOT_ACCEPTED_FRIEND" });
  }

  const pair = pairResult.value;
  const rows = await db.db
    .select()
    .from(friendships)
    .where(
      and(
        eq(friendships.memberLowId, pair.memberLowId),
        eq(friendships.memberHighId, pair.memberHighId),
      ),
    )
    .limit(1);

  const friendship = rows[0] === undefined ? undefined : hydrateFriendship(rows[0]);
  const auth = authorizeGalleryAccess(friendship, viewerId, ownerId);
  if (!auth.ok) {
    return err({ kind: "NOT_ACCEPTED_FRIEND" });
  }

  return ok(undefined);
}

async function canActorObserveMemoryInTx(
  tx: DatabaseTransaction,
  actorId: MemberId,
  memory: Memory,
): Promise<boolean> {
  if (actorId === memory.authorId) {
    return true;
  }

  const pairResult = createMemberPair(actorId, memory.recipientId);
  if (!pairResult.ok) {
    return true;
  }

  const pair = pairResult.value;
  const rows = await tx
    .select()
    .from(friendships)
    .where(
      and(
        eq(friendships.memberLowId, pair.memberLowId),
        eq(friendships.memberHighId, pair.memberHighId),
      ),
    )
    .limit(1);

  const friendship = rows[0] === undefined ? undefined : hydrateFriendship(rows[0]);
  return authorizeGalleryAccess(friendship, actorId, memory.recipientId).ok;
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

  const authorized = await authorizeViewerForGallery(deps.db, viewerId, ownerId);
  if (!authorized.ok) {
    return authorized;
  }

  const owner = await fetchMemberSummary(deps.db, ownerId);
  const rows = await deps.db.db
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

  const now = deps.clock.now();
  const views: VisibleGalleryMemoryView[] = [];

  for (const row of rows) {
    const memory = hydrateMemory(row.memory);
    const author = hydrateMemberSummary(row.author);
    const presigned = await deps.imageStore.presignGetUrl(memory.imageKey, now);
    if (!presigned.ok) {
      return err(mapPresignError(presigned.error));
    }

    views.push({
      id: memory.id,
      author,
      caption: memory.caption,
      imageUrl: presigned.value,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
    });
  }

  return ok({
    owner,
    memories: views,
  });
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

  const owner = await fetchMemberSummary(deps.db, ownerId);
  const rows = await deps.db.db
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

  const now = deps.clock.now();
  const views: HiddenGalleryMemoryView[] = [];

  for (const row of rows) {
    const memory = hydrateMemory(row.memory);
    if (memory.visibility.status !== "hidden") {
      throw new Error(`Expected hidden visibility for hidden query row: ${memory.id}`);
    }
    const author = hydrateMemberSummary(row.author);
    const presigned = await deps.imageStore.presignGetUrl(memory.imageKey, now);
    if (!presigned.ok) {
      return err(mapPresignError(presigned.error));
    }

    views.push({
      id: memory.id,
      author,
      caption: memory.caption,
      imageUrl: presigned.value,
      hiddenAt: memory.visibility.hiddenAt,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
    });
  }

  return ok({
    owner,
    memories: views,
  });
}

type VisibilityUpdateTxOutcome<T extends HiddenMemory | VisibleMemory, E> = Result<
  {
    readonly memory: T;
    readonly author: MemberSummary;
    readonly now: UtcTimestamp;
  },
  E
>;

async function hideMemoryInTx(
  tx: DatabaseTransaction,
  actorId: MemberId,
  memoryId: MemoryId,
  now: UtcTimestamp,
): Promise<
  VisibilityUpdateTxOutcome<
    HiddenMemory,
    { readonly kind: "MEMORY_NOT_FOUND" } | { readonly kind: "ONLY_RECIPIENT_CAN_HIDE" }
  >
> {
  const rows = await tx
    .select()
    .from(memories)
    .where(eq(memories.id, memoryId))
    .for("update")
    .limit(1);

  const row = rows[0];
  if (row === undefined) {
    return err({ kind: "MEMORY_NOT_FOUND" });
  }

  const current = hydrateMemory(row);
  const transition = hideMemory(current, actorId, now);
  if (!transition.ok) {
    const observable = await canActorObserveMemoryInTx(tx, actorId, current);
    return observable
      ? err({ kind: "ONLY_RECIPIENT_CAN_HIDE" })
      : err({ kind: "MEMORY_NOT_FOUND" });
  }

  if (transition.value.changed) {
    await tx
      .update(memories)
      .set({
        hiddenAt: new Date(toEpochMs(transition.value.memory.visibility.hiddenAt)),
      })
      .where(eq(memories.id, current.id));
  }

  const author = await fetchMemberSummaryInTx(tx, current.authorId);
  return ok({
    memory: transition.value.memory,
    author,
    now,
  });
}

async function unhideMemoryInTx(
  tx: DatabaseTransaction,
  actorId: MemberId,
  memoryId: MemoryId,
  now: UtcTimestamp,
): Promise<
  VisibilityUpdateTxOutcome<
    VisibleMemory,
    { readonly kind: "MEMORY_NOT_FOUND" } | { readonly kind: "ONLY_RECIPIENT_CAN_UNHIDE" }
  >
> {
  const rows = await tx
    .select()
    .from(memories)
    .where(eq(memories.id, memoryId))
    .for("update")
    .limit(1);

  const row = rows[0];
  if (row === undefined) {
    return err({ kind: "MEMORY_NOT_FOUND" });
  }

  const current = hydrateMemory(row);
  const transition = unhideMemory(current, actorId);
  if (!transition.ok) {
    const observable = await canActorObserveMemoryInTx(tx, actorId, current);
    return observable
      ? err({ kind: "ONLY_RECIPIENT_CAN_UNHIDE" })
      : err({ kind: "MEMORY_NOT_FOUND" });
  }

  if (transition.value.changed) {
    await tx.update(memories).set({ hiddenAt: null }).where(eq(memories.id, current.id));
  }

  const author = await fetchMemberSummaryInTx(tx, current.authorId);
  return ok({
    memory: transition.value.memory,
    author,
    now,
  });
}

async function buildVisibilityView<V extends MemoryVisibility>(
  imageStore: ImageStore,
  memory: Omit<Memory, "visibility"> & { readonly visibility: V },
  author: MemberSummary,
  now: UtcTimestamp,
): Promise<
  Result<
    GalleryMemoryVisibilityView<V>,
    { readonly kind: "STORAGE_UNAVAILABLE"; readonly message: string }
  >
> {
  const presigned = await imageStore.presignGetUrl(memory.imageKey, now);
  if (!presigned.ok) {
    return err(mapPresignError(presigned.error));
  }

  return ok({
    id: memory.id,
    author,
    caption: memory.caption,
    imageUrl: presigned.value,
    visibility: memory.visibility,
    createdAt: memory.createdAt,
    updatedAt: memory.updatedAt,
  });
}

async function hideGalleryMemory(
  deps: GalleryServiceDeps,
  actorId: MemberId,
  rawMemoryId: string,
): Promise<Result<GalleryMemoryVisibilityView<HiddenMemoryState>, HideMemoryServiceError>> {
  const memoryIdResult = createMemoryId(rawMemoryId);
  if (!memoryIdResult.ok) {
    return err({ kind: "INVALID_MEMORY_ID", code: memoryIdResult.error });
  }

  const now = deps.clock.now();
  const outcome = await deps.db.db.transaction((tx) =>
    hideMemoryInTx(tx, actorId, memoryIdResult.value, now),
  );
  if (!outcome.ok) {
    return outcome;
  }

  return buildVisibilityView(
    deps.imageStore,
    outcome.value.memory,
    outcome.value.author,
    outcome.value.now,
  );
}

async function unhideGalleryMemory(
  deps: GalleryServiceDeps,
  actorId: MemberId,
  rawMemoryId: string,
): Promise<Result<GalleryMemoryVisibilityView<VisibleMemoryState>, UnhideMemoryServiceError>> {
  const memoryIdResult = createMemoryId(rawMemoryId);
  if (!memoryIdResult.ok) {
    return err({ kind: "INVALID_MEMORY_ID", code: memoryIdResult.error });
  }

  const now = deps.clock.now();
  const outcome = await deps.db.db.transaction((tx) =>
    unhideMemoryInTx(tx, actorId, memoryIdResult.value, now),
  );
  if (!outcome.ok) {
    return outcome;
  }

  return buildVisibilityView(
    deps.imageStore,
    outcome.value.memory,
    outcome.value.author,
    outcome.value.now,
  );
}

export function createGalleryService(deps: GalleryServiceDeps): GalleryService {
  return {
    getGallery: (viewerId, rawOwnerId) => getGallery(deps, viewerId, rawOwnerId),
    getHiddenMemories: (viewerId, rawOwnerId) => getHiddenMemories(deps, viewerId, rawOwnerId),
    hideMemory: (actorId, rawMemoryId) => hideGalleryMemory(deps, actorId, rawMemoryId),
    unhideMemory: (actorId, rawMemoryId) => unhideGalleryMemory(deps, actorId, rawMemoryId),
  };
}
