import type { Brand } from "../shared/brand";
import {
  createConstrainedTextValidator,
  type ConstrainedTextError,
} from "../shared/constrained-text";
import { err, ok, type Result } from "../shared/result";
import type { UtcTimestamp } from "../shared/time";
import { createUuidIdFactory } from "../shared/uuid-id";
import { isMemberInPair, type AcceptedFriendship, type Friendship } from "./friendship";
import type { ImageKey } from "./image-key";
import type { MemberId } from "./member";

export const MAX_CAPTION_LENGTH = 200;

export type MemoryId = Brand<string, "MemoryId">;
export type MemoryIdError = "INVALID_MEMORY_ID";

const memoryIdFactory = createUuidIdFactory<"MemoryId", MemoryIdError>("INVALID_MEMORY_ID");

export const createMemoryId = memoryIdFactory.parse;
export const generateMemoryId = memoryIdFactory.generate;

export type Caption = Brand<string, "Caption">;
export type CaptionError = ConstrainedTextError;
export type OptionalCaptionError = Exclude<CaptionError, "EMPTY">;

export const createCaption = createConstrainedTextValidator<"Caption">({
  maxLength: MAX_CAPTION_LENGTH,
  allowMultiline: true,
});

export function parseOptionalCaption(
  raw: string | undefined,
): Result<Caption | undefined, OptionalCaptionError> {
  if (raw === undefined) {
    return ok(undefined);
  }

  const parsed = createCaption(raw);
  if (!parsed.ok) {
    switch (parsed.error) {
      case "EMPTY":
        return ok(undefined);
      case "TOO_LONG":
        return err("TOO_LONG");
      case "INVALID_CHARACTERS":
        return err("INVALID_CHARACTERS");
    }
  }

  return parsed;
}

export type VisibleMemoryState = {
  readonly status: "visible";
};

export type HiddenMemoryState = {
  readonly status: "hidden";
  readonly hiddenAt: UtcTimestamp;
};

export type MemoryVisibility = VisibleMemoryState | HiddenMemoryState;

export function createVisibleMemoryState(): VisibleMemoryState {
  return { status: "visible" };
}

export function createHiddenMemoryState(hiddenAt: UtcTimestamp): HiddenMemoryState {
  return { status: "hidden", hiddenAt };
}

export type Memory = {
  readonly id: MemoryId;
  readonly authorId: MemberId;
  readonly recipientId: MemberId;
  readonly imageKey: ImageKey;
  readonly caption: Caption | undefined;
  readonly visibility: MemoryVisibility;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
};

export type AuthorizedMemoryAssignment = {
  readonly friendship: AcceptedFriendship;
  readonly authorId: MemberId;
  readonly recipientId: MemberId;
};

export type MemoryAuthorizationError = "SELF_MEMORY_NOT_ALLOWED" | "NOT_ACCEPTED_FRIEND";

function requireAcceptedFriendship(
  friendship: Friendship | undefined,
  firstId: MemberId,
  secondId: MemberId,
): Result<AcceptedFriendship, "NOT_ACCEPTED_FRIEND"> {
  if (
    friendship === undefined ||
    !isMemberInPair(friendship.pair, firstId) ||
    !isMemberInPair(friendship.pair, secondId)
  ) {
    return err("NOT_ACCEPTED_FRIEND");
  }

  switch (friendship.status) {
    case "accepted":
      return ok(friendship);
    case "pending":
    case "declined":
    case "cancelled":
      return err("NOT_ACCEPTED_FRIEND");
  }
}

export function authorizeMemoryAssignment(
  friendship: Friendship | undefined,
  authorId: MemberId,
  recipientId: MemberId,
): Result<AuthorizedMemoryAssignment, MemoryAuthorizationError> {
  if (authorId === recipientId) {
    return err("SELF_MEMORY_NOT_ALLOWED");
  }

  const accepted = requireAcceptedFriendship(friendship, authorId, recipientId);
  if (!accepted.ok) {
    return accepted;
  }

  return ok({ friendship: accepted.value, authorId, recipientId });
}

export type CreateMemoryInput = {
  readonly id: MemoryId;
  readonly assignment: AuthorizedMemoryAssignment;
  readonly imageKey: ImageKey;
  readonly caption: Caption | undefined;
  readonly now: UtcTimestamp;
};

export function createMemory(input: CreateMemoryInput): Memory {
  return {
    id: input.id,
    authorId: input.assignment.authorId,
    recipientId: input.assignment.recipientId,
    imageKey: input.imageKey,
    caption: input.caption,
    visibility: createVisibleMemoryState(),
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export type ReplaceMemoryInput = {
  readonly imageKey: ImageKey;
  readonly caption: Caption | undefined;
  readonly now: UtcTimestamp;
};

export type ReplacedMemory = {
  readonly memory: Memory;
  readonly supersededImageKey: ImageKey | undefined;
};

export function replaceMemory(existing: Memory, input: ReplaceMemoryInput): ReplacedMemory {
  const supersededImageKey = existing.imageKey === input.imageKey ? undefined : existing.imageKey;

  return {
    memory: {
      ...existing,
      imageKey: input.imageKey,
      caption: input.caption,
      updatedAt: input.now,
    },
    supersededImageKey,
  };
}

export type VisibleMemory = Omit<Memory, "visibility"> & {
  readonly visibility: VisibleMemoryState;
};

export type HiddenMemory = Omit<Memory, "visibility"> & {
  readonly visibility: HiddenMemoryState;
};

export type AuthorizedGalleryAccess =
  | {
      readonly kind: "owner";
      readonly ownerId: MemberId;
    }
  | {
      readonly kind: "accepted_friend";
      readonly ownerId: MemberId;
      readonly viewerId: MemberId;
      readonly friendship: AcceptedFriendship;
    };

export type GalleryAccessError = "NOT_ACCEPTED_FRIEND";

export function authorizeGalleryAccess(
  friendship: Friendship | undefined,
  viewerId: MemberId,
  ownerId: MemberId,
): Result<AuthorizedGalleryAccess, GalleryAccessError> {
  if (viewerId === ownerId) {
    return ok({ kind: "owner", ownerId });
  }

  const accepted = requireAcceptedFriendship(friendship, viewerId, ownerId);
  if (!accepted.ok) {
    return accepted;
  }

  return ok({ kind: "accepted_friend", ownerId, viewerId, friendship: accepted.value });
}

export type AuthorizedHiddenMemoriesAccess = {
  readonly ownerId: MemberId;
};

export type HiddenMemoriesAccessError = "GALLERY_OWNER_REQUIRED";

export function authorizeHiddenMemoriesAccess(
  viewerId: MemberId,
  ownerId: MemberId,
): Result<AuthorizedHiddenMemoriesAccess, HiddenMemoriesAccessError> {
  if (viewerId !== ownerId) {
    return err("GALLERY_OWNER_REQUIRED");
  }

  return ok({ ownerId });
}

export type HideMemoryError = "ONLY_RECIPIENT_CAN_HIDE";
export type UnhideMemoryError = "ONLY_RECIPIENT_CAN_UNHIDE";

export type MemoryVisibilityTransition<T extends VisibleMemory | HiddenMemory> = {
  readonly memory: T;
  readonly changed: boolean;
};

export function hideMemory(
  memory: Memory,
  actorId: MemberId,
  now: UtcTimestamp,
): Result<MemoryVisibilityTransition<HiddenMemory>, HideMemoryError> {
  if (memory.recipientId !== actorId) {
    return err("ONLY_RECIPIENT_CAN_HIDE");
  }

  switch (memory.visibility.status) {
    case "hidden":
      return ok({
        memory: { ...memory, visibility: memory.visibility },
        changed: false,
      });
    case "visible":
      return ok({
        memory: { ...memory, visibility: createHiddenMemoryState(now) },
        changed: true,
      });
  }
}

export function unhideMemory(
  memory: Memory,
  actorId: MemberId,
): Result<MemoryVisibilityTransition<VisibleMemory>, UnhideMemoryError> {
  if (memory.recipientId !== actorId) {
    return err("ONLY_RECIPIENT_CAN_UNHIDE");
  }

  switch (memory.visibility.status) {
    case "visible":
      return ok({
        memory: { ...memory, visibility: memory.visibility },
        changed: false,
      });
    case "hidden":
      return ok({
        memory: { ...memory, visibility: createVisibleMemoryState() },
        changed: true,
      });
  }
}
