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

/**
 * Fail-closed placeholder EmailSender until SMTP/Mailpit delivery is wired in issue #3.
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
 * Fail-closed placeholder ImageStore until S3/MinIO + sharp pipeline is wired in issue #5.
 */
export const unconfiguredImageStore: ImageStore = {
  putMemoryImage(_input: StoreImageInput): Promise<Result<StoredImage, ImageStoreError>> {
    return Promise.resolve(
      err({
        kind: "STORAGE_UNAVAILABLE",
        message: "S3 ImageStore adapter is not configured yet",
      }),
    );
  },
  deleteObject(_key: ImageKey): Promise<Result<void, ImageStoreError>> {
    return Promise.resolve(
      err({
        kind: "STORAGE_UNAVAILABLE",
        message: "S3 ImageStore adapter is not configured yet",
      }),
    );
  },
  presignGetUrl(_key: ImageKey, _now: UtcTimestamp): Promise<Result<string, ImageStoreError>> {
    return Promise.resolve(
      err({
        kind: "STORAGE_UNAVAILABLE",
        message: "S3 ImageStore adapter is not configured yet",
      }),
    );
  },
};
