import { randomUUID } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  createMemoryImageKey,
  type ImageKey,
  type ImageStore,
  type ImageStoreError,
  type StoredImage,
  type StoreImageInput,
} from "../../application/ports";
import { CACHE_CONTROL_PRIVATE_BUCKET, computePresignWindow } from "../../domain/presign-window";
import { err, ok, type Result } from "../../shared/result";
import { toEpochMs, type UtcTimestamp } from "../../shared/time";
import { processMemoryImage } from "./image-pipeline";

export type S3ImageStoreConfig = {
  readonly internalEndpoint: string;
  readonly publicEndpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle?: boolean;
};

export type S3ClientOptions = {
  readonly endpoint: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
};

export type S3ImageStore = ImageStore & {
  readonly close: () => void;
};

export function createS3Client(options: S3ClientOptions): S3Client {
  return new S3Client({
    endpoint: options.endpoint,
    region: options.region,
    credentials: {
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
    },
    forcePathStyle: options.forcePathStyle,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

function formatStorageError(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message.length > 0 ? cause.message : fallback;
}

export function createS3ImageStore(config: S3ImageStoreConfig): S3ImageStore {
  const forcePathStyle = config.forcePathStyle ?? true;

  const internalClient = createS3Client({
    endpoint: config.internalEndpoint,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    forcePathStyle,
  });

  const publicClient = createS3Client({
    endpoint: config.publicEndpoint,
    region: config.region,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    forcePathStyle,
  });

  let closed = false;

  return {
    async putMemoryImage(input: StoreImageInput): Promise<Result<StoredImage, ImageStoreError>> {
      const keyResult = createMemoryImageKey(input.authorId, input.recipientId, randomUUID());
      if (!keyResult.ok) {
        return err({
          kind: "INVALID_IMAGE",
          reason: "Invalid authorId or recipientId for memory object key",
        });
      }

      const processed = await processMemoryImage(input.bytes);
      if (!processed.ok) {
        return processed;
      }

      try {
        await internalClient.send(
          new PutObjectCommand({
            Bucket: config.bucket,
            Key: keyResult.value,
            Body: processed.value.bytes,
            ContentType: processed.value.contentType,
            CacheControl: CACHE_CONTROL_PRIVATE_BUCKET,
          }),
        );
      } catch (cause) {
        return err({
          kind: "STORAGE_UNAVAILABLE",
          message: formatStorageError(cause, "Failed to upload image to object storage"),
        });
      }

      return ok({
        key: keyResult.value,
        contentType: processed.value.contentType,
        byteLength: processed.value.byteLength,
      });
    },

    async deleteObject(key: ImageKey): Promise<Result<void, ImageStoreError>> {
      try {
        await internalClient.send(
          new DeleteObjectCommand({
            Bucket: config.bucket,
            Key: key,
          }),
        );
        return ok(undefined);
      } catch (cause) {
        return err({
          kind: "STORAGE_UNAVAILABLE",
          message: formatStorageError(cause, "Failed to delete image from object storage"),
        });
      }
    },

    async presignGetUrl(
      key: ImageKey,
      now: UtcTimestamp,
    ): Promise<Result<string, ImageStoreError>> {
      const windowResult = computePresignWindow(now);
      if (!windowResult.ok) {
        return err({
          kind: "STORAGE_UNAVAILABLE",
          message: `Cannot compute presign window for timestamp ${now}`,
        });
      }

      try {
        const url = await getSignedUrl(
          publicClient,
          new GetObjectCommand({
            Bucket: config.bucket,
            Key: key,
          }),
          {
            expiresIn: windowResult.value.ttlSeconds,
            signingDate: new Date(toEpochMs(windowResult.value.bucketStart)),
          },
        );
        return ok(url);
      } catch (cause) {
        return err({
          kind: "STORAGE_UNAVAILABLE",
          message: formatStorageError(cause, "Failed to generate presigned GET URL"),
        });
      }
    },

    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      internalClient.destroy();
      publicClient.destroy();
    },
  };
}
