import {
  createImageKey,
  createMemoryImageKey,
  type ImageKey,
  type ImageKeyError,
} from "../domain/image-key";
import type { Result } from "../shared/result";
import type { UtcTimestamp } from "../shared/time";

export { createImageKey, createMemoryImageKey, type ImageKey, type ImageKeyError };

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
