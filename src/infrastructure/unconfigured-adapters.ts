import type {
  EmailMessage,
  EmailSender,
  EmailSendError,
  ImageKey,
  ImageStore,
  ImageStoreError,
  StoredImage,
  StoreImageInput,
} from "../application/ports";
import { err, type Result } from "../shared/result";
import type { UtcTimestamp } from "../shared/time";

function storageUnavailable<T>(): Promise<Result<T, ImageStoreError>> {
  return Promise.resolve(
    err({
      kind: "STORAGE_UNAVAILABLE",
      message: "S3 ImageStore adapter is not configured yet",
    }),
  );
}

/**
 * Fail-closed placeholder EmailSender used when SMTP environment variables are not configured.
 */
export const unconfiguredEmailSender: EmailSender = {
  send(_message: EmailMessage): Promise<Result<void, EmailSendError>> {
    return Promise.resolve(
      err({
        kind: "EMAIL_DELIVERY_FAILED",
        message: "SMTP EmailSender adapter is not configured yet",
      }),
    );
  },
};

/**
 * Fail-closed placeholder ImageStore used when S3 environment variables are not configured.
 */
export const unconfiguredImageStore: ImageStore = {
  putMemoryImage(_input: StoreImageInput): Promise<Result<StoredImage, ImageStoreError>> {
    return storageUnavailable();
  },
  deleteObject(_key: ImageKey): Promise<Result<void, ImageStoreError>> {
    return storageUnavailable();
  },
  presignGetUrl(_key: ImageKey, _now: UtcTimestamp): Promise<Result<string, ImageStoreError>> {
    return storageUnavailable();
  },
};
