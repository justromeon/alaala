import { createBrandedValidator, type Brand } from "../shared/brand";
import { err, ok, type Result } from "../shared/result";
import type { UtcTimestamp } from "../shared/time";

export type Clock = {
  readonly now: () => UtcTimestamp;
};

export type EmailMessage = {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
};

export type EmailSendError = {
  readonly kind: "EMAIL_DELIVERY_FAILED";
  readonly message: string;
};

export type EmailSender = {
  readonly send: (message: EmailMessage) => Promise<Result<void, EmailSendError>>;
};

export type ImageKey = Brand<string, "ImageKey">;
export type ImageKeyError = "INVALID_IMAGE_KEY";

function hasControlChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export const createImageKey = createBrandedValidator<string, "ImageKey", ImageKeyError>((input) => {
  if (
    input.length === 0 ||
    input.startsWith("/") ||
    input.includes("..") ||
    /\s/.test(input) ||
    hasControlChar(input)
  ) {
    return err("INVALID_IMAGE_KEY");
  }

  return ok(input);
});

function isSafeKeySegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes("/") &&
    !segment.includes("\\") &&
    !segment.includes("..") &&
    !/\s/.test(segment) &&
    !hasControlChar(segment)
  );
}

export function createMemoryImageKey(
  authorId: string,
  recipientId: string,
  imageId: string,
): Result<ImageKey, ImageKeyError> {
  if (!isSafeKeySegment(authorId) || !isSafeKeySegment(recipientId) || !isSafeKeySegment(imageId)) {
    return err("INVALID_IMAGE_KEY");
  }

  return createImageKey(`memories/${authorId}/${recipientId}/${imageId}.webp`);
}

export type StoreImageInput = {
  readonly authorId: string;
  readonly recipientId: string;
  readonly bytes: Uint8Array;
};

export type StoredImage = {
  readonly key: ImageKey;
  readonly contentType: "image/webp";
  readonly byteLength: number;
};

export type ImageStoreError =
  | { readonly kind: "INVALID_IMAGE"; readonly reason: string }
  | { readonly kind: "IMAGE_TOO_LARGE"; readonly maxBytes: number }
  | { readonly kind: "STORAGE_UNAVAILABLE"; readonly message: string };

export type ImageStore = {
  readonly putMemoryImage: (
    input: StoreImageInput,
  ) => Promise<Result<StoredImage, ImageStoreError>>;
  readonly deleteObject: (key: ImageKey) => Promise<Result<void, ImageStoreError>>;
  readonly presignGetUrl: (
    key: ImageKey,
    now: UtcTimestamp,
  ) => Promise<Result<string, ImageStoreError>>;
};
