import { randomUUID } from "node:crypto";
import {
  createMemoryImageKey,
  type Clock,
  type EmailMessage,
  type EmailSender,
  type EmailSendError,
  type ImageKey,
  type ImageStore,
  type ImageStoreError,
  type StoredImage,
  type StoreImageInput,
} from "../application/ports";
import { computePresignWindow } from "../domain/presign-window";
import { processMemoryImage } from "../infrastructure/storage/image-pipeline";
import { err, ok, type Result } from "../shared/result";
import { toEpochMs, utcTimestampFromEpochMs, type UtcTimestamp } from "../shared/time";

export type FakeClock = Clock & {
  readonly set: (next: UtcTimestamp) => void;
  readonly advanceMs: (deltaMs: number) => void;
};

export function createFakeClock(initial: UtcTimestamp): FakeClock {
  let current = initial;

  return {
    now(): UtcTimestamp {
      return current;
    },
    set(next: UtcTimestamp): void {
      current = next;
    },
    advanceMs(deltaMs: number): void {
      const next = utcTimestampFromEpochMs(toEpochMs(current) + deltaMs);
      if (!next.ok) {
        throw new Error(`Invalid clock advance by ${String(deltaMs)}ms`);
      }
      current = next.value;
    },
  };
}

export type FakeEmailSender = EmailSender & {
  readonly sent: readonly EmailMessage[];
  readonly clear: () => void;
};

export function createFakeEmailSender(): FakeEmailSender {
  const messages: EmailMessage[] = [];

  return {
    get sent(): readonly EmailMessage[] {
      return messages;
    },
    clear(): void {
      messages.length = 0;
    },
    send(message: EmailMessage): Promise<Result<void, EmailSendError>> {
      messages.push(message);
      return Promise.resolve(ok(undefined));
    },
  };
}

export type InMemoryImageStore = ImageStore & {
  readonly hasObject: (key: ImageKey) => boolean;
  readonly keys: () => readonly ImageKey[];
  readonly clear: () => void;
};

export function createInMemoryImageStore(): InMemoryImageStore {
  const objects = new Map<ImageKey, Uint8Array>();

  return {
    hasObject(key: ImageKey): boolean {
      return objects.has(key);
    },
    keys(): readonly ImageKey[] {
      return [...objects.keys()];
    },
    clear(): void {
      objects.clear();
    },
    async putMemoryImage(input: StoreImageInput): Promise<Result<StoredImage, ImageStoreError>> {
      const keyResult = createMemoryImageKey(input.authorId, input.recipientId, randomUUID());
      if (!keyResult.ok) {
        return err({
          kind: "INVALID_IMAGE",
          reason: "Failed to construct valid memory object key",
        });
      }

      const processed = await processMemoryImage(input.bytes);
      if (!processed.ok) {
        return processed;
      }

      objects.set(keyResult.value, processed.value.bytes);
      return ok({
        key: keyResult.value,
        contentType: processed.value.contentType,
        byteLength: processed.value.byteLength,
      });
    },
    deleteObject(key: ImageKey): Promise<Result<void, ImageStoreError>> {
      objects.delete(key);
      return Promise.resolve(ok(undefined));
    },
    presignGetUrl(key: ImageKey, now: UtcTimestamp): Promise<Result<string, ImageStoreError>> {
      const windowResult = computePresignWindow(now);
      if (!windowResult.ok) {
        return Promise.resolve(
          err({
            kind: "STORAGE_UNAVAILABLE",
            message: `Cannot compute presign window for timestamp ${now}`,
          }),
        );
      }

      return Promise.resolve(
        ok(
          `https://memory-store.local/${encodeURI(key)}?bucket=${encodeURIComponent(windowResult.value.bucketStart)}`,
        ),
      );
    },
  };
}
