import { createBrandedValidator, type Brand } from "../shared/brand";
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
export type CaptionError = "EMPTY" | "TOO_LONG" | "INVALID_CHARACTERS";
export type OptionalCaptionError = Exclude<CaptionError, "EMPTY">;

function normalizeCaptionNewlines(input: string): string {
  return input.replaceAll("\r\n", "\n");
}

function hasForbiddenCaptionChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if ((code <= 0x1f && code !== 0x0a) || code === 0x7f || code === 0x2028 || code === 0x2029) {
      return true;
    }
  }
  return false;
}

export const createCaption = createBrandedValidator<string, "Caption", CaptionError>((input) => {
  const normalizedNewlines = normalizeCaptionNewlines(input);
  if (hasForbiddenCaptionChar(normalizedNewlines)) {
    return err("INVALID_CHARACTERS");
  }

  const trimmed = normalizedNewlines.trim();
  if (trimmed.length === 0) {
    return err("EMPTY");
  }
  if (trimmed.length > MAX_CAPTION_LENGTH) {
    return err("TOO_LONG");
  }

  return ok(trimmed);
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

export type MemoryAuthorizationError = "SELF_MEMORY_NOT_ALLOWED" | "NOT_ACCEPTED_FRIEND";

export function authorizeMemoryAssignment(
  friendship: Friendship | undefined,
  authorId: MemberId,
  recipientId: MemberId,
): Result<AcceptedFriendship, MemoryAuthorizationError> {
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
      return ok(friendship);
    case "pending":
    case "declined":
    case "cancelled":
      return err("NOT_ACCEPTED_FRIEND");
  }
}

export type CreateMemoryInput = {
  readonly id: MemoryId;
  readonly authorId: MemberId;
  readonly recipientId: MemberId;
  readonly imageKey: ImageKey;
  readonly caption: Caption | undefined;
  readonly now: UtcTimestamp;
};

export type CreateMemoryError = "SELF_MEMORY_NOT_ALLOWED";

export function createMemory(input: CreateMemoryInput): Result<Memory, CreateMemoryError> {
  if (input.authorId === input.recipientId) {
    return err("SELF_MEMORY_NOT_ALLOWED");
  }

  return ok({
    id: input.id,
    authorId: input.authorId,
    recipientId: input.recipientId,
    imageKey: input.imageKey,
    caption: input.caption,
    visibility: createVisibleMemoryState(),
    createdAt: input.now,
    updatedAt: input.now,
  });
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
