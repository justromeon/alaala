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

export function authorizeMemoryAssignment(
  friendship: Friendship | undefined,
  authorId: MemberId,
  recipientId: MemberId,
): Result<AuthorizedMemoryAssignment, MemoryAuthorizationError> {
  if (authorId === recipientId) {
    return err("SELF_MEMORY_NOT_ALLOWED");
  }

  if (
    friendship === undefined ||
    !isMemberInPair(friendship.pair, authorId) ||
    !isMemberInPair(friendship.pair, recipientId)
  ) {
    return err("NOT_ACCEPTED_FRIEND");
  }

  switch (friendship.status) {
    case "accepted":
      return ok({ friendship, authorId, recipientId });
    case "pending":
    case "declined":
    case "cancelled":
      return err("NOT_ACCEPTED_FRIEND");
  }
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
